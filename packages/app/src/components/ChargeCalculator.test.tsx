// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import type { ChargeRole } from '../tree/chargeFields.js';
import type { ChargeSource } from '../services/chargeSource.js';
import type { ChargeTyped } from '../services/chargeCalculator.js';
import { ChargeCalculator } from './ChargeCalculator.js';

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
      host={{ source: () => ({ ...known, ...from }), typed: id => typed[id] ?? {}, onTyped: (id, next) => setTyped({ [id]: next }), onUse: () => true }} />;
  }
  const render = (shown = role, from = source) => act(() => root.render(<PrefsProvider><Harness role={shown} from={from} /></PrefsProvider>));
  render();
  const input = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label^="${label}"]`)!;
  const type = (el: HTMLInputElement, text: string) => {
    act(() => { el.focus(); });
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const blur = (el: HTMLInputElement) => act(() => { el.blur(); });
  const pick = (label: string, value: string) => act(() => {
    const el = host.querySelector<HTMLSelectElement>(`select[aria-label^="${label}"]`)!;
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const button = () => host.querySelector<HTMLButtonElement>('button[aria-label^="Use "]');
  return { host, render, input, type, blur, pick, button, onUse, typed: () => latest, cleanup: () => { act(() => root.unmount()); host.remove(); } };
}
const grams = (button: HTMLButtonElement | null) => Number(/([0-9.]+) g/.exec(button!.textContent)![1]);

describe('RECOVERY-CHARGES-1 the calculator in a charge row', () => {
  it('fills in the design, waits for the pins, and always says that a ground test decides', () => {
    const { host, input, type, pick, button, onUse, cleanup } = setup();
    try {
      expect(input('Bay inner diameter').value).toBe('100');
      expect(input('Bay length').value).toBe('300');
      expect(input('Opening height').value).toBe('200');
      expect(host.textContent).toContain('In the design: from Nose cone to Bulkhead.');
      expect(host.textContent).toContain('Above the launch site, from your last flight of this design.');
      expect(host.textContent).toContain('Still needed: the shear pins (or None).');
      expect(host.textContent).toContain(GROUND_TEST);
      expect(button()).toBeNull();
      pick('Shear pins', '2-56');
      expect(host.textContent).toContain('Still needed: the number of shear pins.');
      type(input('Number of shear pins'), '3');
      expect(host.textContent).not.toContain('Still needed');
      expect(host.textContent).toContain(GROUND_TEST);
      expect(host.textContent).toContain(`Start ground testing at ${grams(button()).toFixed(2)} g`);
      expect(host.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
      act(() => { button()!.click(); });
      expect(onUse).toHaveBeenCalledExactlyOnceWith(grams(button()));
      expect(host.querySelector('a')!.href).toContain('https://bp.mountainmanrockets.com/?cfg=1&');
    } finally { cleanup(); }
  });

  it('leaves unknown values empty and says what to do', () => {
    const { host, input, button, cleanup } = setup({ opening: { heightM: null, source: 'unknown' },
      bay: { boreM: null, lengthM: null, front: null, back: null, nose: null, note: 'The bay is in the nose cone. Type its length.' } }, 'primary', { pins: 'none' });
    try {
      for (const label of ['Bay inner diameter', 'Bay length', 'Opening height']) expect(input(label).value, label).toBe('');
      expect(host.textContent).toContain('Fly this design, or type the height above the launch site.');
      expect(host.textContent).toContain('The bay is in the nose cone. Type its length.');
      expect(host.textContent).toContain('Still needed: the inner diameter of the bay, the length of the bay, the opening height.');
      expect(host.textContent).toContain(GROUND_TEST);
      expect(button()).toBeNull();
    } finally { cleanup(); }
  });

  it('lets a typed value win, names the value in the design, and returns to it when emptied', () => {
    const { host, input, type, blur, button, typed, render, cleanup } = setup({}, 'primary', { pins: { type: '2-56', count: 3 } });
    try {
      const first = grams(button());
      type(input('Bay length'), '600');
      expect(grams(button()) / first).toBeCloseTo(2, 1);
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
    const { host, input, type, button, render, cleanup } = setup({}, 'primary', { pins: { type: '2-56', count: 3 } });
    try {
      expect(input('Backup extra')).toBeNull();
      const primary = grams(button());
      render('backup');
      expect(input('Backup extra').value).toBe('25');
      expect(grams(button()) / primary).toBeCloseTo(1.25, 1);
      type(input('Backup extra'), '0');
      expect(grams(button())).toBe(primary);
      expect(host.textContent).toContain(GROUND_TEST);
    } finally { cleanup(); }
  });

  it('shows the separation speed only with both weights', () => {
    const { host, input, type, cleanup } = setup({ wholeKg: 6.8 }, 'primary', { pins: { type: '2-56', count: 3 } });
    try {
      expect(host.textContent).not.toContain('a separation at about');
      type(input('Part pushed off'), '900');
      expect(host.textContent).toContain('a separation at about');
    } finally { cleanup(); }
  });

  it('shows no number and no Use while a box holds a refused value', () => {
    const { host, input, type, blur, pick, button, cleanup } = setup({}, 'primary', { pins: { type: '2-56', count: 3 } });
    try {
      const three = grams(button());
      // "5" is accepted on the way to "55", which is refused: no button for 5 pins may stay.
      type(input('Number of shear pins'), '5');
      expect(grams(button())).toBeGreaterThan(three);
      type(input('Number of shear pins'), '55');
      expect(button()).toBeNull();
      expect(host.textContent).toContain('Finish or correct the number you are typing to see a result.');
      expect(host.textContent).not.toContain('Start ground testing at');
      expect(host.textContent).toContain(GROUND_TEST);
      blur(input('Number of shear pins'));
      expect(grams(button())).toBe(three);
      for (const text of ['50000', '.', '-']) {
        type(input('Bay length'), text);
        expect(button(), text).toBeNull();
        blur(input('Bay length'));
        expect(grams(button()), text).toBe(three);
      }
      type(input('Number of shear pins'), '55');
      pick('Shear pins', 'none');
      expect(button()).not.toBeNull();
    } finally { cleanup(); }
  });

  it('passes every setting on: a fuller bay, more friction and a higher safety factor need more powder', () => {
    const { input, type, pick, button, cleanup } = setup({}, 'primary', { pins: { type: '2-56', count: 3 } });
    try {
      let last = grams(button());
      const more = () => { const now = grams(button()); expect(now).toBeGreaterThan(last); last = now; };
      pick('How full is the bay', '1'); more();
      type(input('Joint friction'), '10'); more();
      type(input('Safety factor'), '80'); more();
      type(input('Opening height'), '3000'); more();
      type(input('Bay inner diameter'), '60');
      expect(grams(button())).not.toBe(last);
    } finally { cleanup(); }
  });

  it('says what a closed shoulder and the motor tube are worth in bay length', () => {
    const bay = { ...known.bay, closedShoulderM: 0.07, motorSpaceM: 0.11, note: 'The motor tube is empty.' };
    const { host, render, cleanup } = setup({ bay }, 'primary', { pins: 'none' });
    try {
      expect(host.textContent).toContain('from Nose cone to Bulkhead. This counts 70 mm (2.756 in) that a closed shoulder fills.');
      expect(host.textContent).toContain('The motor tube is empty. That space is worth about 110 mm (4.331 in) of bay length: type a longer bay to count it.');
      render('primary', { bay: { ...bay, motorSpaceM: -0.05 } });
      expect(host.textContent).toContain('type a shorter bay to count it.');
    } finally { cleanup(); }
  });

  it('steps a length by a small amount', () => {
    const { host, input, cleanup } = setup({}, 'primary', { pins: 'none' });
    try {
      act(() => { input('Bay inner diameter').closest('.numfield')!.querySelector('button')!.click(); });
      expect(Number(input('Bay inner diameter').value)).toBeCloseTo(101, 6);
      expect(host.textContent).toContain('You typed this. The design has 100 mm.');
    } finally { cleanup(); }
  });

  it('says why a height is missing or whose it is', () => {
    const pins = { pins: { type: '2-56', count: 3 } } as const;
    for (const [source, text] of [['never', 'set to Never'], ['not-opened', 'did not open in your last flight'], ['unknown', 'Fly this design']] as const) {
      const { host, button, cleanup } = setup({ opening: { heightM: null, source } }, 'primary', pins);
      try { expect(host.textContent).toContain(text); expect(button()).toBeNull(); } finally { cleanup(); }
    }
    const setting = setup({ opening: { heightM: 150, source: 'setting' } }, 'primary', pins);
    try { expect(setting.host.textContent).toContain('from the deployment setting.'); expect(setting.input('Opening height').value).toBe('150'); } finally { setting.cleanup(); }
    const typedHeight = setup({ opening: { heightM: null, source: 'unknown' } }, 'primary', { ...pins, heightM: 500 });
    try { expect(typedHeight.host.textContent).toContain('You typed this, for this flight configuration only.'); } finally { typedHeight.cleanup(); }
    const flown = setup({}, 'primary', { ...pins, heightM: 500 });
    try { expect(flown.host.textContent).toContain('You typed this. The last flight has 200 m.'); } finally { flown.cleanup(); }
    const tooHigh = setup({ opening: { heightM: 20000, source: 'flight' } }, 'primary', pins);
    try {
      expect(tooHigh.host.textContent).toContain('The last flight gives 20000 m, which the formulas do not cover.');
      expect(tooHigh.button()).toBeNull();
    } finally { tooHigh.cleanup(); }
  });
});
