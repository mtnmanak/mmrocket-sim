import { SAFETY_LIMIT_KEYS } from '../services/safetyLimits.js';
// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PreferencesDialog } from './PreferencesDialog.js';
import { ScreenModeSwitch } from './ScreenModeSwitch.js';
import { AERO_NAME, aeroChoiceOf, effectiveAero, PrefsProvider, usePrefs, type AeroChoice, type Preferences } from '../prefs/PrefsContext.js';
import { fmtFieldValue, METRIC_UNITS, QUANTITY_LABEL, siToUi, UNITS, type Quantity } from '../prefs/units.js';
import { MAX_PRINTER_DIMENSION_M } from '../prefs/printers.js';
import guide from '../../user-guide.md?raw';
import ts from 'typescript';
import { CHANGELOG } from '../changelog.js';

/**
 * The 3D-printing section: picking a machine fills the build volume, typing
 * over any of it makes the machine "Custom", and every dimension goes through
 * the app's normal length plumbing — so a build volume typed in inches lands
 * in the store as metres, like every other length.
 *
 * Rendered through react-dom's own root API with React's `act` (no
 * @testing-library in this workspace — see SiteBand.test.tsx).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STORAGE_KEY = 'online-openrocket.prefs.v1';

let host: HTMLDivElement;
let root: Root;

const stored = (): Preferences => JSON.parse(localStorage.getItem(STORAGE_KEY)!) as Preferences;

const printerSelect = (): HTMLSelectElement =>
  [...host.querySelectorAll('select')].find(
    (s) => [...s.options].some((o) => o.value === 'bambu-h2d'),
  ) as HTMLSelectElement;

/** A label's own words: its text without the unit chip's options, as getByLabelText reads it. */
const labelWords = (l: HTMLLabelElement): string => {
  const words = l.cloneNode(true) as HTMLLabelElement;
  words.querySelectorAll('select').forEach((s) => s.remove());
  return (words.textContent ?? '').replace(/\s+/g, ' ').trim();
};

/**
 * The control the label reading `words` reaches: the DOM's own `label.control`.
 * A label with no `for` reaches nothing, or its first labelable descendant —
 * the unit chip — so this finds a field only through a real association.
 * (getByLabelText would also take a matching aria-label, and pass unassociated.)
 */
const byLabel = (words: string, container = host): HTMLElement | null =>
  [...container.querySelectorAll('label')].find((l) => labelWords(l) === words)?.control ?? null;

const axis = (label: string): HTMLInputElement | null => byLabel(label) as HTMLInputElement | null;

const pick = (el: HTMLSelectElement, value: string) => act(() => {
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
});

/** React tracks the last value it wrote; go through the native setter or the
 *  synthetic onChange never fires. */
const type = (el: HTMLInputElement, value: string) => act(() => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});

const mount = () => act(() => root.render(
  <PrefsProvider><PreferencesDialog onClose={() => {}} /></PrefsProvider>,
));

function withOtherTab(render: ReactNode, check: (other: HTMLDivElement) => void) {
  const otherHost = document.body.appendChild(document.createElement('div'));
  const otherRoot = createRoot(otherHost);
  try {
    act(() => otherRoot.render(<PrefsProvider>{render}</PrefsProvider>));
    check(otherHost);
  } finally { act(() => otherRoot.unmount()); otherHost.remove(); }
}

it('turns Daylight off when a stale tab selects Light', () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme: 'dark', themeExplicit: true, daylight: false }));
  act(() => root.render(<PrefsProvider><ScreenModeSwitch /></PrefsProvider>));
  withOtherTab(<ScreenModeSwitch />, other => {
    act(() => other.querySelector<HTMLButtonElement>('[aria-label="Daylight"]')!.click());
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Light"]')!.click());
    expect(stored()).toMatchObject({ theme: 'light', themeExplicit: true, daylight: false });
  });
});

it.each([
  ['on', 'off', 'compact', true, true],
  ['off', 'compact', 'on', true, false],
] as const)('writes the whole workspace bar choice (%s, then %s, then stale %s)', (initial, first, second, sticky, compact) => {
  const label = 'Keep the rocket summary and tabs in view while scrolling';
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ stickyWorkspaceBar: initial === 'on', compactWorkspaceBar: false }));
  mount();
  withOtherTab(<PreferencesDialog onClose={() => {}} />, other => {
    pick(byLabel(label, other) as HTMLSelectElement, first);
    pick(byLabel(label) as HTMLSelectElement, second);
    expect(stored()).toMatchObject({ stickyWorkspaceBar: sticky, compactWorkspaceBar: compact });
  });
});

it('preserves the Mach limit when a stale tab edits arming altitude', () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ units: { altitude: 'm' } }));
  mount();
  withOtherTab(<PreferencesDialog onClose={() => {}} />, other => {
    type(byLabel('Maximum Mach', other) as HTMLInputElement, '0.8');
    type(axis('Electronics arming altitude (AGL)')!, '100');
    expect(stored().flightAdvisories).toEqual({ maxMach: 0.8, armingAltitudeM: 100 });
  });
});

it('preserves the edited bed width when a stale tab edits joint clearance', () => {
  mount();
  pick(printerSelect(), 'bambu-h2d');
  withOtherTab(<PreferencesDialog onClose={() => {}} />, other => {
    type(byLabel('Bed X', other) as HTMLInputElement, '320');
    type(axis('Joint clearance (per side)')!, '0.25');
    expect(stored().printer).toMatchObject({ x: 0.32, clearance: 0.00025, preset: 'custom' });
  });
});

it('persists both aerodynamics fields when a stale tab selects Auto after Classic', () => {
  mount();
  const other = createRoot(document.createElement('div'));
  let first!: ReturnType<typeof usePrefs>;
  function Probe() { first = usePrefs(); return null; }
  try {
    act(() => other.render(<PrefsProvider><Probe /></PrefsProvider>));
    act(() => { first.editPrefs(latest => ({ ...latest, aeroModel: 'classic', rogersKbf: false })); });
    pick(byLabel('Aerodynamics model') as HTMLSelectElement, 'auto');
  } finally { act(() => other.unmount()); }
  const reloaded = createRoot(document.createElement('div'));
  try {
    act(() => reloaded.render(<PrefsProvider><Probe /></PrefsProvider>));
    expect(effectiveAero(first.prefs, first.aeroOverride)).toEqual({ aeroMode: 'auto', effectiveKbf: true });
  } finally { act(() => reloaded.unmount()); }
});

it('persists the complete Metric preset when another tab changed a unit', () => {
  mount();
  const other = createRoot(document.createElement('div'));
  let first!: ReturnType<typeof usePrefs>;
  function Probe() { first = usePrefs(); return null; }
  try {
    act(() => other.render(<PrefsProvider><Probe /></PrefsProvider>));
    act(() => { first.editPrefs(latest => ({ ...latest, units: { ...latest.units, altitude: 'ft' } })); });
    act(() => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Metric defaults')!.click());
    expect(stored().units).toEqual(METRIC_UNITS);
  } finally { act(() => other.unmount()); }
});

it('THM describes the header modes while keeping the full Display selects', () => {
  mount();
  expect(byLabel('Theme')).not.toBeNull();
  expect(byLabel('Daylight mode')).not.toBeNull();
  expect(host.textContent).toContain('Dark | Light | Daylight');
  expect(host.textContent).toContain('switch in the header');
  expect([...((byLabel('Theme') as HTMLSelectElement).options)].map(o => o.textContent)).toEqual(['Light', 'Dark', 'Follow system']);
  expect(guide).toContain('**seven-step tour** first lets you choose **Dark**, **Light**, or **Daylight**');
  expect(guide).toContain('**Follow system** is only in Preferences');
  expect(guide).toContain('header highlights the current system theme');
  expect(guide).toContain('To leave Daylight from the header, tap **Dark** or **Light**');
});

it('row 140 offers an off-by-default layout choice with the short-window hint', () => {
  mount();
  const select = byLabel('Keep the rocket summary and tabs in view while scrolling') as HTMLSelectElement;
  expect(select).not.toBeNull();
  expect(select.value).toBe('off');
  expect(document.getElementById(select.getAttribute('aria-describedby')!)?.textContent).toContain('shorter than 700 px');
  expect(document.getElementById(select.getAttribute('aria-describedby')!)?.textContent).toContain('Phone tabs always stay at the bottom.');
  pick(select, 'on');
  expect(stored().stickyWorkspaceBar).toBe(true);
  expect(select.value).toBe('on');
  pick(select, 'off');
  expect(stored().stickyWorkspaceBar).toBe(false);
});

it('N005 offers displayed decimals as a persisted, labelled preference', () => {
  mount();
  const precision = byLabel('Displayed decimals') as HTMLSelectElement;
  expect(precision).not.toBeNull();
  expect(precision.value).toBe('auto');
  pick(precision, '4');
  expect(stored().fieldPrecision).toBe(4);
  pick(precision, 'auto');
  expect(stored().fieldPrecision).toBe('auto');
});

it('F150 offers compact phones beside On and Off, and persists all three choices', () => {
  mount();
  const sticky = () => byLabel('Keep the rocket summary and tabs in view while scrolling') as HTMLSelectElement;
  expect([...sticky().options].map(o => [o.value, o.textContent])).toEqual([
    ['off', 'Off'], ['on', 'On'], ['compact', 'On — compact on phones'],
  ]);
  expect(guide).toContain('On — compact on phones');
  for (const choice of ['compact', 'on', 'off', 'compact']) {
    pick(sticky(), choice);
    expect(stored().stickyWorkspaceBar).toBe(choice !== 'off');
    expect(stored().compactWorkspaceBar).toBe(choice === 'compact');
    act(() => root.unmount());
    root = createRoot(host);
    mount();
    expect(sticky().value).toBe(choice);
  }
});

// audit 2026-10-11, CR-2: check live paths against the controls people can find.
// Releases through 0.180 are frozen history, allow-listed by version; never
// excuse the newest entry, even when it is correcting an older release.
const FROZEN_CHANGELOG_VERSIONS = new Set(
  Array.from({ length: 180 }, (_, i) => `0.${String(i + 1).padStart(3, '0')}`),
);
const shippedSources = import.meta.glob<string>(['../**/*.tsx', '!../**/*.test.tsx'], {
  query: '?raw', import: 'default', eager: true,
});

it('CR-2: current changelog, guide and shipped titles name rendered Preferences controls', () => {
  mount();
  pick(printerSelect(), 'bambu-h2d');
  const names = [...new Set([
    ...[...host.querySelectorAll('h2, h3')].map(e => e.textContent!.trim()),
    ...[...host.querySelectorAll('label')].map(labelWords),
    ...[...host.querySelectorAll('option')].map(e => e.textContent!.split(' — ')[0]!.trim()),
  ])].sort((a, b) => b.length - a.length);
  const badPaths = (text: string): string[] => {
    const plain = text.replace(/[*`]/g, '');
    const bad: string[] = [];
    for (const match of plain.matchAll(/Preferences\s*→\s*/g)) {
      let tail = plain.slice(match.index + match[0].length);
      for (;;) {
        const name = names.find(n => tail.startsWith(n)
          && /^(?:$|\s*→|\s*[().,:;—]|\s+(?:is|can|to|sets|offers|nor|as|has|and|adds)\b)/.test(tail.slice(n.length)));
        if (!name) { bad.push(tail.split('\n')[0]!.slice(0, 100)); break; }
        tail = tail.slice(name.length).trimStart();
        if (!tail.startsWith('→')) break;
        tail = tail.slice(1).trimStart();
      }
    }
    return bad;
  };
  // Pin the guard's failure modes too: unknown names and invented suffixes
  // must fail even when the section or the beginning of an option is real.
  for (const invalid of ['Preferences → length', 'Preferences → Units of measure → Length',
    'Preferences → Aerodynamics → Supersonic aerodynamics.']) {
    expect(badPaths(invalid), invalid).not.toEqual([]);
  }
  const current = CHANGELOG[0]!;
  expect(FROZEN_CHANGELOG_VERSIONS.has(current.version)).toBe(false);
  const copy: [string, string][] = [
    [`CHANGELOG[0] (${current.version})`, [current.title, ...current.summary ?? [], ...current.items].join('\n')],
    ['user-guide.md', guide],
  ];
  for (const [file, source] of Object.entries(shippedSources)) {
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node) => {
      if (ts.isJsxAttribute(node) && node.name.getText(ast) === 'title' && node.initializer) {
        const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
        if (value && ts.isStringLiteralLike(value)) copy.push([file, value.text]);
        else if (value && ts.isTemplateExpression(value)) {
          copy.push([file, value.head.text + value.templateSpans.map(s => ` ${s.literal.text}`).join('')]);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  expect(copy.filter(([, text]) => text.includes('Preferences →')).length).toBeGreaterThan(4);
  for (const [file, text] of copy) expect(badPaths(text), file).toEqual([]);
});

beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

describe('Preferences → Flight advice (N007/N010)', () => {
  it.each([
    ['Compare an impulse band after Launch', 'impulseBand'],
    ['Compare surface finishes at Launch', 'compareFinishes'],
  ] as const)('starts %s off and saves the opt-in choice', (label, key) => {
    mount();
    const checkbox = byLabel(label) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    act(() => checkbox.click());
    expect(stored()[key]).toBe(true);
    act(() => checkbox.click());
    expect(stored()[key]).toBe(false);
  });

  it.each([
    ['Maximum airspeed', 'maxAirspeedMs'],
    ['Maximum Mach', 'maxMach'],
    ['Electronics arming altitude (AGL)', 'armingAltitudeM'],
    ['Arming caution band', 'armingCautionBandM'],
  ] as const)('refuses an oversized finite %s', (name, key) => {
    mount();
    pick(byLabel(QUANTITY_LABEL.altitude) as HTMLSelectElement, 'm');
    pick(byLabel(QUANTITY_LABEL.velocity) as HTMLSelectElement, 'm/s');
    type(axis(name)!, '0.8');
    const before = stored().flightAdvisories?.[key];
    expect(before).toBeCloseTo(0.8);
    act(() => axis(name)!.focus());
    type(axis(name)!, '1e308');
    expect(axis(name)?.getAttribute('aria-invalid')).toBe('true');
    expect(stored().flightAdvisories?.[key]).toBe(before);
  });

  it('S3c-g5 refuses printer and advice drafts that would overflow in another unit', () => {
    mount();
    pick(printerSelect(), 'bambu-h2d');
    pick(byLabel(QUANTITY_LABEL.length) as HTMLSelectElement, 'm');
    pick(byLabel(QUANTITY_LABEL.altitude) as HTMLSelectElement, 'm');
    pick(byLabel(QUANTITY_LABEL.velocity) as HTMLSelectElement, 'm/s');
    type(axis('Electronics arming altitude (AGL)')!, '120');
    type(axis('Maximum airspeed')!, '80');
    type(axis('Arming caution band')!, '10');
    const before = stored();
    for (const label of ['Bed X', 'Bed Y', 'Maximum Z', 'Joint clearance (per side)',
      'Electronics arming altitude (AGL)', 'Maximum airspeed', 'Arming caution band']) {
      const input = axis(label)!;
      act(() => input.focus());
      type(input, '1e308');
      expect(input.getAttribute('aria-invalid'), label).toBe('true');
      act(() => input.blur());
    }
    pick(byLabel(QUANTITY_LABEL.length) as HTMLSelectElement, 'mm');
    pick(byLabel(QUANTITY_LABEL.altitude) as HTMLSelectElement, 'ft');
    pick(byLabel(QUANTITY_LABEL.velocity) as HTMLSelectElement, 'km/h');
    expect(stored().printer).toEqual(before.printer);
    expect(stored().flightAdvisories).toEqual(before.flightAdvisories);
    expect(axis('Bed X')?.value).toMatch(/^\d/);
    expect(axis('Electronics arming altitude (AGL)')?.value).toMatch(/^\d/);
    expect(axis('Maximum airspeed')?.value).toMatch(/^\d/);
  });

  it('S3c-g5 removes an oversized stored bed and turns off oversized restored advisory thresholds', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      units: { length: 'mm', altitude: 'ft', velocity: 'km/h' },
      printer: { x: 1e308, y: 0.2, z: 0.2 },
      flightAdvisories: { armingAltitudeM: 1e308, maxAirspeedMs: 1e308, armingCautionBandM: 1e308 },
    }));
    mount();
    expect(axis('Bed X')).toBeNull();
    for (const label of ['Electronics arming altitude (AGL)', 'Maximum airspeed', 'Arming caution band']) {
      expect(axis(label)?.value, label).toBe('');
      expect(axis(label)?.placeholder, label).toBe('Off');
    }
  });

  it.each(['km', 'mi'])('H1 refuses an altitude that overflows SI in %s', unit => {
    mount();
    pick(byLabel(QUANTITY_LABEL.altitude) as HTMLSelectElement, unit);
    type(axis('Electronics arming altitude (AGL)')!, '10');
    const before = stored().flightAdvisories?.armingAltitudeM;
    act(() => axis('Electronics arming altitude (AGL)')!.focus());
    type(axis('Electronics arming altitude (AGL)')!, '1e308');
    expect(axis('Electronics arming altitude (AGL)')?.getAttribute('aria-invalid')).toBe('true');
    expect(stored().flightAdvisories?.armingAltitudeM).toBe(before);
  });
  it('starts blank, stores SI through the selected units and clearing turns advice off', () => {
    mount();
    for (const name of ['Maximum airspeed', 'Maximum Mach', 'Electronics arming altitude (AGL)', 'Arming caution band']) {
      expect(axis(name)?.value).toBe('');
    }
    const velocity = byLabel('Velocity') as HTMLSelectElement;
    pick(velocity, 'ft/s');
    type(axis('Maximum airspeed')!, '100');
    expect(stored().flightAdvisories?.maxAirspeedMs).toBeCloseTo(30.48, 10);
    pick(byLabel(QUANTITY_LABEL.distance) as HTMLSelectElement, 'km');
    pick(byLabel(QUANTITY_LABEL.altitude) as HTMLSelectElement, 'ft');
    type(axis('Electronics arming altitude (AGL)')!, '100');
    expect(stored().flightAdvisories?.armingAltitudeM).toBeCloseTo(30.48, 10);
    expect(stored().units.distance).toBe('km');
    type(axis('Maximum airspeed')!, '');
    expect(stored().flightAdvisories?.maxAirspeedMs).toBeUndefined();
    expect(host.textContent).toContain('structural rating');
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

describe('Preferences → 3D printing', () => {
  it('keeps the displayed printer ceiling in inches across reload', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ units: { length: 'in' } }));
    mount();
    pick(printerSelect(), 'bambu-h2d');
    const maximum = fmtFieldValue(siToUi('length', 'in', MAX_PRINTER_DIMENSION_M), 'auto');
    for (const label of ['Bed X', 'Bed Y', 'Maximum Z', 'Joint clearance (per side)']) {
      act(() => axis(label)!.focus());
      type(axis(label)!, maximum);
      act(() => axis(label)!.blur());
    }
    act(() => root.unmount());
    root = createRoot(host);
    mount();
    expect(printerSelect().value).toBe('custom');
    for (const label of ['Bed X', 'Bed Y', 'Maximum Z', 'Joint clearance (per side)']) {
      expect(axis(label)?.value).toBe(maximum);
    }
  });

  it.each(['Bed X', 'Bed Y', 'Maximum Z', 'Joint clearance (per side)'])('refuses oversized finite %s typed in metres', label => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ units: { length: 'm' } }));
    mount();
    pick(printerSelect(), 'bambu-h2d');
    const before = stored().printer;
    act(() => axis(label)!.focus());
    type(axis(label)!, '1e308');
    expect(axis(label)?.getAttribute('aria-invalid')).toBe('true');
    act(() => axis(label)!.blur());
    expect(stored().printer).toEqual(before);
  });

  it('starts with no printer and no dimension fields at all', () => {
    mount();
    expect(printerSelect().value).toBe('');
    expect(axis('Bed X')).toBeNull();
    expect(axis('Maximum Z')).toBeNull();
  });

  it('picking a preset fills X/Y/Z, in millimetres on screen and metres in the store', () => {
    mount();
    pick(printerSelect(), 'prusa-mk4s');
    expect(axis('Bed X')!.value).toBe('250');
    expect(axis('Bed Y')!.value).toBe('210');
    expect(axis('Maximum Z')!.value).toBe('220');
    expect(stored().printer).toEqual({
      preset: 'prusa-mk4s', x: 0.25, y: 0.21, z: 0.22, margin: 0.008, clearance: 0.00015,
    });
  });

  it('editing any dimension switches the machine to Custom', () => {
    mount();
    pick(printerSelect(), 'bambu-h2d');
    expect(printerSelect().value).toBe('bambu-h2d');
    type(axis('Maximum Z')!, '400');
    expect(printerSelect().value).toBe('custom');
    expect(stored().printer!.preset).toBe('custom');
    expect(stored().printer!.z).toBeCloseTo(0.4, 12);
    // ...and the untouched axes keep the machine's numbers.
    expect(stored().printer!.x).toBeCloseTo(0.35, 12);
  });

  it('typing the preset numbers back in restores the machine', () => {
    mount();
    pick(printerSelect(), 'bambu-h2d');
    type(axis('Maximum Z')!, '400');
    type(axis('Maximum Z')!, '325');
    expect(printerSelect().value).toBe('bambu-h2d');
  });

  it('a build volume typed in inches is stored in metres', () => {
    // The whole reason the printer lives in SI: it rides the same siToUi /
    // uiToSi plumbing as every other length, so imperial works for free.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ units: { length: 'in' } }));
    mount();
    pick(printerSelect(), 'bambu-h2d');
    expect(Number(axis('Bed X')!.value)).toBeCloseTo(350 / 25.4, 3);
    type(axis('Bed X')!, '10');
    expect(stored().printer!.x).toBeCloseTo(0.254, 12);
    expect(stored().printer!.preset).toBe('custom');
  });

  it('joint clearance is editable and defaults to 0.15 mm', () => {
    mount();
    pick(printerSelect(), 'bambu-h2d');
    const clearance = byLabel('Joint clearance (per side)') as HTMLInputElement;
    expect(clearance.value).toBe('0.15');
    type(clearance, '0.05');
    expect(stored().printer!.clearance).toBeCloseTo(0.00005, 12);
    // Tuning the glue gap is not a different machine.
    expect(stored().printer!.preset).toBe('bambu-h2d');
  });

  it('Not set removes the printer and the fields with it', () => {
    mount();
    pick(printerSelect(), 'bambu-h2d');
    pick(printerSelect(), '');
    expect(axis('Bed X')).toBeNull();
    expect(stored().printer).toBeUndefined();
  });

  it('describes the margin the split really keeps: both bed edges, and the top of Z only', () => {
    // splitSolid.usableBox takes it off X and Y twice and off Z ONCE — the part
    // stands on the bed. This hint said "at each end of every axis", which the
    // button's own figure (usable Z = Z - 8 mm) contradicts (audit 2026-09-22).
    mount();
    const hint = [...host.querySelectorAll('p.prefs-hint')]
      .map((p) => p.textContent ?? '').find((t) => t.includes('kept clear'))!;
    expect(hint).toMatch(/8 mm.*is kept clear at both edges of the bed in X and Y/);
    expect(hint).toContain('at the top of Z');
    expect(hint).not.toContain('every axis');
  });

  it('Dec21:S4b-11 gives printer guidance in the selected length unit using the stored margin', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ units: { length: 'in' }, printer: {
      preset: 'custom', x: 0.25, y: 0.25, z: 0.25, margin: 0.0127, clearance: 0.00015,
    } }));
    mount();
    const hint = [...host.querySelectorAll('p.prefs-hint')].find(p => p.textContent?.includes('kept clear'))!;
    expect(hint.textContent).toMatch(/0\.5 in.*is kept clear/);
    expect(hint.textContent).toMatch(/0\.00591 in.*suits FDM/);
    expect(hint.textContent).toMatch(/0\.00197 in.*only/);
  });

  /**
   * Audit 2026-09-30: each box's label was a bare sibling, so it reached the
   * unit chip inside it — clicking "Bed X" focused the chip, not the box — and
   * the box was named by a second copy of the words in an aria-label, which had
   * already drifted: "Joint clearance" under "Joint clearance (per side)".
   */
  it('each box is the control of the label above it, and has no second name', () => {
    mount();
    pick(printerSelect(), 'bambu-h2d');
    for (const words of ['Bed X', 'Bed Y', 'Maximum Z', 'Joint clearance (per side)']) {
      const box = byLabel(words);
      expect(box?.tagName, words).toBe('INPUT');
      expect(box!.getAttribute('aria-label'), words).toBeNull();
    }
    expect(axis('Maximum Z')!.value).toBe('325');
    expect(axis('Joint clearance (per side)')!.value).toBe('0.15');
  });
});

/**
 * Audit 2026-09-30: every select in the dialog sat beside a bare <label> and
 * was named by an aria-label repeating its words. The label was tied to
 * nothing — clicking it did nothing — and the name lived in two strings.
 * jsx-a11y saw eight of them; the units grid's eleven hold their words in an
 * expression, which the rule assumes may contain a control, and were the same.
 */
describe('Preferences → every label names its own control', () => {
  const QUANTITIES = Object.keys(UNITS) as Quantity[];
  /**
   * The other selects: the words beside each, a value to pick (never the
   * default), and where that pick lands.
   */
  const SETTINGS: [string, string, (p: Preferences) => unknown][] = [
    ['Displayed decimals', '4', (p) => String(p.fieldPrecision ?? 'auto')],
    ['Round components entered as', 'radius', (p) => p.radiusMode],
    ['Stability shown as', 'pct', (p) => p.stabilityUnit],
    ['CG / CP markers in 3D', 'callout', (p) => p.markers3d],
    ['Theme', 'light', (p) => p.theme],
    ['Daylight mode', 'on', (p) => (p.daylight ? 'on' : 'off')],
    ['Keep the rocket summary and tabs in view while scrolling', 'on', (p) => (p.stickyWorkspaceBar ? 'on' : 'off')],
    ['First-run tour', 'off', (p) => (p.tourOff ? 'off' : 'on')],
    ['Aerodynamics model', 'supersonic', (p) => aeroChoiceOf(p)],
    ['Printer', 'bambu-h2d', (p) => p.printer?.preset],
  ];

  /**
   * Each label is shown to reach ITS select, not merely a select: the pick has
   * to MOVE the setting the words name. A value chosen off whatever the reached
   * select showed proved less. Velocity and Wind speed offer one list, and
   * Rocket and Motor dimensions share three units, so that value could already
   * be the named setting's own: Wind speed's label reaching the Velocity select
   * passed.
   */
  it('each select is the control of the label beside it, and has no second name', () => {
    let live: Preferences | undefined;
    function Live() {
      live = usePrefs().prefs;
      return null;
    }
    act(() => root.render(
      <PrefsProvider><Live /><PreferencesDialog onClose={() => {}} /></PrefsProvider>,
    ));
    const check = (words: string, value: string, read: (p: Preferences) => unknown) => {
      const select = byLabel(words) as HTMLSelectElement | null;
      expect(select?.tagName, words).toBe('SELECT');
      expect(select!.getAttribute('aria-label'), words).toBeNull();
      expect(read(live!), `${words} already reads ${value}`).not.toBe(value);
      pick(select!, value);
      expect(read(stored()), words).toBe(value);
    };
    for (const q of QUANTITIES) {
      check(QUANTITY_LABEL[q], UNITS[q].map((u) => u.symbol).find((s) => s !== live!.units[q])!, (p) => p.units[q]);
    }
    for (const [words, value, read] of SETTINGS) check(words, value, read);
  });

  it('every label in the dialog reaches its own field, never a unit chip, and the field has no second name', () => {
    mount();
    pick(printerSelect(), 'bambu-h2d'); // every field on screen
    const labels = [...host.querySelectorAll('label')];
    expect(labels).toHaveLength(QUANTITIES.length + SETTINGS.length + 10 + SAFETY_LIMIT_KEYS.length);
    for (const l of labels) {
      const control = l.control;
      expect(control, `"${labelWords(l)}" labels nothing`).not.toBeNull();
      expect(control!.classList.contains('unit-chip'), labelWords(l)).toBe(false);
      expect(control!.hasAttribute('aria-label'), labelWords(l)).toBe(false);
    }
    // One label each way. Two labels reaching one field leave another with no
    // label and no name at all, which the loop above cannot see.
    const reached = labels.map((l) => l.control);
    const fields = [...host.querySelectorAll<HTMLElement>('select, input')]
      .filter((f) => !f.classList.contains('unit-chip'));
    expect(new Set(reached).size, 'two labels reach one field').toBe(labels.length);
    expect(fields.filter((f) => !reached.includes(f)).map((f) => f.id), 'fields no label reaches').toEqual([]);
    expect(fields).toHaveLength(labels.length);
  });

  it('clicking the words reaches the select (happy-dom forwards the click; a browser focuses it)', () => {
    mount();
    const theme = byLabel('Theme')!;
    let clicks = 0;
    theme.addEventListener('click', () => { clicks++; });
    const label = [...host.querySelectorAll('label')].find((l) => labelWords(l) === 'Theme')!;
    act(() => { label.click(); });
    expect(clicks).toBe(1);
  });
});

/**
 * The First-run tour setting. Two localStorage keys were involved and this
 * select only ever wrote one of them: the preference blob, while the tour's
 * own "seen" flag lives under its own key and was written solely by
 * dismissing the tour. That made Off look inert (the seen flag was already
 * suppressing the tour) and made On a dead option — nothing cleared the flag,
 * so "show once to new visitors" could never show it to anyone again.
 */
describe('Preferences → First-run tour', () => {
  const TOUR_KEY = 'online-openrocket.tour.v1';
  const tourSelect = (): HTMLSelectElement => byLabel('First-run tour') as HTMLSelectElement;

  it('Off is durable — it stores the preference AND the tour’s own seen flag', () => {
    mount();
    pick(tourSelect(), 'off');
    expect(stored().tourOff).toBe(true);
    expect(localStorage.getItem(TOUR_KEY)).toBe('done');
  });

  it('the select stays on Off afterwards (the "it reverted" symptom)', () => {
    mount();
    pick(tourSelect(), 'off');
    expect(tourSelect().value).toBe('off');
  });

  it('On genuinely re-arms the tour — it clears the seen flag', () => {
    localStorage.setItem(TOUR_KEY, 'done');
    mount();
    pick(tourSelect(), 'off');
    pick(tourSelect(), 'on');
    expect(stored().tourOff).toBe(false);
    // A marker, not a removal: shouldAutoStartTour also refuses once a session
    // exists, and by the time anyone opens Preferences one always does — so
    // clearing the flag alone would leave "On" a dead option.
    expect(localStorage.getItem(TOUR_KEY)).toBe('rearm');
  });
});

/**
 * The two-controls collision the owner asked to have exercised: the vitals
 * strip's session switch and this dialog's durable setting can disagree, and
 * the app must never leave the user looking at two selects showing different
 * models with nothing saying why.
 */
describe('Preferences → Aerodynamics vs the strip override', () => {
  const aeroSelect = (): HTMLSelectElement => byLabel('Aerodynamics model') as HTMLSelectElement;

  /** Renders the dialog plus a stand-in for the strip switch, one provider. */
  const mountBoth = () => act(() => root.render(
    <PrefsProvider>
      <StripStub />
      <PreferencesDialog onClose={() => {}} />
    </PrefsProvider>,
  ));

  function StripStub() {
    const { prefs, aeroOverride, setAeroOverride } = usePrefs();
    return (
      <select aria-label="strip" value={aeroOverride ?? aeroChoiceOf(prefs)}
        onChange={(e) => setAeroOverride(e.target.value as AeroChoice)}>
        <option value="kbf">kbf</option>
        <option value="eb">eb</option>
        <option value="auto">auto</option>
        <option value="supersonic">supersonic</option>
        <option value="hybrid">Hybrid (experimental)</option>
      </select>
    );
  }
  const strip = (): HTMLSelectElement => host.querySelector('select[aria-label="strip"]')!;

  it('K2: every option leads with the model’s one name, any description after " — "', () => {
    mount();
    const options = [...aeroSelect().options];
    expect(options.map((o) => o.value).sort()).toEqual(Object.keys(AERO_NAME).sort());
    for (const o of options) {
      const name = AERO_NAME[o.value as AeroChoice];
      expect(o.text === name || o.text.startsWith(`${name} — `), o.text).toBe(true);
      expect(o.text, 'the app, never "our"').not.toMatch(/\bour\b/i);
      // A description names another model by its one name too, never a second one ("Rogers Kbf").
      expect(o.text.replaceAll(AERO_NAME.kbf, ''), o.text).not.toMatch(/Rogers|Kbf/);
    }
  });

  it('the strip switch does NOT write the preference', () => {
    mountBoth();
    pick(strip(), 'supersonic');
    // The stored blob is either untouched or carries no aero fields at all.
    const raw = localStorage.getItem(STORAGE_KEY);
    expect(raw === null || JSON.parse(raw).aeroModel === undefined).toBe(true);
    // ...and the durable select still shows the durable value.
    expect(aeroSelect().value).toBe('kbf');
  });

  it('says so, rather than leaving two selects silently disagreeing', () => {
    mountBoth();
    pick(strip(), 'supersonic');
    expect(host.textContent).toContain('overriding the setting below');
    expect(host.querySelector('.message-caution')!.textContent).toContain('overriding the setting below');
    expect(host.textContent).toContain('Supersonic');
    // D7 §5, X14: it leads with what flies, ABOVE the durable select.
    const note = host.querySelector('.message-caution')!;
    expect(note.textContent).toMatch(/^⚠ Caution: Flying this session: Supersonic/);
    expect(note.nextElementSibling?.querySelector('select')).toBe(aeroSelect());
  });

  it('one click goes back to the stored preference', () => {
    mountBoth();
    pick(strip(), 'supersonic');
    const revert = Array.from(host.querySelectorAll('button'))
      .find((b) => (b.textContent ?? '').startsWith('Go back to')) as HTMLButtonElement;
    expect(revert.textContent).toBe('Go back to Rogers Modified Barrowman (Kbf)');
    revert.focus();
    act(() => { revert.click(); });
    expect(strip().value).toBe('kbf');
    expect(host.textContent).not.toContain('overriding the setting below');
    expect(document.activeElement).toBe(aeroSelect());
  });

  it('CHOOSING here outranks the strip — the newer, more deliberate act wins', () => {
    mountBoth();
    pick(strip(), 'supersonic');
    pick(aeroSelect(), 'eb');
    expect(stored().aeroModel).toBe('classic');
    expect(stored().rogersKbf).toBe(false);
    // The override is gone, so both controls agree again.
    expect(strip().value).toBe('eb');
    expect(host.textContent).not.toContain('overriding the setting below');
  });

  it('an UNRELATED preference write must not clear the override', () => {
    mountBoth();
    pick(strip(), 'supersonic');
    pick(byLabel('Daylight mode') as HTMLSelectElement, 'on');
    expect(strip().value).toBe('supersonic');
    expect(host.textContent).toContain('overriding the setting below');
  });

  it('no hint at all when the strip agrees with the preference', () => {
    mountBoth();
    pick(strip(), 'kbf'); // the stored default
    expect(host.textContent).not.toContain('overriding the setting below');
  });

  /**
   * The same choice made from either control flies the same physics (audit
   * 2026-09-22, row 499). The choice → (model, Kbf) mapping used to be written
   * twice — here and in PrefsContext's override branch — kept in step only by
   * a comment, so one edit could fly a different rocket depending on which
   * select set it. Both now read prefsForAeroChoice; this pins the outcome.
   */
  it('each choice made here flies exactly what the strip flies for it', () => {
    const choices: AeroChoice[] = ['eb', 'kbf', 'auto', 'supersonic', 'hybrid'];
    mountBoth();
    for (const c of choices) {
      pick(aeroSelect(), c);
      // Chosen here: no override, so what flies is the stored preference.
      expect(effectiveAero(stored(), null), c).toEqual(effectiveAero(stored(), c));
      // And the strip shows the choice made.
      expect(strip().value).toBe(c);
    }
  });
});

describe('Preferences → CG / CP markers in 3D', () => {
  const markerSelect = (): HTMLSelectElement => byLabel('CG / CP markers in 3D') as HTMLSelectElement;

  it('defaults to showing everything, and stores nothing until asked', () => {
    mount();
    expect(markerSelect().value).toBe('both');
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('persists the choice', () => {
    mount();
    pick(markerSelect(), 'off');
    expect(stored().markers3d).toBe('off');
    pick(markerSelect(), 'callout');
    expect(stored().markers3d).toBe('callout');
  });
});

it.each(['Bed X', 'Bed Y', 'Maximum Z'])('S3cg-4: marks zero %s invalid without changing the stored size', (label) => {
  mount();
  pick(printerSelect(), 'prusa-mk4s');
  const before = stored().printer;
  const input = axis(label)!;
  act(() => input.focus());
  type(input, '0');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(stored().printer).toEqual(before);
});

it('edits safety limits in the velocity unit, refuses an inverted pair, persists and resets', () => {
  mount();
  pick(byLabel(QUANTITY_LABEL.velocity) as HTMLSelectElement, 'ft/s');
  const landing = axis('Maximum landing rate')!;
  act(() => landing.focus());
  type(landing, '25');
  act(() => landing.blur());
  expect(stored().safetyLimits?.maxLandingRate).toBeCloseTo(7.62);
  const opening = axis('Preferred opening speed')!;
  const alert = opening.closest('.field')!.querySelector('[role="alert"]')!;
  expect(alert.textContent).toBe('');
  act(() => opening.focus());
  type(opening, '110');
  expect(opening.getAttribute('aria-invalid')).toBe('true');
  expect(alert.textContent)
    .toBe('Preferred opening speed must be at or below the opening speed caution ceiling.');
  expect(stored().safetyLimits?.maxDeploymentVelocity).toBeUndefined();
  act(() => opening.blur());
  expect(alert.textContent).toBe('');
  expect(opening.hasAttribute('aria-invalid')).toBe(false);
  const margin = axis('Minimum static margin (cal)')!;
  act(() => margin.focus());
  type(margin, '-0.5');
  act(() => margin.blur());
  expect(stored().safetyLimits?.minStaticMargin).toBe(-0.5);
  withOtherTab(<PreferencesDialog onClose={() => {}} />, other => {
    expect((byLabel('Maximum landing rate', other) as HTMLInputElement).value).toBe('25');
    expect((byLabel('Minimum static margin (cal)', other) as HTMLInputElement).value).toBe('-0.5');
  });
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Reset maximum landing rate"]')!.click());
  expect(stored().safetyLimits).toEqual({ minStaticMargin: -0.5 });
  act(() => [...host.querySelectorAll('button')].find(button => button.textContent === 'Reset all to defaults')!.click());
  expect(stored().safetyLimits).toBeUndefined();
});

it('announces an unfocused spinner refusal without marking the committed value invalid', () => {
  mount();
  const margin = axis('Minimum static margin (cal)')!;
  const field = margin.closest('.field')!;
  const original = margin.value;
  // Leave the minimum at its default. Set the ceiling just above it.
  const ceiling = axis('Maximum static margin (cal)')!;
  act(() => ceiling.focus());
  type(ceiling, '1.05');
  act(() => ceiling.blur());
  act(() => field.querySelector<HTMLButtonElement>('[aria-label="Increment"]')!.click());
  expect(field.querySelector('[role="alert"]')?.textContent).toContain('Minimum static margin must be below maximum');
  expect(margin.value).toBe(original);
  expect(margin.hasAttribute('aria-invalid')).toBe(false);
  expect(field.querySelector<HTMLButtonElement>('[aria-label="Reset minimum static margin"]')?.disabled).toBe(true);
});

it('Dec21:S3d-3 refuses excessive speed drafts and falls back for an excessive stored speed', () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ units: { velocity: 'm/s' }, safetyLimits: { maxLandingRate: 100001 } }));
  mount();
  const landing = axis('Maximum landing rate')!;
  expect(landing.value).toBe('6.1');
  act(() => landing.focus());
  type(landing, '100000');
  expect(stored().safetyLimits?.maxLandingRate).toBe(100000);
  type(landing, '100001');
  expect(landing.getAttribute('aria-invalid')).toBe('true');
  expect(stored().safetyLimits?.maxLandingRate).toBe(100000);
});

it('Dec21:S3d-4 moves focus when either safety-limit reset disables itself', () => {
  mount();
  const landing = axis('Maximum landing rate')!;
  const reset = host.querySelector<HTMLButtonElement>('[aria-label="Reset maximum landing rate"]')!;
  const resetAll = [...host.querySelectorAll('button')].find(button => button.textContent === 'Reset all to defaults')!;
  type(landing, '12');
  act(() => { reset.focus(); reset.click(); });
  expect(reset.disabled).toBe(true);
  expect(document.activeElement).toBe(landing);
  type(landing, '12');
  act(() => { resetAll.focus(); resetAll.click(); });
  expect(resetAll.disabled).toBe(true);
  expect(document.activeElement?.textContent).toBe('Safety limits');
});

it('clears a refused edit on Enter and stores the displayed default as no override', () => {
  mount();
  pick(byLabel(QUANTITY_LABEL.velocity) as HTMLSelectElement, 'ft/s');
  const opening = axis('Preferred opening speed')!;
  const reset = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="Reset ${label}"]`)!;
  const resetAll = [...host.querySelectorAll('button')].find(button => button.textContent === 'Reset all to defaults')!;
  const original = opening.value;
  act(() => opening.focus());
  type(opening, '110');
  expect(reset('preferred opening speed').disabled).toBe(false);
  expect(resetAll.disabled).toBe(false);
  act(() => { opening.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(opening.value).toBe(original);
  expect(opening.hasAttribute('aria-invalid')).toBe(false);
  expect(reset('preferred opening speed').disabled).toBe(true);
  expect(resetAll.disabled).toBe(true);
  const landing = axis('Maximum landing rate')!;
  act(() => landing.focus());
  type(landing, '25');
  expect(stored().safetyLimits?.maxLandingRate).toBeCloseTo(7.62);
  type(landing, '20');
  expect(stored().safetyLimits).toBeUndefined();
  act(() => landing.blur());
  act(() => opening.focus());
  type(opening, '90');
  expect(opening.hasAttribute('aria-invalid')).toBe(false);
  expect(stored().safetyLimits?.maxDeploymentVelocity).toBeCloseTo(27.432);
});
