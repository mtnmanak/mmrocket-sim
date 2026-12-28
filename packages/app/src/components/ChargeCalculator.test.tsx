// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import type { ChargeRole } from '../tree/chargeFields.js';
import { ChargeCalculator, type ChargeSource, type ChargeTyped } from './ChargeCalculator.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const device = { type: 'parachute', id: 'main', name: 'Main' } as const;
const known: ChargeSource = {
  bay: { boreM: 0.1, lengthM: 0.3, front: 'Nose cone', back: 'Bulkhead', nose: null },
  opening: { heightM: 200, source: 'flight' }, siteAltitudeM: 0, padTemperatureK: 288.15, wholeKg: null, pushedKg: null, travelM: null,
};
const GROUND_TEST = 'Only a ground test in the rocket as it will fly tells you the right charge.';

function setup(source: Partial<ChargeSource> = {}, role: ChargeRole = 'primary', start: ChargeTyped = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onUse = vi.fn();
  let latest: ChargeTyped = start;
  function Harness({ role: shown, from }: { role: ChargeRole; from: Partial<ChargeSource> }) {
    const [typed, setTyped] = useState<Record<string, ChargeTyped>>({ main: start });
    latest = typed['main']!;
    return <ChargeCalculator id="calc" device={device} name="Main" role={shown} onUse={onUse}
      host={{ source: () => ({ ...known, ...from }), typed, onTyped: (id, next) => setTyped({ [id]: next }), onUse: () => true }} />;
  }
  const render = (shown = role, from = source) => act(() => root.render(<PrefsProvider><Harness role={shown} from={from} /></PrefsProvider>));
  render();
  const input = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label^="${label}"]`)!;
  const type = (el: HTMLInputElement, text: string) => act(() => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const blur = (el: HTMLInputElement) => act(() => { el.blur(); });
  const pick = (label: string, value: string) => act(() => {
    const el = host.querySelector<HTMLSelectElement>(`select[aria-label^="${label}"]`)!;
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const useButton = () => host.querySelector<HTMLButtonElement>('button[aria-label^="Use "]');
  return { host, render, input, type, blur, pick, useButton, onUse, typed: () => latest, cleanup: () => { act(() => root.unmount()); host.remove(); } };
}
const grams = (button: HTMLButtonElement | null) => Number(/([0-9.]+) g/.exec(button!.textContent)![1]);

describe('RECOVERY-CHARGES-1 the calculator in a charge row', () => {
  it('fills in the design, waits for the pins, and always says that a ground test decides', () => {
    const { host, input, type, pick, useButton, onUse, cleanup } = setup();
    try {
      expect(input('Bay inner diameter').value).toBe('100');
      expect(input('Bay length').value).toBe('300');
      expect(input('Opens at').value).toBe('200');
      expect(host.textContent).toContain('In the design: from Nose cone to Bulkhead.');
      expect(host.textContent).toContain('From your last flight of this design.');
      expect(host.textContent).toContain('Still needed: the shear pins (or None).');
      expect(host.textContent).toContain(GROUND_TEST);
      expect(useButton()).toBeNull();
      pick('Shear pins', '2-56');
      expect(host.textContent).toContain('Still needed: the number of shear pins.');
      type(input('Number of shear pins'), '3');
      expect(host.textContent).not.toContain('Still needed');
      expect(host.textContent).toContain(GROUND_TEST);
      expect(host.textContent).toContain(`Start ground testing at ${grams(useButton()).toFixed(2)} g`);
      expect(host.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
      act(() => { useButton()!.click(); });
      expect(onUse).toHaveBeenCalledExactlyOnceWith(grams(useButton()));
      expect(host.querySelector('a')!.href).toContain('https://bp.mountainmanrockets.com/?cfg=1&');
    } finally { cleanup(); }
  });

  it('leaves unknown values empty and says what to do', () => {
    const { host, input, useButton, cleanup } = setup({ opening: null,
      bay: { boreM: null, lengthM: null, front: null, back: null, nose: null, note: 'The bay is in the nose cone. Type its length.' } }, 'primary', { pins: 'none' });
    try {
      for (const label of ['Bay inner diameter', 'Bay length', 'Opens at']) expect(input(label).value, label).toBe('');
      expect(host.textContent).toContain('Fly this design, or type the height where it opens.');
      expect(host.textContent).toContain('The bay is in the nose cone. Type its length.');
      expect(host.textContent).toContain('Still needed: the inner diameter of the bay, the length of the bay, the opening height.');
      expect(host.textContent).toContain(GROUND_TEST);
      expect(useButton()).toBeNull();
    } finally { cleanup(); }
  });

  it('lets a typed value win, names the value in the design, and returns to it when emptied', () => {
    const { host, input, type, blur, useButton, typed, render, cleanup } = setup({}, 'primary', { pins: { type: '2-56', count: 3 } });
    try {
      const first = grams(useButton());
      type(input('Bay length'), '600');
      expect(grams(useButton()) / first).toBeCloseTo(2, 1);
      expect(host.textContent).toContain('You typed this. The design has 300 mm. Clear the box to use that.');
      render('primary', { bay: { ...known.bay, lengthM: 0.4 } });
      expect(input('Bay length').value).toBe('600');
      type(input('Bay length'), '');
      blur(input('Bay length'));
      expect(typed().lengthM).toBeUndefined();
      expect(input('Bay length').value).toBe('400');
    } finally { cleanup(); }
  });

  it('starts the backup from the same values with a quarter more', () => {
    const { host, input, type, useButton, render, cleanup } = setup({}, 'primary', { pins: { type: '2-56', count: 3 } });
    try {
      expect(input('Extra for the backup')).toBeNull();
      const primary = grams(useButton());
      render('backup');
      expect(input('Extra for the backup').value).toBe('25');
      expect(grams(useButton()) / primary).toBeCloseTo(1.25, 1);
      type(input('Extra for the backup'), '0');
      expect(grams(useButton())).toBe(primary);
      expect(host.textContent).toContain(GROUND_TEST);
    } finally { cleanup(); }
  });

  it('shows the separation speed only with both weights', () => {
    const { host, input, type, cleanup } = setup({ wholeKg: 6.8 }, 'primary', { pins: { type: '2-56', count: 3 } });
    try {
      expect(host.textContent).not.toContain('separate at about');
      type(input('Part that is pushed off'), '900');
      expect(host.textContent).toContain('separate at about');
    } finally { cleanup(); }
  });
});
