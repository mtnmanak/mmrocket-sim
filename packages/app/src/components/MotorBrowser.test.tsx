// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { MotorSpec } from '@online-openrocket/engine';
import { MotorBrowser } from './MotorBrowser.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import type { MountMotor } from '../model/design.js';
import { withAuto, withDelay, withPlugged } from '../services/mountDelayEdits.js';
import { labelMotor } from '../services/motorLabels.testSupport.js';
import { MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay, diameterClass, displayDesignation, displayMotorManufacturer, fitsMount, hasMassData, impulseLetter, isAvailable, sortMotors, type MotorDbEntry } from '../services/motorDb.js';
import { exportOrk, importOrk } from '../services/orkFile.js';
import { resetThrustcurveBackoffForTests } from '../services/thrustcurveTraffic.js';
import { addExMotors, exToDbEntry, exToMotorSpec, loadExMotors, parseEng } from '../services/exMotors.js';
import * as thrustcurve from '../services/thrustcurve.js';
import { catalogueFetch, daysAfter, manifestOf, publication } from '../services/catalogueFixture.testSupport.js';
import { OVERLAY_KEY } from '../services/catalogueOverlay.js';
import { runDate } from '../services/simReport.js';
import { mountBore } from '../tree/scaleRocket.js';
import { testMotor } from '../services/autoDelay.testSupport.js';

it('S3a-g13 keeps the propellant-chip comment free of the retired cap', () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'MotorBrowser.tsx'), 'utf8');
  expect(source).not.toMatch(/fourteen chips/);
  expect(source).toContain('Every offered propellant has a chip.');
});

/**
 * The motor database's sortable column headers.
 *
 * They carried `role="button"` alongside `aria-sort`. `aria-sort` is defined
 * only on a columnheader, so the role override made the attribute on that very
 * element inert — a screen reader said "Impulse (Ns), button" and never "sorted
 * descending", and got no feedback at all when the sort changed. Worse, with
 * all six headers no longer columnheaders the 400 data rows below lost their
 * column association, so arrowing through them stopped announcing which column
 * a cell was in.
 *
 * The fix keeps the tab stop and the Enter/Space handler and drops only the
 * role — the rule clickable.ts already states for the rest of the app.
 */
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('MotorBrowser — sortable headers stay column headers', () => {
  let host: HTMLDivElement;
  let root: Root;

  const headers = () => Array.from(host.querySelectorAll('thead th'));
  const impulse = () => headers()
    .find((th) => (th.textContent ?? '').includes('Impulse'))!;
  it('CAT-CHECKED distinguishes the data, published check, delta base and browser look dates', async () => {
    const dataDate = daysAfter(MOTOR_DB_DATE, 1), checkedDay = daysAfter(MOTOR_DB_DATE, 14);
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(daysAfter(MOTOR_DB_DATE, 15)));
    const pub = await publication(dataDate, MOTOR_DB.slice(0, 1));
    const snapshot = { id: pub.id, generated: dataDate, motorsSha256: pub.entry.motors.sha256,
      curves: pub.entry.curves, checkedAt: `${checkedDay}T00:00:00Z`, checkedRunId: '123' };
    const lookedDay = daysAfter(MOTOR_DB_DATE, 15);
    const overlay = { baseGenerated: MOTOR_DB_DATE, fetchedAt: `${lookedDay}T00:00:00Z`, liveCount: MOTOR_DB.length,
      added: [{ ...MOTOR_DB[0]!, motorId: 'new-date-test' }], changed: [], removed: [], rejected: [], snapshot };
    act(() => setCatalogueOverlay(overlay));
    const text = () => host.querySelector('.motor-db-meta')!.textContent;
    expect(text()).toContain(`Motor data last changed ${runDate(new Date(dataDate), true)}; checked ${runDate(new Date(checkedDay), true)}`);
    expect(text()).toContain('(1 day old)');
    expect(text()).toContain(`+1 new, 0 changed since the app's built-in data of ${runDate(new Date(MOTOR_DB_DATE), true)}`);
    expect(text()).toContain(`this browser last looked ${runDate(new Date(lookedDay), true)}`);
    expect(text()).not.toContain('catalogue checked');
    for (const at of [undefined, 'bad', `${MOTOR_DB_DATE}T00:00:00Z`, `${daysAfter(MOTOR_DB_DATE, 16)}T00:00:00Z`]) {
      act(() => setCatalogueOverlay({ ...overlay, snapshot: { ...snapshot, checkedAt: at } }));
      expect(text()).not.toContain('; checked');
      expect(text()).toContain(`Motor data last changed ${runDate(new Date(dataDate), true)}`);
      expect(text()).toContain('(14 days old)');
    }
    const older = daysAfter(MOTOR_DB_DATE, -8);
    act(() => setCatalogueOverlay({ ...overlay, snapshot: { ...snapshot, generated: older,
      checkedAt: `${daysAfter(MOTOR_DB_DATE, -4)}T00:00:00Z` } }));
    // A stored snapshot older than the built-in data is not the data in use: the heading shows the
    // built-in date and its age (15 days at this clock), never the older snapshot's date or check.
    expect(text()).not.toContain('; checked');
    expect(text()).toContain(`Motor data last changed ${runDate(new Date(MOTOR_DB_DATE), true)}`);
    expect(text()).toContain('(15 days old)');
    expect(text()).not.toContain('(23 days old)');
    act(() => setCatalogueOverlay(overlay));
    expect(text()).toContain('; checked');
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onTestFinished(() => { online.mockRestore(); setCatalogueOverlay(null); });
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(text()).not.toContain('; checked');
    expect(text()).toContain('(14 days old)');
    expect(text()).toContain(`this browser last looked ${runDate(new Date(lookedDay), true)}`);
    const check = host.querySelector<HTMLButtonElement>('[aria-label="Check the motor catalogue for newer motors"]')!;
    expect(check.disabled).toBe(true);
    expect(host.querySelector('.motor-check-status')?.textContent).toContain('Offline. Showing catalogue updates from the last check.');
    act(() => setCatalogueOverlay({ ...overlay, added: [] }));
    expect(text()).not.toContain('up to date');
    expect(host.querySelector('.motor-check-status')?.textContent).toContain('Offline. Showing the built-in catalogue.');
    act(() => setCatalogueOverlay(null));
    expect(host.querySelector('.motor-check-status')?.textContent).toContain('Offline. Showing the built-in catalogue.');
    expect(text()).toContain(`Motor data last changed ${runDate(new Date(MOTOR_DB_DATE), true)}`);
    expect(text()).toContain('(15 days old)');
    expect(text()).not.toContain('; checked');
    expect(text()).not.toContain('this browser last looked');
    vi.restoreAllMocks();
  });
  it('names an unreadable catalogue-check date instead of showing an empty header date', () => {
    act(() => setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '', liveCount: 0,
      added: [], changed: [], removed: [], rejected: [] }));
    expect(host.querySelector('.motor-db-meta')!.textContent).toContain('unknown date');
    act(() => setCatalogueOverlay(null));
  });

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(
      <PrefsProvider>
        <MotorBrowser mountDiameterMm={24} maxMotorLengthM={null}
          onSelect={() => {}} onClose={() => {}} />
      </PrefsProvider>,
    ));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
  });

  it.each(['Enter', ' '])('S3a-2: leaves %s on a nested unit picker alone', (key) => {
    for (const select of host.querySelectorAll('thead select')) {
      const before = headers().map((th) => th.getAttribute('aria-sort'));
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      act(() => { select.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(false);
      expect(headers().map((th) => th.getAttribute('aria-sort'))).toEqual(before);
    }
  });

  it('sets no role, so the implicit columnheader survives', () => {
    expect(headers().length).toBe(6);
    for (const th of headers()) expect(th.getAttribute('role')).toBe(null);
  });

  it('keeps the tab stop that made sorting reachable in the first place', () => {
    for (const th of headers()) expect(th.getAttribute('tabindex')).toBe('0');
  });

  it('still sorts on Enter, and aria-sort now means something', () => {
    // Default sort is by impulse; activating its header flips the direction.
    const before = impulse().getAttribute('aria-sort');
    expect(before).not.toBeNull();
    act(() => {
      impulse().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(impulse().getAttribute('aria-sort')).not.toBe(before);
  });

  it('marks exactly one column as sorted', () => {
    expect(headers().filter((th) => th.hasAttribute('aria-sort')).length).toBe(1);
  });
});

// ---------------------------------------------------------------- harness
//
// Audit 2026-09-22 (row 478): the four tests above were the whole of this
// file's coverage — nothing drove a pick, a load, an import or the catalogue
// check. The blocks below do, through the real component and the real shipped
// catalogue, the way a user does: search, click a row, press Load.

beforeEach(() => { resetThrustcurveBackoffForTests(); setCatalogueOverlay(null); });
afterEach(() => { resetThrustcurveBackoffForTests(); setCatalogueOverlay(null); });

/** A newer catalogue row, deliberately outside the shipped bundle's coverage. */
function addNetworkMotor(): void {
  const base = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Estes' && m.designation === 'G80')!;
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length + 1,
    added: [{ ...base, motorId: 'overlay-network-g81', designation: 'G81NET', commonName: 'G81NET' }],
    changed: [], removed: [], rejected: [] });
}

const FILTERS_KEY = 'online-openrocket.motor-filters.v1';

it('S1c-5 names refused legacy EX masses in the browser and offers re-import', () => {
  const motor = parseEng('LEGACY 24 100 P 0.05 0.1 Home\n0 0\n0.5 40\n1 0')[0]!;
  localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([{ ...motor, totalWeightG: 0, propWeightG: 0 }]));
  const h = openBrowser({ mountDiameterMm: 24 });
  onTestFinished(() => { closeBrowser(h); localStorage.clear(); });
  expect(h.host.querySelector('.motor-import-notes > [role="status"]')?.textContent).toMatch(/LEGACY.*loaded mass.*Re-import/);
  expect(bodyRows(h).some(row => row.textContent?.includes('LEGACY'))).toBe(false);
});

interface Harness {
  host: HTMLDivElement;
  root: Root;
  selected: { label: string; ejectionDelay: number }[];
  specs: MotorSpec[];
  motors: MountMotor[];
}

function openBrowser(props: { mountDiameterMm: number; maxMotorLengthM?: number | null; filters?: Record<string, unknown>;
  boreAssumed?: boolean;
  fileMotorIds?: string[];
  loadedMotors?: Parameters<typeof MotorBrowser>[0]['loadedMotors'];
  beginSelection?: () => () => boolean;
  onClose?: () => void; recoveryAdviceFor?: (delay: number, auto: boolean) => string | null }): Harness {
  if (props.filters) localStorage.setItem(FILTERS_KEY, JSON.stringify(props.filters));
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const selected: Harness['selected'] = [];
  const specs: MotorSpec[] = [];
  const motors: MountMotor[] = [];
  act(() => root.render(
    <PrefsProvider>
      <MotorBrowser mountDiameterMm={props.mountDiameterMm} maxMotorLengthM={props.maxMotorLengthM ?? null}
        boreAssumed={props.boreAssumed}
        beginSelection={props.beginSelection}
        fileMotorIds={props.fileMotorIds}
        loadedMotors={props.loadedMotors}
        recoveryAdviceFor={props.recoveryAdviceFor}
        onSelect={(label, spec, meta) => {
          selected.push({ label, ejectionDelay: spec.ejectionDelay });
          specs.push(spec);
          motors.push({ label, spec, meta, ignition: { event: 'automatic', delay: 0 } });
        }}
        onClose={props.onClose ?? (() => {})} />
    </PrefsProvider>,
  ));
  return { host, root, selected, specs, motors };
}

function closeBrowser(h: Harness): void {
  act(() => h.root.unmount());
  h.host.remove();
  localStorage.clear();
}

/** Native setter + input event — how React sees a real keystroke. */
function typeInto(el: HTMLInputElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const search = (h: Harness, text: string) =>
  typeInto(h.host.querySelector<HTMLInputElement>('input[type="search"]')!, text);
const bodyRows = (h: Harness) => Array.from(h.host.querySelectorAll<HTMLTableRowElement>('tbody tr'));
const rowFor = (h: Harness, mfr: string, designation: string) => bodyRows(h).find((tr) => {
  const motor = tr.cells[0]?.cloneNode(true) as HTMLTableCellElement | undefined;
  motor?.querySelectorAll('.motor-oop, .motor-mass-note').forEach(note => note.remove());
  return tr.cells[1]?.textContent === mfr && motor?.textContent?.trim() === designation;
});
const delaySelect = (h: Harness) => h.host.querySelector<HTMLSelectElement>('.motor-load-row select');
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });

it.each([false, true])('S8-b2 filters the wider motor only for a measured browser bore (assumed=%s)', boreAssumed => {
  // A 40 mm tube with an assumed 2 mm wall reports 36 mm. A thinner actual wall can fit a 38 mm motor.
  const h = openBrowser({ mountDiameterMm: 36, boreAssumed });
  try {
    const motor = MOTOR_DB.find(m => diameterClass(m.diameter) === 38 && m.diameter <= 39 && isAvailable(m))!;
    const designation = displayDesignation(motor.designation, motor.manufacturerAbbrev);
    search(h, designation);
    expect(bodyRows(h).some(row => row.cells[0]?.textContent?.includes(designation))).toBe(boreAssumed);
    expect(h.host.textContent?.includes('estimated bore')).toBe(boreAssumed);
  } finally { closeBrowser(h); }
});
/** Lets pending promises (a lazy JSON chunk, a file read) settle inside act. */
/** Captured before any test fakes the clock: the catalogue check hashes its files with Web Crypto, which answers in real time. */
const realSetTimeout = globalThis.setTimeout;
const settleReal = async (ms = 0) => { await settle(ms); await act(async () => { await new Promise((r) => realSetTimeout(r, 2)); }); };
const settle = async (ms = 0) => { await act(async () => {
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(Math.max(250, ms));
  else await new Promise((r) => setTimeout(r, ms));
}); };
const loadButton = (h: Harness) => Array.from(h.host.querySelectorAll('button'))
  .find((b) => /Load motor|Loading/.test(b.textContent ?? ''));

/** A bundled/EX load must never fall through to the live curve service. */
const forbidNetwork = () => {
  const fetch = vi.fn(() => Promise.reject(new Error('network in unit test')));
  vi.stubGlobal('fetch', fetch);
  onTestFinished(() => { vi.unstubAllGlobals(); });
  return fetch;
};

it('J4 S3a-g2 refuses Load while the custom delay draft is invalid', async () => {
  const h = openBrowser({ mountDiameterMm: 24 });
  onTestFinished(() => closeBrowser(h));
  search(h, 'C6'); click(rowFor(h, 'Estes', 'C6')!);
  act(() => { delaySelect(h)!.value = 'custom'; delaySelect(h)!.dispatchEvent(new Event('change', { bubbles: true })); });
  const field = h.host.querySelector<HTMLInputElement>('input[aria-label="Custom delay (s)"]')!;
  act(() => field.focus());
  typeInto(field, '7'); typeInto(field, '75');
  expect(field.getAttribute('aria-invalid')).toBe('true');
  click(loadButton(h)!); await settle(100);
  expect(h.selected).toEqual([]);
  expect(document.activeElement).toBe(field);
});

it('J4 r2 S3a-g2 preserves an invalid delay through pointer focus before Load', async () => {
  const h = openBrowser({ mountDiameterMm: 24 });
  onTestFinished(() => closeBrowser(h));
  search(h, 'C6'); click(rowFor(h, 'Estes', 'C6')!);
  act(() => { delaySelect(h)!.value = 'custom'; delaySelect(h)!.dispatchEvent(new Event('change', { bubbles: true })); });
  const field = h.host.querySelector<HTMLInputElement>('input[aria-label="Custom delay (s)"]')!;
  act(() => field.focus());
  typeInto(field, '7'); typeInto(field, '7x');
  const button = loadButton(h)!;
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  act(() => { button.dispatchEvent(down); });
  // Browser default focus happens between mousedown and click.
  if (!down.defaultPrevented) act(() => { button.focus(); });
  click(button); await settle(100);
  expect(h.selected).toEqual([]);
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(field);
});

it.each([['Backspace', ''], ['-', '-'], ['.', '.'], ['.', '-.']])(
  'Dec21:S13a-15-1 refuses a custom delay draft %j (%j) and returns focus', async (key, draft) => {
    const motor = { ...labelMotor('E20', 'Acme', 'draft-delay'), diameter: 24, delays: '4,6' };
    setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '', liveCount: 1, added: [motor], changed: [], removed: [], rejected: [] });
    const fetchSpec = vi.spyOn(thrustcurve, 'fetchMotorSpec').mockResolvedValue(testMotor().spec);
    onTestFinished(() => fetchSpec.mockRestore());
    const h = openBrowser({ mountDiameterMm: 24 });
    onTestFinished(() => closeBrowser(h));
    search(h, 'E20'); click(rowFor(h, 'Acme', 'E20')!);
    act(() => { delaySelect(h)!.value = 'custom'; delaySelect(h)!.dispatchEvent(new Event('change', { bubbles: true })); });
    const field = h.host.querySelector<HTMLInputElement>('[aria-label="Custom delay (s)"]')!;
    act(() => field.focus());
    act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
    typeInto(field, draft);
    const button = loadButton(h)!;
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    act(() => { button.dispatchEvent(down); });
    expect(down.defaultPrevented).toBe(true);
    // Tab to the button, then activate it as the browser would on Enter.
    act(() => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      button.focus();
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    click(button);
    expect(fetchSpec).not.toHaveBeenCalled();
    expect(field.value).toBe(draft);
    expect(document.activeElement).toBe(field);
  });

it.each(['Tab', 'Enter', 'pointer'])('Dec21:S3a-12 keeps an over-limit adjustable delay after %s', async key => {
  const motor = { ...labelMotor('H128W', 'AeroTech', 'delay-limit'), diameter: 29,
    delays: '4,6,8,10,14', type: 'reload' as const };
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '', liveCount: 1, added: [motor], changed: [], removed: [], rejected: [] });
  const fetchSpec = vi.spyOn(thrustcurve, 'fetchMotorSpec').mockImplementation(async (m, ejectionDelay) =>
    ({ ...testMotor().spec, designation: m.designation, ejectionDelay }));
  onTestFinished(() => fetchSpec.mockRestore());
  const h = openBrowser({ mountDiameterMm: 29 });
  onTestFinished(() => closeBrowser(h));
  search(h, 'H128W'); click(rowFor(h, 'AeroTech', 'H128W')!);
  act(() => { delaySelect(h)!.value = 'custom'; delaySelect(h)!.dispatchEvent(new Event('change', { bubbles: true })); });
  const field = h.host.querySelector<HTMLInputElement>('input[aria-label="Custom delay (s)"]')!;
  act(() => field.focus());
  for (const [key, value] of [['1', '1'], ['5', '15']] as const) {
    act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
    typeInto(field, value);
  }
  if (key !== 'pointer') act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
  act(() => loadButton(h)!.focus());
  click(loadButton(h)!);
  expect(field.value).toBe('15');
  expect(h.host.textContent).toContain('14 s or less');
  expect(fetchSpec).not.toHaveBeenCalled();
  if (key === 'pointer') {
    act(() => loadButton(h)!.focus());
    const stepper = field.parentElement!.parentElement!;
    click(stepper.querySelector<HTMLButtonElement>('[aria-label="Increment"]')!);
    expect(field.value).toBe('7');
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
    click(stepper.querySelector<HTMLButtonElement>('[aria-label="Decrement"]')!);
    expect(field.value).toBe('6');
  }
  typeInto(field, '');
  act(() => { loadButton(h)!.focus(); });
  click(loadButton(h)!);
  expect(fetchSpec).not.toHaveBeenCalled();
  typeInto(field, '8');
  click(loadButton(h)!);
  await settle(20);
  expect(h.specs[0]?.ejectionDelay).toBe(8);
});

it('Dec21:S3a-12 shows the stored delay again when an update raises the limit over a refused entry', () => {
  const install = (delays: string) => setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '', liveCount: 1, changed: [], removed: [], rejected: [],
    added: [{ ...labelMotor('Q77', 'Cesaroni', 'delay-limit'), diameter: 29, delays, delayAdjustable: true, type: 'reload' as const }] });
  install('4,6,8,10,14');
  const h = openBrowser({ mountDiameterMm: 29 });
  onTestFinished(() => closeBrowser(h));
  search(h, 'Q77'); click(rowFor(h, 'Cesaroni', 'Q77')!);
  act(() => { delaySelect(h)!.value = 'custom'; delaySelect(h)!.dispatchEvent(new Event('change', { bubbles: true })); });
  const field = () => h.host.querySelector<HTMLInputElement>('input[aria-label="Custom delay (s)"]')!;
  act(() => field().focus());
  for (const value of ['1', '15']) typeInto(field(), value);
  act(() => loadButton(h)!.focus());
  expect(field().value).toBe('15');
  act(() => install('4,6,8,10,16'));
  expect(h.host.textContent).toContain('16 s or less');
  expect(field().value).toBe('6'); // The delay the editor held before typing 15.
});

it('J4 S3a-g4 exposes every propellant filter, including lower-ranked makers', () => {
  const h = openBrowser({ mountDiameterMm: 75, filters: { showAll: true, fitsOnly: false } });
  onTestFinished(() => closeBrowser(h));
  const expected = new Set(MOTOR_DB.filter(m => m.propInfo && m.diameter <= 76 && m.availability !== 'OOP').map(m => m.propInfo));
  const text = h.host.textContent!;
  for (const propellant of expected) expect(text).toContain(propellant);
});

it('J1 saves an unlaunched plugged-only Auto motor as plugged, never a burnout charge', async () => {
  const ex = parseEng('J1PLUGGED 24 100 P 0.05 0.1 Home\n0 0\n0.5 40\n1 0')[0]!;
  localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([ex]));
  const h = openBrowser({ mountDiameterMm: 24 });
  onTestFinished(() => closeBrowser(h));
  search(h, 'J1PLUGGED');
  click(bodyRows(h).find(row => row.textContent?.includes('J1PLUGGED'))!);
  act(() => {
    delaySelect(h)!.value = 'auto';
    delaySelect(h)!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  click(loadButton(h)!);
  await settle();
  expect(h.selected[0]?.ejectionDelay).toBe(Infinity);
  const xml = exportOrk({ name: 'Plugged', tree: { components: [{ type: 'stage', children: [
    { type: 'innertube', id: 'mount', motorMount: true, length: 0.1, outerRadius: 0.013, thickness: 0.001 },
  ] }] }, motors: { mount: { designation: 'J1PLUGGED', manufacturer: 'EX', diameter: 0.024,
    length: 0.1, delay: h.specs[0]!.ejectionDelay, autoDelay: true } } });
  expect(Object.values(importOrk(xml).motors)[0]?.delay).toBe(Infinity);
});

it('S1c-b6 offers a 29 mm motor at the wall-derived 28 mm bore boundary', () => {
  const motor = MOTOR_DB.find(m => diameterClass(m.diameter) === 29)!;
  const boreMm = mountBore({ type: 'innertube', outerRadius: 0.015, thickness: 0.001 }) * 1000;
  const h = openBrowser({ mountDiameterMm: boreMm, filters: { includeOOP: true } });
  onTestFinished(() => closeBrowser(h));
  const designation = displayDesignation(motor.designation, motor.manufacturerAbbrev);
  search(h, designation);
  expect(rowFor(h, displayMotorManufacturer(motor), designation)).toBeDefined();
});

it('J23 offers the opened file motor again even though it is wider than this mount', async () => {
  const fetch = forbidNetwork();
  let motor: MotorDbEntry | undefined;
  for (const candidate of MOTOR_DB.filter(m => m.diameter > 38)) {
    if (await thrustcurve.bundleHasCurve(candidate.motorId)) { motor = candidate; break; }
  }
  expect(motor, 'a bundled curve for a >38 mm motor').toBeDefined();
  if (!motor) throw new Error('No bundled curve for a >38 mm motor');
  const h = openBrowser({ mountDiameterMm: 18, fileMotorIds: [motor.motorId] });
  onTestFinished(() => closeBrowser(h));
  const row = bodyRows(h).find(r => r.textContent?.includes('file motor'));
  expect(row).toBeDefined();
  expect(row!.textContent).toContain(displayDesignation(motor.designation, motor.manufacturerAbbrev));
  click(row!);
  await settle();
  expect(loadButton(h)).toBeDefined();
  click(loadButton(h)!);
  await settle();
  expect(fetch).not.toHaveBeenCalled();
  expect(h.specs[0]?.diameter).toBeCloseTo(motor.diameter / 1000, 9);
});

it('J23 keeps the file motor visible past the browser row cap', () => {
  const motor = sortMotors(MOTOR_DB, 'designation', 1).at(-1)!;
  const h = openBrowser({ mountDiameterMm: 1000, fileMotorIds: [motor.motorId], filters: { sortKey: 'designation', sortDir: 1, includeOOP: true } });
  onTestFinished(() => closeBrowser(h));
  expect(bodyRows(h).find(r => r.textContent?.includes('file motor'))).toBeDefined();
});

it('r5 file motors obey search and the explicit length filter', async () => {
  const motor = MOTOR_DB.find(m => m.diameter > 38 && m.length > 0)!;
  const h = openBrowser({ mountDiameterMm: 18, fileMotorIds: [motor.motorId],
    maxMotorLengthM: motor.length / 2000 });
  onTestFinished(() => closeBrowser(h));
  expect(bodyRows(h).some(r => r.textContent?.includes('file motor'))).toBe(true);
  search(h, 'zzzz-no-such-motor');
  await settle(300);
  expect(bodyRows(h).some(r => r.textContent?.includes('file motor'))).toBe(false);
  search(h, '');
  await settle(300);
  const fits = [...h.host.querySelectorAll('label')].find(l => /only motors that fit/i.test(l.textContent ?? ''))!;
  click(fits.querySelector('input')!);
  expect(bodyRows(h).some(r => r.textContent?.includes('file motor'))).toBe(false);
});

it('W2-WARN previews catalogue and custom zero-delay recovery as Caution while allowing selection', () => {
  const h = openBrowser({ mountDiameterMm: 24, recoveryAdviceFor: (delay, auto) => delay === 0 && !auto ? 'Zero delay triggers recovery at burnout.' : null });
  onTestFinished(() => closeBrowser(h));
  search(h, 'C6');
  click(rowFor(h, 'Estes', 'C6')!);
  const setDelay = (value: string) => act(() => {
    delaySelect(h)!.value = value;
    delaySelect(h)!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const region = h.host.querySelector('.zero-delay-recovery[role="status"]');
  expect(region).not.toBeNull();
  expect(region!.textContent).toBe('');
  setDelay('0');
  expect(h.host.querySelector('.zero-delay-recovery[role="status"]')).toBe(region);
  expect(region!.textContent).toContain('burnout');
  expect(h.host.querySelector('.message-caution')?.textContent).toContain('burnout');
  expect(loadButton(h)?.hasAttribute('disabled')).toBe(false);
  setDelay('auto');
  expect(h.host.querySelector('.zero-delay-recovery[role="status"]')).toBe(region);
  expect(region!.textContent).toBe('');
  expect(h.host.textContent).not.toContain('Zero delay');
  setDelay('custom');
  const field = h.host.querySelector<HTMLInputElement>('input[aria-label="Custom delay (s)"]')!;
  typeInto(field, '0');
  expect(h.host.querySelector('.message-caution')?.textContent).toContain('burnout');
});

describe('storage hardening: motor filters', () => {
  it('round-trips every valid stored filter', () => {
    const filters = { manufacturers: ['Estes'], exSources: ['eng'], classes: [24], impulse: ['D'], propellants: ['Black Powder'],
      includeOOP: true, fitsOnly: true, showAll: false, burnMin: 0.1, burnMax: 3,
      impulseMin: 1, impulseMax: 50, sortKey: 'length', sortDir: 1 };
    const h = openBrowser({ mountDiameterMm: 24, filters });
    onTestFinished(() => closeBrowser(h));
    click([...h.host.querySelectorAll('button')].find((button) => button.textContent?.includes('All filters'))!);
    expect(JSON.parse(localStorage.getItem(FILTERS_KEY)!)).toEqual({ ...filters, showAll: true });
  });

  it.each(['designation', 'manufacturerAbbrev', 'diameter', 'length', 'burnTimeS',
    'totImpulseNs', 'avgThrustN', 'totalWeightG'])('retains stored sort key %s', (sortKey) => {
    const h = openBrowser({ mountDiameterMm: 24, filters: { sortKey, sortDir: 1 } });
    onTestFinished(() => closeBrowser(h));
    const filters = [...h.host.querySelectorAll('button')].find((button) => button.textContent?.includes('All filters'))!;
    click(filters);
    expect(JSON.parse(localStorage.getItem(FILTERS_KEY)!)).toMatchObject({ sortKey, sortDir: 1 });
  });

  it.each(['toString', '__proto__'])('rejects inherited sort key %s', (sortKey) => {
    const h = openBrowser({ mountDiameterMm: 24, filters: { sortKey } });
    onTestFinished(() => closeBrowser(h));
    const header = [...h.host.querySelectorAll('thead th')].find((th) => th.textContent?.includes('Impulse'))!;
    expect(header.getAttribute('aria-sort')).toBe('descending');
  });

  it('opens with defaults for malformed fields and keeps valid fields', () => {
    const h = openBrowser({ mountDiameterMm: 24, filters: {
      manufacturers: null, classes: [24, null], impulse: {}, propellants: ['x', 3],
      includeOOP: 'false', fitsOnly: [], showAll: true, burnMin: '1', burnMax: {},
      impulseMin: 0, impulseMax: null, sortKey: 'bogus', sortDir: 0,
    } });
    onTestFinished(() => closeBrowser(h));
    expect(bodyRows(h).length).toBeGreaterThan(0);
    const header = [...h.host.querySelectorAll('thead th')].find((th) => th.textContent?.includes('Impulse'))!;
    expect(header.getAttribute('aria-sort')).toBe('descending');
    click(header);
    expect(JSON.parse(localStorage.getItem(FILTERS_KEY)!)).toEqual({
      manufacturers: [], exSources: [], classes: [], impulse: [], propellants: [], includeOOP: false,
      fitsOnly: false, showAll: true, burnMin: null, burnMax: null, impulseMin: 0, impulseMax: null,
      sortKey: 'totImpulseNs', sortDir: 1,
    });
  });
});

/** Drops files onto the "Import .eng/.rse" input, the way the picker hands them over. */
async function importFiles(h: Harness, files: { name: string; text: string }[]): Promise<void> {
  const input = h.host.querySelector<HTMLInputElement>('input[type="file"][accept=".eng,.rse,.txt"]')!;
  const list = files.map((f) => new File([f.text], f.name));
  Object.defineProperty(input, 'files', { value: list, configurable: true });
  act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  for (let i = 0; i < 20; i++) await settle(5);
}

it('Dec21:S3a-2 refuses to load a changed EX curve from a stale browser row', async () => {
  localStorage.clear();
  const motor = parseEng('E71 24 70 5 0.01 0.025 Home\n0 0\n0.1 71\n1 0\n')[0]!;
  addExMotors([motor]);
  const h = openBrowser({ mountDiameterMm: 29 });
  onTestFinished(() => closeBrowser(h));
  click(rowFor(h, 'Home (EX)', 'E71')!);
  addExMotors([{ ...motor, diameter: 38 }]);
  await act(async () => { loadButton(h)!.click(); });
  expect(h.selected).toHaveLength(0);
  expect(h.host.textContent).toContain('changed and is too wide for this mount');
});

it.each(['newer selection', 'close', 'unmount'])('H1 cancels a pending EX folder import on %s', async action => {
  localStorage.clear();
  const h = openBrowser({ mountDiameterMm: 29 });
  let unmounted = false;
  onTestFinished(() => { if (!unmounted) closeBrowser(h); localStorage.clear(); });
  const contents = 'H99 29 200 6 0.15 0.3 Home\n0 0\n0.5 120\n1.5 0\n';
  let finish!: (bytes: ArrayBuffer) => void;
  const file = new File([contents], 'old.eng');
  Object.defineProperty(file, 'arrayBuffer', { value: () => new Promise<ArrayBuffer>(resolve => { finish = resolve; }) });
  const folder = h.host.querySelectorAll<HTMLInputElement>('input[type="file"]')[1]!;
  Object.defineProperty(folder, 'files', { value: [file], configurable: true });
  act(() => { folder.dispatchEvent(new Event('change', { bubbles: true })); });
  if (action === 'newer selection') {
    await importFiles(h, [{ name: 'new.eng', text: contents.replace('0.5 120', '0.5 180') }]);
    expect(loadExMotors()[0]?.samples.map(sample => sample.thrust)).toContain(180);
  } else if (action === 'close') {
    // The callback need not unmount synchronously: Close itself invalidates the read.
    click(h.host.querySelector('[aria-label="Close motor browser"]')!);
  } else {
    act(() => h.root.unmount()); h.host.remove(); unmounted = true;
  }
  await act(async () => { finish(new TextEncoder().encode(contents).buffer); await new Promise(resolve => setTimeout(resolve, 20)); });
  if (action === 'newer selection') expect(loadExMotors()[0]?.samples.map(sample => sample.thrust)).toContain(180);
  else expect(loadExMotors()).toEqual([]);
});

// S3a-2 (audit 2026-10-17): import completion cannot overwrite current or reopened filters.
it.each([false, true])('preserves current filters after a deferred EX import (reopen: %s)', async reopen => {
  localStorage.clear();
  let h = openBrowser({ mountDiameterMm: 29, filters: { showAll: true } });
  onTestFinished(() => closeBrowser(h));
  const contents = 'H99 29 200 6 0.15 0.3 Home\n0 0\n0.5 120\n1.5 0\n';
  let finish!: (bytes: ArrayBuffer) => void;
  const reading = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
  const file = new File([contents], 'deferred.eng');
  // The importer reads bytes so it can detect XML encodings; defer that boundary.
  Object.defineProperty(file, 'arrayBuffer', { value: () => reading });
  const input = h.host.querySelector<HTMLInputElement>('input[type="file"][accept=".eng,.rse,.txt"]')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  if (reopen) {
    // Close without clearing storage, then change filters in the new dialog.
    act(() => h.root.unmount()); h.host.remove();
    h = openBrowser({ mountDiameterMm: 29 });
  }
  click([...h.host.querySelectorAll('thead th')].find(th => th.textContent?.includes('Motor'))!);
  click([...h.host.querySelectorAll('label')].find(label => label.textContent?.includes('include out-of-production'))!
    .querySelector('input')!);
  const current = JSON.parse(localStorage.getItem(FILTERS_KEY)!);
  expect(current).toMatchObject({ sortKey: 'designation', includeOOP: true });
  expect(localStorage.getItem('online-openrocket.ex-motors.v1')).toBeNull();
  await act(async () => { finish(new TextEncoder().encode(contents).buffer); await reading; });
  await settle();
  expect(JSON.parse(localStorage.getItem(FILTERS_KEY)!)).toMatchObject(current);
  expect(h.host.querySelector('thead th[aria-sort="ascending"]')?.textContent).toContain('Motor');
  if (!reopen) {
    expect(h.host.querySelector('.motor-import-notes > [role="status"]')?.textContent).toContain('Imported 1 EX motor (H99)');
    expect(rowFor(h, 'Home (EX)', 'H99')).toBeDefined();
  } else expect(loadExMotors()).toEqual([]);
});

// S3a-g2 (audit 2026-10-17): changing the choice cancels the superseded download.
it.each(['motor', 'delay', 'custom delay'])('aborts and unlocks a load when the %s changes', async change => {
  localStorage.clear();
  addNetworkMotor(); // An overlay-only motor legitimately downloads under the no-curve policy.
  let signal: AbortSignal | undefined;
  vi.stubGlobal('fetch', (_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    signal = init?.signal ?? undefined;
    signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }));
  const h = openBrowser({ mountDiameterMm: 29, filters: { includeOOP: true } });
  onTestFinished(() => { closeBrowser(h); vi.unstubAllGlobals(); });
  search(h, 'G81NET'); click(rowFor(h, 'Estes', 'G81NET')!);
  const chooseDelay = (value: string) => act(() => {
    delaySelect(h)!.value = value;
    delaySelect(h)!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  if (change === 'custom delay') chooseDelay('custom');
  loadButton(h)!.focus();
  click(loadButton(h)!);
  for (let i = 0; i < 300 && !signal; i++) await settle(10);
  expect(signal).toBeDefined();
  expect(loadButton(h)!.disabled).toBe(true);
  expect(document.activeElement).toBe(delaySelect(h));
  if (change === 'motor') {
    const replacement = MOTOR_DB.find(m => fitsMount(29, m) && isAvailable(m) && hasMassData(m))!;
    const designation = displayDesignation(replacement.designation, replacement.manufacturerAbbrev);
    search(h, designation);
    click(rowFor(h, displayMotorManufacturer(replacement), designation)!);
  }
  if (change === 'delay') chooseDelay('custom');
  if (change === 'custom delay') typeInto(h.host.querySelector<HTMLInputElement>('[aria-label="Custom delay (s)"]')!, '7');
  await settle();
  expect(signal!.aborted).toBe(true);
  expect(loadButton(h)!.disabled).toBe(false);
  expect(loadButton(h)!.textContent).toContain('Load motor');
  expect(h.selected).toEqual([]);
});

it('ignores a catalogue download failure after App retires the selection', async () => {
  const motor = MOTOR_DB.find(m => diameterClass(m.diameter) === 18 && m.diameter <= 19 && isAvailable(m) && hasMassData(m))!;
  const name = displayDesignation(motor.designation, motor.manufacturerAbbrev);
  let fail!: () => void;
  const spy = vi.spyOn(thrustcurve, 'fetchMotorSpec').mockImplementation(() => new Promise((_resolve, reject) => {
    fail = () => reject(new Error('Retired curve failed'));
  }));
  let mayLand = true;
  const h = openBrowser({ mountDiameterMm: 24, beginSelection: () => () => mayLand });
  onTestFinished(() => { closeBrowser(h); spy.mockRestore(); });
  search(h, name); click(rowFor(h, displayMotorManufacturer(motor), name)!);
  click(loadButton(h)!);
  mayLand = false;
  await act(async () => { fail(); });
  expect(h.host.textContent).not.toContain('Retired curve failed');
  expect(loadButton(h)!.disabled).toBe(false);
});

// S3a-g2 (audit 2026-10-17): even abort-ignoring loads must release busy state safely.
it.each([
  ['motor', false], ['delay', false], ['custom delay', false],
  ['motor', true], ['delay', true], ['custom delay', true],
] as const)('unlocks an abort-ignoring load on %s change and ignores its later settlement (reject: %s)', async (change, rejects) => {
  localStorage.clear();
  // Bundled curve imports can keep waiting after abort. Control that boundary
  // independently of fetch, and leave the newer load pending when the old settles.
  const pending: { signal?: AbortSignal; finish: () => void; fail: () => void }[] = [];
  const spy = vi.spyOn(thrustcurve, 'fetchMotorSpec').mockImplementation((motor, chosen, signal) => new Promise<MotorSpec>((resolve, reject) => {
    pending.push({ signal, finish: () => resolve({
      designation: motor.designation, diameter: motor.diameter / 1000, length: motor.length / 1000,
      times: [0, 1], thrusts: [1, 0], masses: [0.1, 0.05], cgX: 0, ejectionDelay: chosen,
    }), fail: () => reject(new Error('Old bundled curve failed')) });
  }));
  const h = openBrowser({ mountDiameterMm: 24 });
  onTestFinished(() => { closeBrowser(h); spy.mockRestore(); });
  search(h, 'C6'); click(rowFor(h, 'Estes', 'C6')!);
  const chooseDelay = (value: string) => act(() => {
    delaySelect(h)!.value = value;
    delaySelect(h)!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  if (change === 'custom delay') chooseDelay('custom');
  click(loadButton(h)!);
  expect(pending).toHaveLength(1);
  expect(loadButton(h)!.disabled).toBe(true);
  if (change === 'motor') click(bodyRows(h).find(row => row !== rowFor(h, 'Estes', 'C6'))!);
  if (change === 'delay') chooseDelay('custom');
  if (change === 'custom delay') typeInto(h.host.querySelector<HTMLInputElement>('[aria-label="Custom delay (s)"]')!, '7');
  expect(pending[0]!.signal?.aborted).toBe(true);
  expect(loadButton(h)!.disabled).toBe(false);
  expect(loadButton(h)!.textContent).toContain('Load motor');
  click(loadButton(h)!);
  expect(pending).toHaveLength(2);
  await act(async () => { if (rejects) pending[0]!.fail(); else pending[0]!.finish(); });
  expect(h.selected).toEqual([]);
  expect(h.host.textContent).not.toContain('Old bundled curve failed');
  expect(loadButton(h)!.disabled).toBe(true);
  expect(loadButton(h)!.textContent).toContain('Loading');
  await act(async () => { pending[1]!.finish(); });
  expect(h.selected).toHaveLength(1);
  expect(loadButton(h)!.disabled).toBe(false);
});

/**
 * `vi.spyOn(localStorage, 'setItem')`, and `unspy` to take it off. Since
 * vitest 3.2 a spy on an INHERITED method is restored by deleting the
 * instance's property, and happy-dom's Storage proxy refuses that delete (its
 * deleteProperty trap removes stored items only), so `vi.restoreAllMocks()`
 * left the throwing setItem on localStorage for the rest of this file (AUDIT
 * row 528, vitest 2 -> 5). `unspy` puts happy-dom's own bound copy back
 * through the proxy's defineProperty trap, the way the spy went on; it also
 * runs when the test ends, so a failing test cannot leave it behind.
 */
function spyOnSetItem() {
  const own = localStorage.setItem;
  const unspy = () => {
    Object.defineProperty(localStorage, 'setItem', {
      ...Object.getOwnPropertyDescriptor(Object.getPrototypeOf(localStorage), 'setItem'), value: own,
    });
  };
  onTestFinished(unspy);
  return { spy: vi.spyOn(window.localStorage, 'setItem'), unspy };
}

const ENG_K550 = `; AeroTech K550W
K550W 54 410 0-6-10 0.919744 1.48736 AT
   0.065 604.264
   1.86 682.197
   3.38 449.371
   3.4 0.0
`;

describe('EXF imported file-type chips', () => {
  const eng = 'EXFeng 29 100 6 0.05 0.1 Home\n0 0\n0.5 40\n1 0\n';
  const rse = `<engine-database><engine-list>
    <engine mfg="Home" code="EXFrse" dia="29" len="100" initWt="100" propWt="50" delays="6">
      <data><eng-data t="0" f="0"/><eng-data t="0.5" f="50"/><eng-data t="1" f="0"/></data>
    </engine></engine-list></engine-database>`;
  const group = (h: Harness) => h.host.querySelector('[aria-label="Imported file types"]');
  const chip = (h: Harness, label: string) => [...group(h)!.querySelectorAll('button')]
    .find(b => b.textContent?.includes(label))!;
  const exChip = (h: Harness) => [...h.host.querySelectorAll('[aria-label="Manufacturers"] button')]
    .find(b => /\bEX\b/.test(b.textContent ?? ''))!;
  const stored = () => JSON.parse(localStorage.getItem(FILTERS_KEY)!);
  afterEach(() => localStorage.clear());

  it('CR-2 and CR-5 label parsed formats and preserve visible punctuation in the maker detail', async () => {
    const h = openBrowser({ mountDiameterMm: 29 });
    onTestFinished(() => closeBrowser(h));
    const maker = 'Bob’s “Hot” Mot\u202Eors';
    await importFiles(h, [{ name: 'one.txt', text: eng }, { name: 'two.eng', text: rse.replace('mfg="Home"', `mfg="${maker}"`) }]);
    click(exChip(h));
    expect.soft(chip(h, '.eng').title).toBe('Motors imported in RASP format');
    expect.soft(chip(h, '.rse').title).toBe('Motors imported in RockSim format');
    click(rowFor(h, 'Home (EX)', 'EXFeng')!);
    expect.soft(h.host.querySelector('.motor-load-row .motor-db-meta')?.textContent).toBe('(Home, imported in RASP format)');
    click(rowFor(h, `${maker} (EX)`, 'EXFrse')!);
    expect(h.host.querySelector('.motor-load-row .motor-db-meta')?.textContent)
      .toBe('(Bob’s “Hot” Mot[U+202E]ors, imported in RockSim format)');
  });

  it('S3a-b6 offers EX and saved-design filters for a retained motor wider than the mount', async () => {
    const original = parseEng(eng)[0]!;
    const snapshot = { ...original, motorId: 'ex:wide-snapshot', diameter: 54, designation: 'EXFwide', source: 'snapshot',
      flightSnapshot: { ...exToMotorSpec(original, 6), diameter: 0.054, designation: 'EXFwide' } };
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([snapshot]));
    const h = openBrowser({ mountDiameterMm: 29, fileMotorIds: [snapshot.motorId] });
    onTestFinished(() => closeBrowser(h));
    await act(async () => {});
    expect(exChip(h)?.textContent).toContain('EX');
    const letter = impulseLetter(exToDbEntry({ ...snapshot, source: 'snapshot' }));
    const catalogCount = MOTOR_DB.filter(m => fitsMount(29, m) && isAvailable(m) && impulseLetter(m) === letter).length;
    const impulseChip = [...h.host.querySelectorAll('[aria-label="Impulse classes"] button')]
      .find(b => b.textContent?.trim().startsWith(letter));
    expect(impulseChip?.querySelector('.motor-chip-count')?.textContent).toBe(String(catalogCount + 1));
    click(exChip(h));
    click(chip(h, 'saved design'));
    expect(bodyRows(h)).toHaveLength(1);
    expect(bodyRows(h)[0]?.textContent).toContain(snapshot.designation);
  });

  it('shows only offered types with EX on, counts them like Makers, and filters independently', async () => {
    const h = openBrowser({ mountDiameterMm: 29 });
    onTestFinished(() => closeBrowser(h));
    await importFiles(h, [{ name: 'one.eng', text: eng }, { name: 'two.rse', text: rse }]);
    expect(group(h)).toBeNull();
    expect(h.host.querySelector('[aria-label="Manufacturers"] button')).toBe(exChip(h));
    click(exChip(h));
    expect(chip(h, '.eng').textContent).toBe('.eng 1');
    expect(chip(h, '.rse').textContent).toBe('.rse 1');
    const counts = [...group(h)!.querySelectorAll('.motor-chip-count')].map(c => Number(c.textContent));
    expect(counts.reduce((a, b) => a + b, 0)).toBe(Number(exChip(h).querySelector('.motor-chip-count')!.textContent));
    expect(group(h)!.textContent).not.toContain('saved design');
    click(chip(h, '.eng'));
    expect(bodyRows(h).map(r => r.cells[0]?.textContent)).toEqual(['EXFeng']);
    expect(stored().exSources).toEqual(['eng']);
    click([...group(h)!.querySelectorAll('button')].find(b => b.textContent === 'all')!);
    expect(bodyRows(h)).toHaveLength(2);
    expect(stored().exSources).toEqual([]);
  });

  it('ignores a remembered type while EX is off, then restores it across reopenings', async () => {
    let h = openBrowser({ mountDiameterMm: 29, filters: { exSources: ['eng'] } });
    await importFiles(h, [{ name: 'one.eng', text: eng }, { name: 'two.rse', text: rse }]);
    click(exChip(h));
    click(chip(h, '.eng'));
    click(exChip(h));
    expect(group(h)).toBeNull();
    expect(rowFor(h, 'Home (EX)', 'EXFrse')).toBeDefined();
    act(() => h.root.unmount());
    h.host.remove();
    h = openBrowser({ mountDiameterMm: 29 });
    onTestFinished(() => closeBrowser(h));
    expect(group(h)).toBeNull();
    expect(rowFor(h, 'Home (EX)', 'EXFrse')).toBeDefined();
    click(exChip(h));
    expect(chip(h, '.eng').getAttribute('aria-pressed')).toBe('true');
    expect(bodyRows(h)).toHaveLength(1);
  });

  it('loads an old filters object without a type and rejects malformed stored types', () => {
    const motor = parseEng(eng)[0]!;
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([motor]));
    for (const exSources of [undefined, 'eng', ['bogus'], ['eng', 3]]) {
      const h = openBrowser({ mountDiameterMm: 29, filters: { manufacturers: ['EX'], exSources } });
      expect(bodyRows(h)).toHaveLength(1);
      click(exChip(h));
      expect(stored().exSources).toEqual([]);
      act(() => h.root.unmount());
      h.host.remove();
    }
  });

  it('keeps an unavailable remembered type dormant on this mount', () => {
    const narrow = parseEng(eng)[0]!;
    const wide = { ...narrow, motorId: 'ex:wide', source: 'rse' as const, diameter: 54 };
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([narrow, wide]));
    const h = openBrowser({ mountDiameterMm: 29, filters: { manufacturers: ['EX'], exSources: ['rse'] } });
    onTestFinished(() => closeBrowser(h));
    expect(group(h)!.textContent).not.toContain('.rse');
    expect(bodyRows(h)).toHaveLength(1);
    click(chip(h, '.eng'));
    expect(stored().exSources).toEqual(['rse', 'eng']);
  });

  it('clears file types on import so a new RockSim .txt motor is visible', async () => {
    const h = openBrowser({ mountDiameterMm: 29 });
    onTestFinished(() => closeBrowser(h));
    await importFiles(h, [{ name: 'one.eng', text: eng }]);
    click(exChip(h));
    click(chip(h, '.eng'));
    await importFiles(h, [{ name: 'two.txt', text: rse }]);
    expect(stored().exSources).toEqual([]);
    click(exChip(h));
    expect(chip(h, '.rse').getAttribute('aria-pressed')).toBe('false');
    expect(rowFor(h, 'Home (EX)', 'EXFrse')).toBeDefined();
  });

  it('counts saved designs and mount-fitting types under both OOP settings, and names each source', () => {
    const original = parseEng(eng)[0]!;
    const snapshot = { ...original, motorId: 'ex:saved', designation: 'EXFsaved', source: 'snapshot',
      flightSnapshot: { ...exToMotorSpec(original, 6), designation: 'EXFsaved' } };
    const motors = [original, snapshot,
      { ...original, motorId: 'ex:rse', designation: 'EXFrse', source: 'rse' },
      // A second .eng: a count of 2 separates counting from mere presence (review r1).
      { ...original, motorId: 'ex:eng2', designation: 'EXFeng2' },
      { ...original, motorId: 'ex:wide', diameter: 54 }];
    for (const includeOOP of [false, true]) {
      localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify(motors));
      const h = openBrowser({ mountDiameterMm: 29, filters: { manufacturers: ['EX'], includeOOP } });
      expect(exChip(h).querySelector('.motor-chip-count')!.textContent).toBe('4');
      expect([...group(h)!.querySelectorAll('.motor-chip-count')].map(c => c.textContent)).toEqual(['2', '1', '1']);
      expect(chip(h, 'saved design').getAttribute('title')).toContain('original file type is unknown');
    for (const [name, wording] of [['EXFeng', 'imported in RASP format'], ['EXFrse', 'imported in RockSim format'],
        ['EXFsaved', 'restored from a saved design; original file type unknown']]) {
        click(rowFor(h, 'Home (EX)', name!)!);
        expect(h.host.querySelector('.motor-load-row .motor-db-meta')!.textContent).toBe(`(Home, ${wording})`);
      }
      click(chip(h, 'saved design'));
      expect(bodyRows(h).map(r => r.cells[0]?.textContent)).toEqual(['EXFsaved']);
      closeBrowser(h);
    }
  });

  it('names only the file type when an imported motor has no maker (agy review r1)', () => {
    const original = parseEng(eng)[0]!;
    const saved = { ...original, motorId: 'ex:nomaker', designation: 'EXFnomaker', realManufacturer: '', source: 'snapshot',
      flightSnapshot: { ...exToMotorSpec(original, 6), designation: 'EXFnomaker' } };
    const blank = { ...original, motorId: 'ex:blank', designation: 'EXFblank', realManufacturer: '   ', source: 'rse' };
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([saved, blank]));
    const h = openBrowser({ mountDiameterMm: 29, filters: { manufacturers: ['EX'] } });
    onTestFinished(() => closeBrowser(h));
    for (const [name, wording] of [['EXFnomaker', 'restored from a saved design; original file type unknown'],
      ['EXFblank', 'imported in RockSim format']]) {
      click(bodyRows(h).find(r => r.cells[0]?.textContent === name)!);
      expect(h.host.querySelector('.motor-load-row .motor-db-meta')!.textContent).toBe(`(${wording})`);
    }
  });
});

describe('MotorBrowser — the delay a fresh pick starts at (audit 2026-09-22)', () => {
  let h: Harness;
  afterEach(() => closeBrowser(h));

  it('a motor that lists no usable delay starts on Auto, not on a made-up 0 s', () => {
    // KBA G135R's catalogue delay field is "M" — nothing a number can be read from.
    h = openBrowser({ mountDiameterMm: 29, filters: { includeOOP: true } });
    search(h, 'G135');
    click(rowFor(h, 'KBA', 'G135R')!);
    expect(delaySelect(h)!.value).toBe('auto');
  });

  it('an ordinary motor still starts on its longest prescribed delay', () => {
    h = openBrowser({ mountDiameterMm: 18 });
    search(h, 'C6');
    click(rowFor(h, 'Estes', 'C6')!);
    expect(delaySelect(h)!.value).toBe('7');
  });
});

describe('MotorBrowser — a motor refused on its catalogue weight but not its file (audit 2026-09-22)', () => {
  let h: Harness;
  afterEach(() => closeBrowser(h));

  it('Estes 1/2A6 — no catalogue weight, good bundled file — is pickable and loads', async () => {
    const fetch = forbidNetwork();
    const motor = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Estes' && m.designation === '1/2A6')!;
    expect(await thrustcurve.bundleHasCurve(motor.motorId)).toBe(true);
    h = openBrowser({ mountDiameterMm: 18 });
    search(h, '1/2A6');
    // The bundle chunk behind fileMassed is 840 kB of JSON; wait for it.
    for (let i = 0; i < 100 && rowFor(h, 'Estes', '1/2A6')!.hasAttribute('aria-disabled'); i++) await settle(50);
    const row = rowFor(h, 'Estes', '1/2A6')!;
    expect(row.getAttribute('aria-disabled')).toBeNull();
    click(row);
    click(loadButton(h)!);
    for (let i = 0; i < 20 && h.selected.length === 0; i++) await settle(10);
    expect(h.selected.map((s) => s.label)).toEqual(['1/2A6-2']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('S3a-g9 explains visibly why a motor with no weight anywhere stays locked', async () => {
    // KBA K1000S carries no catalogue weight and has no bundled file at all.
    h = openBrowser({ mountDiameterMm: 54, filters: { includeOOP: true } });
    search(h, 'K1000S');
    await settle(500);
    const row = rowFor(h, 'KBA', 'K1000S');
    expect(row, 'KBA K1000S has left the catalogue').toBeTruthy();
    expect(row!.getAttribute('aria-disabled')).toBe('true');
    expect(row!.textContent).toContain('no usable weight; import a motor file to simulate');
  });
});

describe('MotorBrowser — importing EX motors (audit 2026-09-22)', () => {
  let h: Harness;
  afterEach(() => { vi.restoreAllMocks(); closeBrowser(h); });

  it('shows the imported maker in Mfr and details, while the EX chip selects every import', async () => {
    h = openBrowser({ mountDiameterMm: 29 });
    await importFiles(h, [{ name: 'makers.eng', text:
      'F67 28.6 127 6 0.0430 0.1120 Enerjet\n0 0\n0.5 67\n1.2 0\n'
      + 'F66 28.6 127 6 0.0430 0.1120 EX\n0 0\n0.5 66\n1.2 0\n' }]);
    const exChip = [...h.host.querySelectorAll('[aria-label="Manufacturers"] button')].find(b => /\bEX\b/.test(b.textContent ?? ''))!;
    expect(exChip).toBeTruthy();
    if (exChip.getAttribute('aria-pressed') !== 'true') click(exChip);
    expect(bodyRows(h).map(row => row.cells[1]?.textContent).sort()).toEqual(['EX', 'Enerjet (EX)']);
    click(rowFor(h, 'Enerjet (EX)', 'F67')!);
    expect(h.host.querySelector('.motor-load-row strong')?.textContent).toBe('Enerjet (EX) F67');
  });

  it('imports, says the motors survive reloads, and lists them under EX', async () => {
    h = openBrowser({ mountDiameterMm: 54 });
    await importFiles(h, [{ name: 'k550.eng', text: ENG_K550 }]);
    expect(h.host.textContent).toMatch(/Imported 1 EX motor \(K550W\).*survive reloads/);
    expect(rowFor(h, 'AT (EX)', 'K550W')).toBeTruthy();
  });

  it('warns when a deletion sets refused entries aside', async () => {
    h = openBrowser({ mountDiameterMm: 54 });
    await importFiles(h, [{ name: 'k550.eng', text: ENG_K550 }]);
    click(rowFor(h, 'AT (EX)', 'K550W')!);
    const key = 'online-openrocket.ex-motors.v1';
    const rows = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify([...rows, { motorId: 'ex:bad' }]));
    const remove = h.host.querySelector<HTMLButtonElement>('[aria-label="Remove this imported motor"]')!;
    act(() => remove.focus());
    click(remove);
    expect(remove.isConnected).toBe(false);
    expect(document.activeElement).toBe(h.host.querySelector('input[type="search"]'));
    expect(h.host.querySelector('.motor-import-notes.message-caution')?.textContent).toContain('Refused motor entries were set aside');
    expect(h.host.querySelector('.motor-import-notes.message-caution')?.textContent).toContain('Imported 1 EX motor');
    expect(localStorage.getItem(key)).toBe('[]');
  });

  it('keeps the open-time EX caution after an ordinary successful deletion', () => {
    const motor = parseEng(ENG_K550)[0]!;
    const key = 'online-openrocket.ex-motors.v1';
    localStorage.setItem(key, JSON.stringify([motor, { motorId: 'ex:bad' }]));
    h = openBrowser({ mountDiameterMm: 54 });
    const initial = h.host.querySelector('.motor-import-notes.message-caution')!.textContent;
    expect(initial).toBeTruthy();
    localStorage.setItem(key, JSON.stringify([motor]));
    click(rowFor(h, 'AT (EX)', 'K550W')!);
    click(h.host.querySelector<HTMLButtonElement>('[aria-label="Remove this imported motor"]')!);
    expect(h.host.querySelector('.motor-import-notes.message-caution')?.textContent).toBe(initial);
  });

  it.each([false, true])('keeps the replacement import message and tier on delete (error %s)', async failed => {
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([{ motorId: 'ex:bad' }]));
    h = openBrowser({ mountDiameterMm: 54 });
    await importFiles(h, [{ name: 'k550.eng', text: ENG_K550 }]);
    if (failed) await importFiles(h, [{ name: 'bad.eng', text: 'not a motor' }]);
    const before = h.host.querySelector('.motor-import-notes')!;
    const text = before.textContent, classes = before.className;
    click(rowFor(h, 'AT (EX)', 'K550W')!);
    click(h.host.querySelector<HTMLButtonElement>('[aria-label="Remove this imported motor"]')!);
    expect(h.host.querySelector('.motor-import-notes')!.textContent).toBe(text);
    expect(h.host.querySelector('.motor-import-notes')!.className).toBe(classes);
  });

  it('reports a copy without claiming a new library after deletion hits quota', () => {
    const motor = parseEng(ENG_K550)[0]!;
    const key = 'online-openrocket.ex-motors.v1';
    localStorage.setItem(key, JSON.stringify([motor]));
    h = openBrowser({ mountDiameterMm: 54 });
    click(rowFor(h, 'AT (EX)', 'K550W')!);
    localStorage.setItem(key, 'broken JSON');
    const real = localStorage.setItem.bind(localStorage);
    const { spy, unspy } = spyOnSetItem();
    spy.mockImplementation(function (k: string, v: string) {
      if (k === key) throw new DOMException('full', 'QuotaExceededError');
      real(k, v);
    });
    try {
      click(h.host.querySelector<HTMLButtonElement>('[aria-label="Remove this imported motor"]')!);
      const notice = h.host.querySelector('.motor-import-notes.message-caution')?.textContent;
      expect(notice).toContain('No new library was saved');
      expect(notice).not.toContain('started a new library');
    } finally { vi.restoreAllMocks(); unspy(); }
  });

  it('on a full storage says the motors are NOT saved — and they still load this session', async () => {
    h = openBrowser({ mountDiameterMm: 54 });
    const real = Storage.prototype.setItem;
    const { spy, unspy } = spyOnSetItem();
    spy.mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === 'online-openrocket.ex-motors.v1') throw new DOMException('full', 'QuotaExceededError');
      return real.call(this, k, v);
    });
    await importFiles(h, [{ name: 'k550.eng', text: ENG_K550 }]);
    const text = h.host.textContent ?? '';
    expect(text).toMatch(/NOT saved/);
    expect(text).not.toMatch(/survive reloads/);
    click(rowFor(h, 'AT (EX)', 'K550W')!);
    click(loadButton(h)!);
    for (let i = 0; i < 20 && h.selected.length === 0; i++) await settle(10);
    expect(h.selected.map((s) => s.label)).toEqual(['K550W-10']);
    // Leave no session-only library behind for the next test.
    vi.restoreAllMocks();
    unspy();
    const { deleteExMotor } = await import('../services/exMotors.js');
    deleteExMotor('none');
  });
});

describe('MotorBrowser — what an import says about the motors it took (audit 2026-09-22)', () => {
  let h: Harness;
  afterEach(() => closeBrowser(h));

  it('loads the replacement EX masses, dimensions and delays while the old row is selected', async () => {
    h = openBrowser({ mountDiameterMm: 54 });
    await importFiles(h, [{ name: 'home.eng', text: 'H99 29 200 6 0.15 0.3 Home\n0 0\n0.5 120\n1.5 0\n' }]);
    search(h, 'H99');
    click(rowFor(h, 'Home (EX)', 'H99')!);
    await importFiles(h, [{ name: 'home.eng', text: 'H99 38 250 8 0.2 0.35 Home\n0 0\n0.5 140\n1.5 0\n' }]);
    expect(delaySelect(h)?.textContent).toContain('8');
    click(loadButton(h)!);
    await settle(30);
    expect(h.selected).toHaveLength(1);
    const spec = h.specs[0]!;
    expect(spec.masses[0]).toBeCloseTo(0.35, 9);
    expect(spec.masses.at(-1)).toBeCloseTo(0.15, 9);
    expect(spec.diameter).toBeCloseTo(0.038, 9);
    expect(spec.length).toBeCloseTo(0.25, 9);
    expect(spec.ejectionDelay).toBe(8);
  });

  it.each([29, 54])('Dec21:S3a-1 rechecks an EX replacement on Load in a %s mm mount', async mountDiameterMm => {
    h = openBrowser({ mountDiameterMm });
    await importFiles(h, [{ name: 'home.eng', text: 'H99 29 200 6 0.15 0.3 Home\n0 0\n0.5 120\n1.5 0\n' }]);
    search(h, 'H99'); click(rowFor(h, 'Home (EX)', 'H99')!);
    addExMotors(parseEng('H99 38 250 8 0.2 0.35 Home\n0 0\n0.5 140\n1.5 0\n'));
    click(loadButton(h)!);
    expect(h.selected).toHaveLength(0);
    expect(delaySelect(h)?.value).toBe('8');
    if (mountDiameterMm === 29) {
      expect(h.host.textContent).toContain('too wide for this mount');
      expect(loadButton(h)?.disabled).toBe(true);
    } else {
      expect(h.host.textContent).toContain('press Load motor again');
      click(loadButton(h)!);
      await settle(20);
      expect(h.specs[0]?.ejectionDelay).toBe(8);
    }
  });

  it('Dec21:S3a-1 reports an unreadable EX library at Load', async () => {
    h = openBrowser({ mountDiameterMm: 29 });
    await importFiles(h, [{ name: 'home.eng', text: 'H99 29 200 6 0.15 0.3 Home\n0 0\n0.5 120\n1.5 0\n' }]);
    search(h, 'H99'); click(rowFor(h, 'Home (EX)', 'H99')!);
    localStorage.setItem('online-openrocket.ex-motors.v1', '{');
    click(loadButton(h)!);
    expect(h.selected).toHaveLength(0);
    expect(h.host.textContent).toContain('The stored motor library could not be read');
    expect(h.host.textContent).not.toContain('no longer in the library');
  });

  it('Dec21:S3a-b2 shows the bore refusal after importing a wider replacement in this tab', async () => {
    h = openBrowser({ mountDiameterMm: 29 });
    await importFiles(h, [{ name: 'home.eng', text: 'H99 29 200 6 0.15 0.3 Home\n0 0\n0.5 120\n1.5 0\n' }]);
    search(h, 'H99'); click(rowFor(h, 'Home (EX)', 'H99')!);
    await importFiles(h, [{ name: 'home.eng', text: 'H99 38 250 8 0.2 0.35 Home\n0 0\n0.5 140\n1.5 0\n' }]);
    expect(h.host.textContent).toContain('too wide for this mount');
    expect(loadButton(h)?.disabled).toBe(true);
  });

  it('Dec21:S3a-b2 refuses a picked catalogue motor that an update makes too wide', () => {
    const before = MOTOR_DB.find(m => isAvailable(m) && Math.abs(m.diameter - 29) < 0.1)!;
    h = openBrowser({ mountDiameterMm: 29 });
    search(h, before.designation);
    click(rowFor(h, displayMotorManufacturer(before), before.designation) ?? [...h.host.querySelectorAll<HTMLElement>('tbody tr')][0]!);
    expect(loadButton(h)?.disabled).toBe(false);
    try {
      act(() => setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: MOTOR_DB_DATE, liveCount: MOTOR_DB.length, added: [], removed: [], rejected: [],
        changed: MOTOR_DB.filter(m => Math.abs(m.diameter - 29) < 0.6).map(m => ({ motorId: m.motorId, before: m, after: { ...m, diameter: 38 }, fields: ['diameter'] })) }));
      expect(h.host.textContent).toContain('This motor is too wide for this mount');
      expect(loadButton(h)?.disabled).toBe(true);
    } finally { act(() => setCatalogueOverlay(null)); }
  });

  it('names a refused .rse nozzle exit in the import notice', async () => {
    h = openBrowser({ mountDiameterMm: 29 });
    await importFiles(h, [{ name: 'inches.rse', text: `<engine-database><engine-list>
      <engine mfg="Home" code="H99X" dia="29." len="200." initWt="300." propWt="150." delays="6" exitDia="0.5">
        <data><eng-data t="0" f="0"/><eng-data t="0.5" f="120"/><eng-data t="1.5" f="0"/></data>
      </engine></engine-list></engine-database>` }]);
    expect(h.host.textContent).toMatch(/Imported 1 EX motor \(H99X\)/);
    expect(h.host.textContent).toMatch(/inches\.rse: H99X: its nozzle exit, exitDia 0\.5 .*was not used/);
    expect(h.host.querySelectorAll('.motor-import-notes.message-caution')).toHaveLength(1);
  });

  it('names twins kept side by side, motors skipped for impossible masses, and replacements', async () => {
    h = openBrowser({ mountDiameterMm: 54 });
    const twin = (delay: string) => `K475WW 54 403 ${delay} 0.7286 1.4925 AMW\n0.05 600\n1.5 500\n1.6 0\n`;
    const heavy = 'K700RT 54 400 P 0.90135 0.17535 AMW\n0.05 700\n1.2 0\n';
    await importFiles(h, [{ name: 'rasp.eng', text: `${twin('0')}${twin('100')}${heavy}` }]);
    const text = h.host.textContent ?? '';
    expect(text).toMatch(/Imported 2 EX motors/);
    expect(text).toMatch(/K475WW: motors with the same name and different data were kept as separate entries/);
    expect(text).toMatch(/rasp\.eng: skipped 1 motor — K700RT: more propellant/);
    await importFiles(h, [{ name: 'rasp.eng', text: twin('0') }]);
    expect(h.host.textContent).toMatch(/1 replaced the library's earlier motor of the same maker and name \(K475WW\)/);
  });
});


describe('MotorBrowser — the "Check for newer motors" button (audit 2026-09-22, row 110)', () => {
  let h: Harness;
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(async () => {
    vi.unstubAllGlobals();
    closeBrowser(h);
    const { discardCatalogueOverlay } = await import('../services/catalogueOverlay.js');
    discardCatalogueOverlay();
    vi.useRealTimers();
  });

  /**
   * The curated catalogue as a stand-in (row 110): a manifest and a snapshot
   * whose motors file lists `live`, as real Responses. Each call publishes a
   * new snapshot, so a second check downloads again.
   */
  let seq = 0;
  const stubCatalogue = async (rows: readonly object[]) => {
    const pub = await publication(`${daysAfter(MOTOR_DB_DATE, 1)}.${2 + seq++}`, rows);
    const fetcher = vi.fn(catalogueFetch(manifestOf(pub), [pub]));
    vi.stubGlobal('fetch', fetcher);
    return { pub, fetcher };
  };
  const stubThrustcurve = async (live: (m: { manufacturerAbbrev: string }) => boolean) => {
    const { MOTOR_DB } = await import('../services/motorDb.js');
    return stubCatalogue(MOTOR_DB.filter(live));
  };
  const checkButton = (h: Harness) => h.host.querySelector<HTMLButtonElement>('button[aria-label="Check the motor catalogue for newer motors"]')!;

  it('explains the automatic check intervals and immediate manual check in the tooltip', () => {
    h = openBrowser({ mountDiameterMm: 24 });
    expect(checkButton(h).title).toContain('waits six hours after a successful check');
    expect(checkButton(h).title).toContain('15 minutes after a failed automatic check');
    expect(checkButton(h).title).toContain('This button checks right away');
  });

  it('S11-10 visibly describes live catalogue updates after storage refuses the overlay', async () => {
    const added = { ...MOTOR_DB[0]!, motorId: 'offline-memory-only' };
    await stubCatalogue([...MOTOR_DB, added]);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const setItem = localStorage.setItem.bind(localStorage);
    const store = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === OVERLAY_KEY) throw new DOMException('Full', 'QuotaExceededError');
      setItem(key, value);
    });
    onTestFinished(() => { store.mockRestore(); online.mockRestore(); });
    h = openBrowser({ mountDiameterMm: 29 });
    click(checkButton(h));
    const region = h.host.querySelector('.motor-check-status')!;
    for (let i = 0; i < 200 && !region.querySelector('.file-note'); i++) await settleReal(10);
    expect(region.textContent).toContain('1 new, 0 changed');
    expect(store).toHaveBeenCalledWith(OVERLAY_KEY, expect.any(String));
    expect(localStorage.getItem(OVERLAY_KEY)).toBeNull();
    expect(region.textContent).not.toContain('Offline.');
    expect(checkButton(h).disabled).toBe(false);
    online.mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(checkButton(h).disabled).toBe(true);
    expect(region.textContent).toContain('Offline. Showing catalogue updates from the last check.');
  });

  it('reports the diff in a status region, and names a maker that came back empty', async () => {
    await stubThrustcurve((m) => m.manufacturerAbbrev !== 'Klima');
    h = openBrowser({ mountDiameterMm: 29 });
    click(checkButton(h));
    for (let i = 0; i < 200 && !h.host.querySelector('.motor-check-status .file-note'); i++) await settleReal(10);
    const note = h.host.querySelector('.motor-check-status .file-note')!;
    expect(note.textContent).toMatch(/0 new, 0 changed, 0 no longer listed/);
    expect(note.textContent).toMatch(/The catalogue lists no motors at all for Klima/);
  });

  it('omits the first delay policy flag from the manual catalogue change count', async () => {
    const fixture = labelMotor('E59', 'Acme', 'fixture-first-delay-policy');
    const originalCount = MOTOR_DB.length;
    MOTOR_DB.push(fixture);
    onTestFinished(() => { MOTOR_DB.splice(originalCount); });
    await stubCatalogue(MOTOR_DB.map(row => row === fixture ? { ...row, delayAdjustable: false } : row));
    h = openBrowser({ mountDiameterMm: 24, loadedMotors: [{ label: 'E59-5', motorId: fixture.motorId }] });
    click(checkButton(h));
    const region = h.host.querySelector('.motor-check-status')!;
    for (let i = 0; i < 200 && !region.querySelector('.file-note'); i++) await settleReal(10);
    expect(region.textContent).toContain('0 new, 0 changed, 0 no longer listed');
    expect(region.textContent).not.toContain('pick the motor again');
    expect(h.host.textContent).not.toContain("1 changed since the app's built-in data");
    const { getCatalogueOverlay } = await import('../services/motorDb.js');
    expect(getCatalogueOverlay()?.changed.find(change => change.motorId === fixture.motorId)?.after.delayAdjustable).toBe(false);
  });

  it('S7d-b7 offers to re-pick a loaded motor when a manual check restores its bundled mass', async () => {
    const shipped = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Estes' && m.totalWeightG != null)!;
    const { checkForCatalogueUpdates } = await import('../services/catalogueOverlay.js');
    await stubCatalogue(MOTOR_DB.map(m => m === shipped ? { ...m, totalWeightG: m.totalWeightG! + 1 } : m));
    await checkForCatalogueUpdates({ force: true });
    await stubCatalogue(MOTOR_DB);
    h = openBrowser({ mountDiameterMm: shipped.diameter,
      loadedMotors: [{ label: shipped.designation, motorId: shipped.motorId }] });
    click(checkButton(h));
    const region = h.host.querySelector('.motor-check-status')!;
    for (let i = 0; i < 200 && !region.querySelector('.file-note'); i++) await settleReal(10);
    expect(region.textContent).toContain(`${shipped.designation} (totalWeightG)`);
    expect(region.textContent).toContain('pick the motor again');
    expect(region.textContent).toContain('0 new, 0 changed, 0 no longer listed');
  });

  it.each([true, false])('S11-b5 discloses a check limited to this tab only when storage fails (%s)', async persisted => {
    const { OVERLAY_KEY } = await import('../services/catalogueOverlay.js');
    const set = localStorage.setItem.bind(localStorage);
    const storage = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (!persisted && key === OVERLAY_KEY) throw new DOMException('Storage full', 'QuotaExceededError');
      set(key, value);
    });
    onTestFinished(() => storage.mockRestore());
    await stubCatalogue([...MOTOR_DB, { ...MOTOR_DB[0]!, motorId: 'check-tab-only' }]);
    h = openBrowser({ mountDiameterMm: 29 });
    click(checkButton(h));
    const region = h.host.querySelector('.motor-check-status')!;
    for (let i = 0; i < 200 && !region.querySelector('.file-note'); i++) await settleReal(10);
    expect(region.textContent).toContain('1 new');
    expect(localStorage.getItem(OVERLAY_KEY) !== null).toBe(persisted);
    expect(region.textContent!.includes('available only in this tab until you reload or close it')).toBe(!persisted);
  });

  it('Dec21:S11-b8 discloses an unstored automatic catalogue check on opening the browser', async () => {
    const { startCatalogueAutoCheck, resetCatalogueAutoCheckForTests } = await import('../services/catalogueAutoCheck.js');
    resetCatalogueAutoCheckForTests();
    const set = localStorage.setItem.bind(localStorage);
    const storage = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === OVERLAY_KEY) throw new DOMException('Storage full', 'QuotaExceededError');
      set(key, value);
    });
    onTestFinished(() => { storage.mockRestore(); resetCatalogueAutoCheckForTests(); });
    await stubCatalogue([...MOTOR_DB, { ...MOTOR_DB[0]!, motorId: 'automatic-tab-only' }]);
    expect(await startCatalogueAutoCheck({ online: () => true, now: Date.now, storage: () => localStorage,
      fetchImpl: fetch, restored: () => true, onInstall: () => () => {} })).toBe('checked');
    h = openBrowser({ mountDiameterMm: 29 });
    expect(h.host.querySelector('.motor-check-status')?.textContent).toContain('available only in this tab');
  });

  /**
   * The result was a role="status" box MOUNTED with its text already in it,
   * which this file's own live-region note says is announced unreliably — so a
   * screen-reader user pressed Check and heard nothing back (audit 2026-09-30).
   * The region is now always mounted, and the result is rendered into it.
   */
  it('reports into a status region that was there, empty, before the check', async () => {
    await stubThrustcurve((m) => m.manufacturerAbbrev !== 'Klima');
    h = openBrowser({ mountDiameterMm: 29 });
    const region = h.host.querySelector('.motor-check-status');
    expect(region?.getAttribute('role')).toBe('status');
    expect(region!.textContent).toBe('');
    click(checkButton(h));
    for (let i = 0; i < 200 && !region!.querySelector('.file-note'); i++) await settleReal(10);
    // The same node, not a fresh one inserted with the text in place.
    expect(h.host.querySelector('.motor-check-status')).toBe(region);
    expect(region!.textContent).toMatch(/0 new, 0 changed, 0 no longer listed/);
    // One live region, not one nested inside another.
    expect(region!.querySelectorAll('[role="status"]')).toHaveLength(0);
  });

  it('reports a failed check as an alert and installs nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html><h1>503 Service Unavailable</h1></html>', { status: 503 })));
    h = openBrowser({ mountDiameterMm: 29 });
    // Always mounted, empty, before the check (live-region sweep of the v0.194 closure audit).
    const alert = h.host.querySelector('.motor-check-alert');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert!.textContent).toBe('');
    click(checkButton(h));
    for (let i = 0; i < 200 && !/Could not check/.test(h.host.textContent ?? ''); i++) await settleReal(10);
    expect(h.host.querySelector('.motor-check-alert')).toBe(alert);
    expect(alert!.textContent).toBe('Could not check the motor catalogue: catalogue.mountainmanrockets.com answered HTTP 503.');
    const { getCatalogueOverlay } = await import('../services/motorDb.js');
    expect(getCatalogueOverlay()).toBeNull();
  });

  it.each([false, true])('cancels a stalled check and hands off Stop focus (offline: %s)', async offline => {
    // Every request carries a deadline merged with the caller's signal
    // (net.ts getBytesCapped), which reports a cancel in its own words; the
    // browser must still read the user's Stop as a Stop.
    const { pub } = await stubCatalogue(MOTOR_DB);
    const serve = catalogueFetch(manifestOf(pub), [pub]);
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('manifest.json')) return serve(url, init);
      return new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal;
        sig?.addEventListener('abort', () => reject(sig.reason instanceof Error
          ? sig.reason : Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      });
    }));
    h = openBrowser({ mountDiameterMm: 29 });
    checkButton(h).focus();
    click(checkButton(h));
    const stop = h.host.querySelector<HTMLButtonElement>('button[aria-label="Stop the catalogue check"]');
    expect(stop, 'the Stop button while checking').not.toBeNull();
    expect(document.activeElement === stop).toBe(true);
    expect(h.host.querySelector('.motor-check-status')!.textContent).toMatch(/Checking.*Stop/s);
    await settle();
    if (offline) {
      const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      onTestFinished(() => online.mockRestore());
      act(() => { window.dispatchEvent(new Event('offline')); });
    }
    stop!.focus();
    click(stop!);
    // The result renders into the always-mounted status region (audit 2026-09-30).
    const region = h.host.querySelector('.motor-check-status')!;
    for (let i = 0; i < 200 && !region.querySelector('.file-note'); i++) await settleReal(10);
    expect(region.textContent).toMatch(/Stopped\. Nothing was changed\./);
    expect(h.host.textContent).not.toMatch(/Could not check/);
    expect(stop!.isConnected).toBe(false);
    const destination = offline ? h.host.querySelector('button[aria-label="Close motor browser"]') : checkButton(h);
    expect(document.activeElement).toBe(destination);
  });

  it('W4H post-cap hands off Stop focus when the check finishes by itself', async () => {
    const { pub } = await stubCatalogue(MOTOR_DB);
    const serve = catalogueFetch(manifestOf(pub), [pub]);
    let release: (() => void) | undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith('manifest.json')) await held;
      return serve(url, init);
    }));
    h = openBrowser({ mountDiameterMm: 29 });
    click(checkButton(h));
    const stop = h.host.querySelector<HTMLButtonElement>('button[aria-label="Stop the catalogue check"]');
    expect(stop, 'the Stop button while checking').not.toBeNull();
    await settle();
    stop!.focus();
    release!();
    for (let i = 0; i < 200 && stop!.isConnected; i++) await settleReal(10);
    expect(stop!.isConnected).toBe(false);
    expect(document.activeElement).toBe(checkButton(h));
  });

  it('the button forces its check: inside six hours of an earlier check it still asks, and the same snapshot costs one request', async () => {
    const { fetcher } = await stubCatalogue(MOTOR_DB);
    const { checkForCatalogueUpdates } = await import('../services/catalogueOverlay.js');
    // An earlier check — the automatic one on load — a moment ago.
    await checkForCatalogueUpdates({ force: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
    // Positive control for the throttle the button now skips: unforced, it asks nothing.
    expect((await checkForCatalogueUpdates()).skipped).toBe('recent');
    expect(fetcher).toHaveBeenCalledTimes(2);
    h = openBrowser({ mountDiameterMm: 29 });
    click(checkButton(h));
    for (let i = 0; i < 200 && !h.host.querySelector('.motor-check-status .file-note'); i++) await settleReal(10);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(String(fetcher.mock.calls[2]![0])).toMatch(/manifest\.json$/);
    expect(h.host.querySelector('.motor-check-status')!.textContent).not.toMatch(/six hours/);
  });

  /** A built-in fixture gains a delay, another row arrives, and an optional fixture is delisted. */
  const stubWithChanges = async ({ drop = false, becomesPlugged = false } = {}) => {
    const sample = MOTOR_DB.find(m => fitsMount(18, m) && hasMassData(m))!;
    const fixture = (motorId: string, designation: string, delays: string): MotorDbEntry => ({
      ...sample, motorId, designation, commonName: designation, delays, availability: 'regular',
      manufacturerAbbrev: 'Acme', type: 'reload', delayAdjustable: false,
    });
    const changed = fixture('delay-change-fixture', becomesPlugged ? 'E6-RCT' : 'C60ChangeFixture', '3,7');
    const removed = fixture('delay-remove-fixture', 'C60RemoveFixture', '2,6');
    const added = fixture('delay-add-fixture', 'C60AddFixture', '8');
    const originalCount = MOTOR_DB.length;
    MOTOR_DB.push(changed, ...(drop ? [removed] : []));
    const fetchSpec = thrustcurve.fetchMotorSpec;
    const curves = vi.spyOn(thrustcurve, 'fetchMotorSpec').mockImplementation((motor, delay, ...args) => {
      if (motor.motorId === changed.motorId || motor.motorId === removed.motorId) {
        return Promise.resolve(testMotor(false, delay).spec);
      }
      return fetchSpec(motor, delay, ...args);
    });
    onTestFinished(() => { MOTOR_DB.splice(originalCount); curves.mockRestore(); });
    const updated = becomesPlugged ? { ...changed, manufacturerAbbrev: 'AeroTech', delays: 'P' }
      : { ...changed, delays: '3,7,9' };
    await stubCatalogue([...MOTOR_DB.filter(m => m !== changed && m !== removed), updated, added]);
    return { changed, removed };
  };
  /** Presses `button` (the Check button by default) and waits for the result it reports. */
  const check = async (h: Harness, button: Element = checkButton(h)) => {
    click(button);
    for (let i = 0; i < 200 && !h.host.querySelector('.motor-check-status .file-note'); i++) await settleReal(10);
    expect(h.host.querySelector('.motor-check-status .file-note')!.textContent).toMatch(/1 new, 1 changed/);
  };
  const discardButton = (h: Harness) => Array.from(h.host.querySelectorAll('button'))
    .find((b) => b.textContent?.includes('Discard fetched changes'))!;
  const discard = (h: Harness) => click(discardButton(h));
  const loadRow = (h: Harness) => h.host.querySelector('.motor-load-row')!.textContent ?? '';
  const loadAndWait = async (h: Harness) => {
    click(loadButton(h)!);
    for (let i = 0; i < 50 && h.selected.length === 0; i++) await settle(10);
  };

  /**
   * DISCARD TAKES THE PICK WITH IT (audit 2026-09-30). "Discard fetched
   * changes" put the shipped catalogue back, but the row already picked was the
   * OVERLAY's, held as an object — so Load still loaded the discarded data, a
   * motor that existed only in the overlay included, and that motorId then flew
   * two ways: the discarded row in this load, the shipped one everywhere else.
   * The pick now follows the catalogue: kept, as the shipped row, when the motor
   * is still in it; cleared when it existed only in the overlay.
   */
  describe('Discard fetched changes', () => {
    it('a motor that existed only in the fetched changes is no longer picked, so it cannot be loaded', async () => {
      // A pickable template: the browser refuses a row without mass data.
      const sample = MOTOR_DB.find(m => fitsMount(24, m) && hasMassData(m))!;
      const designation = 'DiscardFocusFixture';
      const added = { ...sample, motorId: 'discard-focus-fixture', designation, commonName: designation,
        availability: 'regular', delays: '8' };
      await stubCatalogue([...MOTOR_DB, added]);
      h = openBrowser({ mountDiameterMm: 24 });
      click(checkButton(h));
      for (let i = 0; i < 200 && !discardButton(h); i++) await settleReal(10);
      search(h, designation);
      click(rowFor(h, displayMotorManufacturer(added), designation)!);
      expect(loadRow(h)).toContain(designation);
      discardButton(h).focus();
      discard(h);
      expect(discardButton(h)).toBeUndefined();
      expect(document.activeElement).toBe(checkButton(h));
      expect(rowFor(h, displayMotorManufacturer(added), designation)).toBeUndefined();
      expect(loadRow(h)).not.toContain(designation);
      expect(loadButton(h)).toBeUndefined();
    });

    it('a changed motor stays picked and loads as the app shipped it, not as fetched', async () => {
      const { changed } = await stubWithChanges();
      h = openBrowser({ mountDiameterMm: 18 });
      await check(h);
      search(h, changed.designation);
      click(rowFor(h, displayMotorManufacturer(changed), changed.designation)!);
      // The fetched row's longest delay.
      expect(delaySelect(h)!.value).toBe('9');
      discard(h);
      // Still picked — the motor is in the shipped catalogue — at the shipped row's delay.
      expect(loadRow(h)).toContain(changed.designation);
      expect(Array.from(delaySelect(h)!.options).map((o) => o.value)).not.toContain('9');
      expect(delaySelect(h)!.value).toBe('7');
      await loadAndWait(h);
      expect(h.selected).toEqual([{ label: `${changed.designation}-7`, ejectionDelay: 7 }]);
    });

    it('an imported motor stays picked through a check and a discard — it was never in the catalogue', async () => {
      await stubWithChanges();
      h = openBrowser({ mountDiameterMm: 54 });
      await importFiles(h, [{ name: 'k550.eng', text: ENG_K550 }]);
      click(rowFor(h, 'AT (EX)', 'K550W')!);
      await check(h);
      discard(h);
      expect(loadRow(h)).toMatch(/AT \(EX\) K550W/);
      await loadAndWait(h);
      expect(h.selected.map((s) => s.label)).toEqual(['K550W-10']);
    });
  });

  /**
   * A RE-RESOLVED PICK KEEPS THE DELAY CHOSEN FOR IT (review of the fix above,
   * 2026-10-01). Following the catalogue swaps the picked row for the
   * catalogue's own, and every swap re-ran the delay default — but a repeat
   * check re-reads the stored overlay as fresh rows, and a forced one pulls
   * fresh ones, so a delay the user had chosen snapped back to the
   * motor's longest and Load loaded C6-9 where C6-3 was on screen a moment
   * before. The delay starts again only for a different motor, or when the
   * motor's new row no longer offers it (the discard above).
   */
  describe('a pick the catalogue re-resolves keeps the delay chosen for it', () => {
    const chooseDelay = (h: Harness, value: string) => act(() => {
      const sel = delaySelect(h)!;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, value);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    it('through a repeat check of the same snapshot, which writes the stored result back', async () => {
      const { changed } = await stubWithChanges();
      h = openBrowser({ mountDiameterMm: 18 });
      await check(h);
      search(h, changed.designation);
      click(rowFor(h, displayMotorManufacturer(changed), changed.designation)!);
      chooseDelay(h, '3');
      await check(h);
      expect(delaySelect(h)!.value).toBe('3');
      await loadAndWait(h);
      expect(h.selected).toEqual([{ label: `${changed.designation}-3`, ejectionDelay: 3 }]);
    });

    it('through a check that changes the motor itself, while its new row still offers that delay', async () => {
      const { changed } = await stubWithChanges();
      h = openBrowser({ mountDiameterMm: 18 });
      search(h, changed.designation);
      click(rowFor(h, displayMotorManufacturer(changed), changed.designation)!);
      chooseDelay(h, '3');
      // The check adds a 9 s delay: the pick becomes the fetched row, and
      // 3 s is still one of its delays.
      await check(h);
      expect(Array.from(delaySelect(h)!.options).map((o) => o.value)).toContain('9');
      expect(delaySelect(h)!.value).toBe('3');
      // And back: the shipped row offers 3 s too.
      discard(h);
      expect(delaySelect(h)!.value).toBe('3');
      await loadAndWait(h);
      expect(h.selected).toEqual([{ label: `${changed.designation}-3`, ejectionDelay: 3 }]);
    });

    it('replaces an open Custom choice when the same catalogue ID refreshes to factory-plugged', async () => {
      const { changed } = await stubWithChanges({ becomesPlugged: true });
      h = openBrowser({ mountDiameterMm: 18 });
      search(h, changed.designation);
      click(rowFor(h, displayMotorManufacturer(changed), changed.designation)!);
      chooseDelay(h, 'custom');
      expect(delaySelect(h)!.value).toBe('custom');
      await check(h);
      expect(delaySelect(h)!.value).toBe('Infinity');
      expect(Array.from(delaySelect(h)!.options, option => option.value)).toEqual(['Infinity']);
      await loadAndWait(h);
      expect(h.selected).toEqual([{ label: 'E6-RCT', ejectionDelay: Infinity }]);
    });

    it('Plugged on a motor that lists no plugged delay, through a check and a discard', async () => {
      // Plugged is offered on EVERY motor (the select adds it), so it is not in
      // the row's own delay list: the re-resolve must still count it as offered,
      // or a chosen Plugged snaps back to the longest delay and Load loads a
      // charge the flyer removed.
      const { changed } = await stubWithChanges();
      h = openBrowser({ mountDiameterMm: 18 });
      search(h, changed.designation);
      click(rowFor(h, displayMotorManufacturer(changed), changed.designation)!);
      expect(Array.from(delaySelect(h)!.options).map((o) => o.value)).toContain('Infinity');
      chooseDelay(h, 'Infinity');
      await check(h);
      expect(delaySelect(h)!.value).toBe('Infinity');
      discard(h);
      expect(delaySelect(h)!.value).toBe('Infinity');
      await loadAndWait(h);
      expect(h.selected).toHaveLength(1);
      expect(h.selected[0]!.ejectionDelay).toBe(Infinity);
    });

    it('for a motor the check marks no longer listed, through two repeat checks', async () => {
      const { removed } = await stubWithChanges({ drop: true });
      h = openBrowser({ mountDiameterMm: 18, filters: { includeOOP: true } });
      await check(h);
      search(h, removed.designation);
      click(rowFor(h, displayMotorManufacturer(removed), removed.designation)!);
      expect(delaySelect(h)!.value).toBe('6');
      chooseDelay(h, '2');
      await check(h);
      expect(delaySelect(h)!.value).toBe('2');
      await check(h);
      expect(delaySelect(h)!.value).toBe('2');
      await loadAndWait(h);
      expect(h.selected).toEqual([{ label: `${removed.designation}-2`, ejectionDelay: 2 }]);
    });
  });
});

describe('MotorBrowser — filters that persist where they cannot be seen (audit 2026-09-22)', () => {
  let h: Harness;
  afterEach(() => closeBrowser(h));

  const allFilters = (h: Harness) => Array.from(h.host.querySelectorAll('button'))
    .find((b) => /All filters/.test(b.textContent ?? ''))!;
  const stored = () => JSON.parse(localStorage.getItem(FILTERS_KEY)!) as Record<string, unknown>;

  it('counts a folded propellant chip and window on the "All filters" button, and clears them', () => {
    const sample = MOTOR_DB.find(m => fitsMount(29, m))!;
    const propellant = 'Folded test propellant';
    const added: MotorDbEntry[] = [
      { ...sample, motorId: 'folded-test-short', designation: 'FoldedTestShort', propInfo: propellant, burnTimeS: 1, availability: 'regular' },
      { ...sample, motorId: 'folded-test-long', designation: 'FoldedTestLong', propInfo: propellant, burnTimeS: 2, availability: 'OOP' },
      { ...sample, motorId: 'folded-test-other', designation: 'FoldedTestOther', propInfo: 'Other test propellant', burnTimeS: 1, availability: 'regular' },
    ];
    setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '', liveCount: MOTOR_DB.length + added.length,
      added, changed: [], removed: [], rejected: [] });
    onTestFinished(() => setCatalogueOverlay(null));
    h = openBrowser({ mountDiameterMm: 29, filters: { propellants: [propellant], burnMax: 1, showAll: false, includeOOP: true } });
    search(h, 'FoldedTest');
    expect(bodyRows(h)).toHaveLength(1);
    expect(rowFor(h, displayMotorManufacturer(sample), 'FoldedTestShort')).toBeDefined();
    expect(allFilters(h).textContent).toMatch(/All filters · 2 hidden/);
    const clear = h.host.querySelector<HTMLButtonElement>('button[aria-label="Clear the 2 hidden filters"]')!;
    clear.focus();
    click(clear);
    expect(allFilters(h).textContent).not.toMatch(/hidden/);
    expect(bodyRows(h)).toHaveLength(3);
    expect(stored()['propellants']).toEqual([]);
    expect(stored()['burnMax']).toBeNull();
    expect(stored()['includeOOP']).toBe(true);
    expect(clear.isConnected).toBe(false);
    expect(document.activeElement).toBe(allFilters(h));
  });

  it('returns focus to a maker chip when its all button disappears', () => {
    h = openBrowser({ mountDiameterMm: 29 });
    const group = h.host.querySelector('[aria-label="Manufacturers"]')!;
    const chip = group.querySelector<HTMLButtonElement>('button[aria-pressed]')!;
    click(chip);
    const all = [...group.querySelectorAll('button')].find(b => b.textContent === 'all')!;
    all.focus();
    click(all);
    expect(all.isConnected).toBe(false);
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(chip);
  });

  it('returns focus to the first range input when the range clear button disappears', () => {
    h = openBrowser({ mountDiameterMm: 29, filters: { showAll: true, burnMin: 1, impulseMax: 100 } });
    const first = h.host.querySelector<HTMLInputElement>('input[aria-label="Shortest burn time, seconds"]')!;
    const clear = [...first.closest('.motor-filter-row')!.querySelectorAll('button')].find(b => b.textContent?.trim() === 'clear')!;
    clear.focus();
    click(clear);
    expect(clear.isConnected).toBe(false);
    expect(stored()['impulseMax']).toBeNull();
    expect(document.activeElement).toBe(first);
    expect(first.value).toBe('');
  });

  it('shows no count while the row is open — the chips are on screen then', () => {
    h = openBrowser({ mountDiameterMm: 29, filters: { propellants: ['Blue Thunder'], showAll: true } });
    expect(allFilters(h).textContent).not.toMatch(/hidden/);
  });

  it('does not apply a maker chip this mount does not offer', () => {
    // Loki makes nothing that fits 18 mm, so its chip is not drawn here — and
    // must not filter the table down to "No motors match".
    h = openBrowser({ mountDiameterMm: 18, filters: { manufacturers: ['Loki'], impulse: ['M'] } });
    expect(h.host.textContent).not.toMatch(/No motors match/);
    expect(bodyRows(h).length).toBeGreaterThan(20);
    expect(stored()['manufacturers']).toEqual(['Loki']); // kept for a mount that offers it
  });

  it('an import clears every filter that would hide the motor it just added', async () => {
    h = openBrowser({ mountDiameterMm: 54, filters: {
      manufacturers: ['AeroTech'], impulse: ['H'], propellants: ['Blue Thunder'], impulseMax: 100, showAll: false,
    } });
    await importFiles(h, [{ name: 'k550.eng', text: ENG_K550 }]);
    expect(rowFor(h, 'AT (EX)', 'K550W')).toBeTruthy();
    expect(stored()).toMatchObject({ manufacturers: [], impulse: [], propellants: [], impulseMax: null });
  });
});

describe('MotorBrowser — the import buttons are keyboard-reachable (audit 2026-09-22)', () => {
  let h: Harness;
  afterEach(() => closeBrowser(h));

  it('keeps both file inputs in the Tab order, each with a name', () => {
    // Importing an .eng/.rse is the ONLY way to fly an EX motor; display:none
    // put both inputs out of reach of the keyboard.
    h = openBrowser({ mountDiameterMm: 29 });
    const inputs = Array.from(h.host.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    expect(inputs).toHaveLength(2);
    for (const input of inputs) {
      expect(input.style.display).not.toBe('none');
      expect(input.classList.contains('file-btn-input')).toBe(true);
      expect(input.tabIndex).not.toBe(-1);
      expect(input.getAttribute('aria-label')).toMatch(/Import/);
    }
  });
});

describe('MotorBrowser — filter chips say whether they are on (audit 2026-09-22)', () => {
  let h: Harness;
  afterEach(() => closeBrowser(h));

  const chip = (h: Harness, group: string, label: RegExp) =>
    Array.from(h.host.querySelectorAll<HTMLButtonElement>(`[role="group"][aria-label="${group}"] button`))
      .find((b) => label.test(b.textContent ?? ''))!;

  it('every chip is a toggle with aria-pressed, and an on chip carries a ✓ as well as its colour', () => {
    h = openBrowser({ mountDiameterMm: 29, filters: { impulse: ['G'] } });
    for (const g of ['Manufacturers', 'Diameter classes', 'Impulse classes']) {
      const chips = Array.from(h.host.querySelectorAll(`[role="group"][aria-label="${g}"] button.series-chip`));
      expect(chips.length, g).toBeGreaterThan(0);
      for (const c of chips) expect(['true', 'false']).toContain(c.getAttribute('aria-pressed'));
    }
    // The persisted G reads as pressed, with its ✓; H does not.
    expect(chip(h, 'Impulse classes', /^✓ G/).getAttribute('aria-pressed')).toBe('true');
    const hChip = chip(h, 'Impulse classes', /^H /);
    expect(hChip.getAttribute('aria-pressed')).toBe('false');
    click(hChip);
    expect(chip(h, 'Impulse classes', /H /).getAttribute('aria-pressed')).toBe('true');
    expect(chip(h, 'Impulse classes', /H /).textContent).toMatch(/^✓ H/);
    // The ✓ is for the eye only; the reader hears "pressed".
    expect(chip(h, 'Impulse classes', /H /).querySelector('[aria-hidden="true"]')!.textContent).toBe('✓ ');
  });
});

describe('MotorBrowser — load and import results reach a screen reader (audit 2026-09-22)', () => {
  let h: Harness;
  beforeEach(() => addNetworkMotor());
  afterEach(() => { vi.unstubAllGlobals(); closeBrowser(h); });

  it('has its status and alert regions in place before any message', () => {
    // A live region inserted with its text already in it is announced unreliably.
    // Catalogue check, zero-delay recovery (N003), then load/import feedback.
    h = openBrowser({ mountDiameterMm: 54 });
    const regions = h.host.querySelectorAll('.motor-browser > [role="status"], .motor-import-notes > [role="status"], .motor-import-notes > [role="alert"]');
    expect(Array.from(regions).map((r) => [r.getAttribute('role'), r.textContent]))
      .toEqual([['status', ''], ['status', ''], ['status', ''], ['status', ''], ['alert', '']]);
  });

  it('a shipped Estes G80 reports no sample data without a request', async () => {
    setCatalogueOverlay(null); // No newer check: the shipped absence is still authoritative.
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    h = openBrowser({ mountDiameterMm: 29, filters: { includeOOP: true } });
    search(h, 'G80');
    click(rowFor(h, 'Estes', 'G80')!);
    click(loadButton(h)!);
    for (let i = 0; i < 50 && !/No sample data/.test(h.host.textContent ?? ''); i++) await settle(10);
    expect(h.host.querySelector('.motor-import-notes > [role="alert"]')!.textContent).toMatch(/No sample data/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('a Load that fails offline lands in the alert region', async () => {
    // The overlay-only motor needs a download.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    h = openBrowser({ mountDiameterMm: 29, filters: { includeOOP: true } });
    search(h, 'G81NET');
    click(rowFor(h, 'Estes', 'G81NET')!);
    click(loadButton(h)!);
    for (let i = 0; i < 50 && !(h.host.querySelector('.motor-import-notes > [role="alert"]')!.textContent); i++) await settle(10);
    // Said in the app's words, not the browser's bare "Failed to fetch" (audit 2026-09-30).
    expect(h.host.querySelector('.motor-import-notes > [role="alert"]')!.textContent)
      .toMatch(/^thrustcurve\.org could not be reached for G81NET\. thrustcurve.org is not answering/);
    expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
    expect(h.selected).toEqual([]);
  });

  // Review of NOTES-1, finding 8: the import's Caution belonged to its
  // skipped file, which the failed Load's message replaced — a fetch error
  // with the previous motor intact is Information (D7 M01).
  it('a failed catalogue Load after a partial import does not keep the import’s Caution', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    h = openBrowser({ mountDiameterMm: 29, filters: { includeOOP: true } });
    await importFiles(h, [{ name: 'k550.eng', text: ENG_K550 }, { name: 'bad.eng', text: 'not a motor' }]);
    const notes = () => h.host.querySelector('.motor-import-notes')!;
    expect(notes().classList.contains('message-caution')).toBe(true);
    expect(notes().querySelector('[role="alert"]')!.textContent).toContain('Skipped 1 file');
    search(h, 'G81NET');
    click(rowFor(h, 'Estes', 'G81NET')!);
    click(loadButton(h)!);
    for (let i = 0; i < 50 && !/thrustcurve\.org/.test(notes().querySelector('[role="alert"]')!.textContent ?? ''); i++) await settle(10);
    expect(notes().querySelector('[role="alert"]')!.textContent).toMatch(/^thrustcurve\.org could not be reached for G81NET/);
    expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
    expect(notes().querySelector('[role="status"]')!.textContent).toMatch(/Imported 1 EX motor/);
    expect(notes().classList.contains('message-tier')).toBe(false);
    expect(notes().querySelector('.message-label')).toBeNull();
  });

  it('but a still-showing import notice that names a repair keeps its Caution through a failed Load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    h = openBrowser({ mountDiameterMm: 29, filters: { includeOOP: true } });
    await importFiles(h, [{ name: 'inches.rse', text: `<engine-database><engine-list>
      <engine mfg="Home" code="H99X" dia="29." len="200." initWt="300." propWt="150." delays="6" exitDia="0.5">
        <data><eng-data t="0" f="0"/><eng-data t="0.5" f="120"/><eng-data t="1.5" f="0"/></data>
      </engine></engine-list></engine-database>` }]);
    const notes = () => h.host.querySelector('.motor-import-notes')!;
    expect(notes().classList.contains('message-caution')).toBe(true);
    search(h, 'G81NET');
    click(rowFor(h, 'Estes', 'G81NET')!);
    click(loadButton(h)!);
    for (let i = 0; i < 50 && !/thrustcurve\.org/.test(notes().querySelector('[role="alert"]')!.textContent ?? ''); i++) await settle(10);
    expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
    expect(notes().querySelector('[role="status"]')!.textContent).toMatch(/H99X: its nozzle exit/);
    expect(notes().classList.contains('message-caution')).toBe(true);
  });

  it('an import result lands in the status region', async () => {
    h = openBrowser({ mountDiameterMm: 54 });
    await importFiles(h, [{ name: 'k550.eng', text: ENG_K550 }]);
    // Not the catalogue check's region, which sits first.
    expect(h.host.querySelector('.motor-import-notes > [role="status"]')!.textContent)
      .toMatch(/Imported 1 EX motor/);
  });
});

describe('MotorBrowser — the table is ONE tab stop, walked with the arrows (audit 2026-09-22)', () => {
  let h: Harness;
  afterEach(() => closeBrowser(h));

  const key = (el: Element, k: string) => act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
  const stops = (h: Harness) => bodyRows(h).filter((tr) => tr.tabIndex === 0);

  it('Dec21:BL-4 and Dec21:S3a-b10 announce settled results and keyboard picks in one status', () => {
    vi.useFakeTimers();
    try {
      h = openBrowser({ mountDiameterMm: 29 });
      const statuses = [...h.host.querySelectorAll('[role="status"]')];
      expect(statuses.every(region => !region.textContent?.includes('motors match'))).toBe(true);
      act(() => { vi.advanceTimersByTime(300); });
      const region = statuses.find(status => /motors match/.test(status.textContent ?? ''));
      expect.soft(region).toBeDefined();
      expect(region?.getAttribute('aria-atomic')).toBe('false');
      const rows = bodyRows(h);
      const simple = (tr: HTMLTableRowElement) => !tr.hasAttribute('aria-disabled') && tr.cells[0]?.childElementCount === 0;
      const adjacent = rows.findIndex((tr, i) => simple(tr) && rows[i + 1] && simple(rows[i + 1]!));
      expect(adjacent).toBeGreaterThanOrEqual(0);
      const first = rows[adjacent]!;
      const second = rows[adjacent + 1]!;
      const pickedName = (row: HTMLTableRowElement) => `${row.cells[1]!.textContent} ${row.cells[0]!.textContent?.trim()}`;
      act(() => first.focus());
      key(first, 'Enter');
      expect.soft(region?.textContent ?? '').toContain(`Selected motor: ${pickedName(first)}`);
      key(first, 'ArrowDown');
      expect(document.activeElement).toBe(second);
      expect.soft(region?.textContent ?? '').toContain(`Selected motor: ${pickedName(first)}`);
      key(second, 'Enter');
      expect(document.activeElement).toBe(second);
      expect.soft(first.getAttribute('aria-current')).toBeNull();
      expect.soft(second.getAttribute('aria-current')).toBe('true');
      expect.soft(region?.textContent ?? '').toContain(`Selected motor: ${pickedName(second)}`);

      const initial = region?.textContent;
      const query = first.cells[0]!.textContent!.trim();
      search(h, 'no-such-designation');
      act(() => { vi.advanceTimersByTime(200); });
      search(h, query);
      act(() => { vi.advanceTimersByTime(100); });
      expect(region?.textContent).toBe(initial);
      act(() => { vi.advanceTimersByTime(200); });
      expect.soft(region?.textContent ?? '').toMatch(/\d+ motors? match/);
      expect.soft(region?.textContent).not.toBe(initial);

      search(h, '');
      act(() => { vi.advanceTimersByTime(300); });
      expect(region?.textContent).toBe(initial);
      const chips = [...h.host.querySelectorAll<HTMLButtonElement>('[aria-label="Impulse classes"] button[aria-pressed]')];
      expect(chips.length).toBeGreaterThan(1);
      const chip = chips[0]!;
      const count = chip.querySelector('.motor-chip-count')!.textContent;
      act(() => chip.click());
      act(() => { vi.advanceTimersByTime(300); });
      expect(region?.textContent).toContain(`${count} ${count === '1' ? 'motor matches' : 'motors match'}`);
      expect(region?.textContent).not.toBe(initial);
      search(h, 'no-such-designation');
      act(() => { vi.advanceTimersByTime(300); });
      expect.soft(region?.textContent ?? '').toContain('No motors match these filters.');
      expect.soft(region?.textContent ?? '').toContain(`Selected motor: ${pickedName(second)}`);
    } finally { vi.useRealTimers(); }
  });

  it('makes exactly one row tabbable, where every row used to be', () => {
    // 29 mm offers hundreds of rows; each was a Tab press before Load.
    h = openBrowser({ mountDiameterMm: 29 });
    expect(bodyRows(h).length).toBeGreaterThan(100);
    expect(stops(h)).toEqual([bodyRows(h)[0]]);
    expect(bodyRows(h).slice(1).every((tr) => tr.tabIndex === -1)).toBe(true);
  });

  it('moves focus — and the tab stop — with ArrowDown/Up, Home and End, without picking', () => {
    h = openBrowser({ mountDiameterMm: 29 });
    const rows = bodyRows(h);
    act(() => rows[0]!.focus());
    key(rows[0]!, 'ArrowDown');
    expect(document.activeElement).toBe(bodyRows(h)[1]);
    expect(stops(h)).toEqual([bodyRows(h)[1]]);
    key(bodyRows(h)[1]!, 'End');
    expect(document.activeElement).toBe(bodyRows(h).at(-1));
    key(bodyRows(h).at(-1)!, 'ArrowDown'); // stays at the end
    expect(document.activeElement).toBe(bodyRows(h).at(-1));
    key(bodyRows(h).at(-1)!, 'Home');
    expect(document.activeElement).toBe(bodyRows(h)[0]);
    key(bodyRows(h)[0]!, 'ArrowUp'); // stays at the top
    expect(document.activeElement).toBe(bodyRows(h)[0]);
    expect(h.host.querySelector('.motor-row-picked')).toBeNull(); // passing over is not picking
  });

  it('still picks on Enter, and the picked row keeps the tab stop', () => {
    h = openBrowser({ mountDiameterMm: 18 });
    search(h, 'C6');
    const row = rowFor(h, 'Estes', 'C6')!;
    key(row, 'Enter');
    expect(h.host.querySelector('.motor-load-row')!.textContent).toMatch(/Estes C6/);
    expect(stops(h)).toEqual([rowFor(h, 'Estes', 'C6')]);
    // Dec21:S3b-9: the current row follows the pick independently of tab order.
    expect(h.host.querySelector('tbody tr[aria-current="true"]')).toBe(row);
  });
});

describe('MotorBrowser — two earlier fixes with no test until now (audit 2026-09-22)', () => {
  let h: Harness;
  beforeEach(() => addNetworkMotor());
  afterEach(() => { vi.unstubAllGlobals(); if (h.host.isConnected) closeBrowser(h); });

  it.each(['motor', 'delay'])('S3a-1 ignores a download after the %s choice changes', async change => {
    let answer: ((response: Response) => void) | undefined;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { answer = resolve; })));
    h = openBrowser({ mountDiameterMm: 29, filters: { includeOOP: true } });
    search(h, 'G81NET');
    click(rowFor(h, 'Estes', 'G81NET')!);
    click(loadButton(h)!);
    for (let i = 0; i < 300 && !answer; i++) await act(async () => { await new Promise(r => setTimeout(r, 10)); });
    expect(answer).toBeDefined();
    if (change === 'motor') {
      search(h, 'G');
      const other = bodyRows(h).find(row => row !== rowFor(h, 'Estes', 'G81NET'))!;
      click(other);
      expect(h.host.querySelector('.motor-row-picked')).toBe(other);
    }
    else {
      const select = h.host.querySelector<HTMLSelectElement>('.motor-load-row select')!;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'custom');
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    await act(async () => {
      answer!({ ok: true, status: 200,
        json: async () => ({ results: [{ motorId: 'overlay-network-g81', format: 'RASP', source: 'cert', samples: [{ time: 0.1, thrust: 80 }, { time: 1.5, thrust: 0 }] }] }),
      } as Response);
      await new Promise(r => setTimeout(r, 50));
    });
    expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
    expect(h.selected).toEqual([]);
  });

  it('a Load still downloading when the dialog closes never loads the motor', async () => {
    // The overlay-only motor waits on the network. The
    // answer arrives AFTER the dialog is gone, and ignores the abort — the case
    // the post-fetch `signal.aborted` check exists for.
    let answered = false;
    const spy = vi.fn(() => new Promise((resolve) => setTimeout(() => {
      answered = true;
      resolve({
        ok: true, status: 200,
        json: async () => ({ results: [{ motorId: 'overlay-network-g81', format: 'RASP', source: 'cert', samples: [{ time: 0.1, thrust: 80 }, { time: 1.5, thrust: 0 }] }] }),
      } as unknown as Response);
    }, 30)));
    vi.stubGlobal('fetch', spy);
    h = openBrowser({ mountDiameterMm: 29, filters: { includeOOP: true } });
    search(h, 'G81NET');
    click(rowFor(h, 'Estes', 'G81NET')!);
    click(loadButton(h)!);
    closeBrowser(h);
    // Wait out the whole download (the bundle lookup comes first), then some.
    for (let i = 0; i < 300 && !answered; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(answered).toBe(true);
    expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
    expect(h.selected).toEqual([]);
  });

  it('keeps the explicit Close control available during a pending load', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    const onClose = vi.fn(() => closeBrowser(h));
    h = openBrowser({ mountDiameterMm: 29, filters: { includeOOP: true }, onClose });
    search(h, 'G81NET');
    click(rowFor(h, 'Estes', 'G81NET')!);
    click(loadButton(h)!);
    const close = h.host.querySelector<HTMLButtonElement>('[aria-label="Close motor browser"]')!;
    expect(loadButton(h)!.disabled).toBe(true);
    expect(close.disabled).toBe(false);
    click(close);
    expect(onClose).toHaveBeenCalledOnce();
    expect(h.host.isConnected).toBe(false);
    expect(h.selected).toEqual([]);
  });

  it('Close cancels a pending load even when the host keeps the browser mounted', async () => {
    // The answer ignores the abort and arrives after Close; only the aborted
    // load signal keeps it out of the design while the component stays mounted.
    let answered = false;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => setTimeout(() => {
      answered = true;
      resolve({
        ok: true, status: 200,
        json: async () => ({ results: [{ motorId: 'overlay-network-g81', format: 'RASP', source: 'cert', samples: [{ time: 0.1, thrust: 80 }, { time: 1.5, thrust: 0 }] }] }),
      } as unknown as Response);
    }, 30))));
    const onClose = vi.fn();
    h = openBrowser({ mountDiameterMm: 29, filters: { includeOOP: true }, onClose });
    search(h, 'G81NET');
    click(rowFor(h, 'Estes', 'G81NET')!);
    click(loadButton(h)!);
    click(h.host.querySelector<HTMLButtonElement>('[aria-label="Close motor browser"]')!);
    for (let i = 0; i < 300 && !answered; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(answered).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
    expect(h.selected).toEqual([]);
  });

  it('keeps all four bound inputs inside the existing inline width rule', () => {
    h = openBrowser({ mountDiameterMm: 29, filters: { showAll: true } });
    const inputs = h.host.querySelectorAll('input[aria-label$="seconds"], input[aria-label$="newton-seconds"]');
    expect(inputs).toHaveLength(4);
    for (const input of inputs) {
      const wrapper = input.closest<HTMLElement>('.inline-numfield');
      expect(wrapper).not.toBeNull();
      expect(wrapper?.style.width).toBe('74px');
      expect(input.parentElement?.classList.contains('numfield')).toBe(true);
    }
    const styles = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8');
    expect(styles).toMatch(/\.inline-numfield \.numfield input\s*\{\s*width: 100%;\s*box-sizing: border-box;/);
  });

  it('W4-r30 keeps each min-to-max range together in a separate flex item', () => {
    h = openBrowser({ mountDiameterMm: 29, filters: { showAll: true } });
    const ranges = [...h.host.querySelectorAll('.motor-filter-row > .motor-filter-range')];
    expect(ranges.map(range => ({
      caption: range.querySelector('.motor-chip-caption')?.textContent,
      separator: range.querySelector('.motor-db-meta')?.textContent,
      bounds: [...range.querySelectorAll('input')].map(input => input.getAttribute('aria-label')),
    }))).toEqual([
      { caption: 'Burn (s)', separator: 'to', bounds: ['Shortest burn time, seconds', 'Longest burn time, seconds'] },
      { caption: 'Impulse (Ns)', separator: 'to', bounds: ['Smallest total impulse, newton-seconds', 'Largest total impulse, newton-seconds'] },
    ]);
    const styles = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8');
    const rangeRule = /\.motor-filter-range\s*\{([^}]+)\}/.exec(styles)?.[1];
    expect(rangeRule).toMatch(/(?:^|;)\s*display:\s*flex\s*;/);
    expect(rangeRule).toMatch(/(?:^|;)\s*flex-wrap:\s*nowrap\s*;/);
  });

  it.each([
    ['Shortest burn time, seconds', 'burnMin'], ['Longest burn time, seconds', 'burnMax'],
    ['Smallest total impulse, newton-seconds', 'impulseMin'], ['Largest total impulse, newton-seconds', 'impulseMax'],
  ])('accepts comma decimals and preserves the last valid %s bound', (label, key) => {
    h = openBrowser({ mountDiameterMm: 29, filters: { showAll: true } });
    const input = h.host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    act(() => input.focus());
    typeInto(input, '1,5');
    expect(JSON.parse(localStorage.getItem(FILTERS_KEY)!)[key]).toBe(1.5);
    typeInto(input, '-5');
    expect(JSON.parse(localStorage.getItem(FILTERS_KEY)!)[key]).toBe(1.5);
    typeInto(input, '');
    expect(JSON.parse(localStorage.getItem(FILTERS_KEY)!)[key]).toBeNull();
  });
  it('a negative or partial window bound is not persisted as a bound no motor meets', () => {
    h = openBrowser({ mountDiameterMm: 29, filters: { showAll: true, burnMax: null, impulseMin: null } });
    const before = bodyRows(h).length;
    typeInto(h.host.querySelector<HTMLInputElement>('input[aria-label="Longest burn time, seconds"]')!, '-5');
    typeInto(h.host.querySelector<HTMLInputElement>('input[aria-label="Smallest total impulse, newton-seconds"]')!, '1e');
    const stored = JSON.parse(localStorage.getItem(FILTERS_KEY)!) as Record<string, unknown>;
    expect(stored['burnMax']).toBeNull();
    expect(stored['impulseMin']).toBeNull();
    expect(bodyRows(h).length).toBe(before);
    expect(h.host.textContent).not.toMatch(/No motors match/);
  });
});

describe('MotorBrowser — the OOP badge marks out-of-production motors only', () => {
  let h: Harness;
  afterEach(() => closeBrowser(h));

  it('an occasionally produced motor carries no OOP badge; an out-of-production one does', () => {
    // thrustcurve.org's availability has three values. 'occasional' (27 motors,
    // Jambol's line and Ultra's) means produced intermittently, not gone — the
    // app's own isAvailable says so — but the badge tested `!== 'regular'` and
    // labelled all 27 OOP (glossary review, 2026-09-24).
    h = openBrowser({ mountDiameterMm: 11, filters: { includeOOP: true } });
    search(h, 'A2');
    const badge = (tr: HTMLTableRowElement | undefined) => tr?.cells[0]?.querySelector('.motor-oop') ?? null;
    const jambol = rowFor(h, 'Jambol', 'A2');
    const apogee = rowFor(h, 'Apogee', 'A2');
    expect(jambol).toBeDefined();
    expect(apogee).toBeDefined();
    expect(badge(jambol)).toBeNull();
    expect(badge(apogee)?.textContent).toBe('OOP');
  });
});


describe('per-mount length flag and opt-in hiding', () => {
  it('round 3 keeps only-fit filtering enabled when an imported EX fits within browser slack', async () => {
    const h = openBrowser({ mountDiameterMm: 24, maxMotorLengthM: 0.07 - 5e-10, filters: { fitsOnly: true } });
    try {
      await importFiles(h, [{ name: 'length-slack.eng', text: 'Round3Slack 24 70 5 0.01 0.02 Test\n0 0\n0.1 20\n1 0\n' }]);
      const fits = [...h.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
        .find(el => el.parentElement?.textContent?.includes('only motors that fit'))!;
      expect(fits.checked).toBe(true);
      expect(bodyRows(h).some(r => r.textContent?.includes('Round3Slack'))).toBe(true);
    } finally { closeBrowser(h); }
  });
  it('round 3 uses browser filter slack for row and selected-motor length warnings', () => {
    const motor = MOTOR_DB.find(m => m.diameter === 24 && m.availability !== 'OOP' && m.length > 0)!;
    const h = openBrowser({ mountDiameterMm: 24, maxMotorLengthM: motor.length / 1000 - 5e-10,
      filters: { text: motor.designation, includeOOP: true } });
    try {
      search(h, motor.designation);
      const row = bodyRows(h).find(r => r.cells[0]?.textContent?.includes(motor.designation))!;
      expect(row).toBeDefined();
      expect(row.textContent).not.toContain('⚠');
      click(row);
      expect(h.host.textContent).not.toContain('exceeds max motor length');
    } finally { closeBrowser(h); }
  });
  it('keeps a flagged motor loadable, hides it on request, and updates when the mount limit changes', () => {
    const h = openBrowser({ mountDiameterMm: 24, maxMotorLengthM: 0 });
    try {
      const row = bodyRows(h)[0]!;
      expect(row.textContent).toContain('⚠');
      click(row);
      expect(loadButton(h)?.disabled).toBe(false);
      const fits = Array.from(h.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
        .find((el) => el.parentElement?.textContent?.includes('only motors that fit'))!;
      click(fits);
      expect(bodyRows(h).filter((r) => r.cells.length > 1)).toHaveLength(0);
      act(() => h.root.render(<PrefsProvider><MotorBrowser mountDiameterMm={24} maxMotorLengthM={0.6}
        onSelect={() => {}} onClose={() => {}} /></PrefsProvider>));
      expect(bodyRows(h).filter((r) => r.cells.length > 1).length).toBeGreaterThan(0);
      expect(bodyRows(h).some((r) => r.textContent?.includes('⚠'))).toBe(false);
    } finally { closeBrowser(h); }
  });
});

describe('the "only motors that fit" tooltip', () => {
  it('sends a mount with no limit to Design, where the limit is set (CFG-3 review, finding 3)', () => {
    const h = openBrowser({ mountDiameterMm: 24, maxMotorLengthM: null });
    try {
      const label = Array.from(h.host.querySelectorAll('label'))
        .find((el) => el.textContent?.includes('only motors that fit'))!;
      const title = label.getAttribute('title')!;
      expect(title).toContain('Set one on the mount in Design');
      expect(title).toContain('set on Design ▸');
      expect(title).not.toContain('on its motor card in Motors & Configuration');
    } finally { closeBrowser(h); }
  });
});

describe('MotorBrowser designation labels', () => {
  it.each([
    ['F67C', 'F67-9C', 'F67C (Custom simulation, 8 s)', 'F67C (Custom simulation, plugged)'],
    ['F67W', 'F67-9W', 'F67W (Custom simulation, 8 s)', 'F67W (Custom simulation, plugged)'],
  ] as const)('loads %s with its propellant letter and selected delay', async (designation, selected, manual, noCharge) => {
    const fetch = forbidNetwork();
    // Dec21:S5a-g3: own the pair that exercises the label and the selected delay.
    const motor = { ...labelMotor(designation, 'AeroTech', `picker-${designation}`), diameter: 29, delays: '4,6,9' };
    const removed = MOTOR_DB.filter(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === designation).map(m => m.motorId);
    setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '', liveCount: MOTOR_DB.length + 1 - removed.length,
      added: [motor], changed: [], removed, rejected: [] });
    const curve = vi.spyOn(thrustcurve, 'fetchMotorSpec').mockImplementation(async (row, delay) =>
      ({ ...testMotor(false, delay).spec, designation: row.designation }));
    onTestFinished(() => { curve.mockRestore(); });
    const h = openBrowser({ mountDiameterMm: 29 });
    onTestFinished(() => closeBrowser(h));
    search(h, designation);
    await settle(100);
    click(rowFor(h, 'AeroTech', designation)!);
    act(() => {
      delaySelect(h)!.value = '9';
      delaySelect(h)!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    click(loadButton(h)!);
    for (let i = 0; i < 30 && !h.selected.length; i++) await settle(10);
    expect(h.selected).toEqual([{ label: selected, ejectionDelay: 9 }]);
    expect(h.specs[0]!.designation).toBe(designation);
    expect(fetch).not.toHaveBeenCalled();
    const edited = withDelay(h.motors[0]!, 8);
    const auto = withAuto(edited, true);
    const plugged = withPlugged(auto, true);
    expect([edited.label, auto.label, plugged.label])
      .toEqual([manual, designation + ' (auto delay)', noCharge]);
    expect([edited.meta.label, auto.meta.label, plugged.meta.label])
      .toEqual([edited.label, auto.label, plugged.label]);
  });
});

it('lists fixed F25 variants by purchase name and leaves a Custom simulation choice', async () => {
  const row = { ...labelMotor('F25W', 'AeroTech', 'picker-f25'), delays: '4,6,7,9', delayAdjustable: false };
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '', liveCount: 1,
    added: [row], changed: [], removed: MOTOR_DB.filter(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === row.designation).map(m => m.motorId), rejected: [] });
  const h = openBrowser({ mountDiameterMm: 29 });
  onTestFinished(() => closeBrowser(h));
  search(h, 'F25W');
  await settle(100);
  click(rowFor(h, 'AeroTech', 'F25W')!);
  expect(Array.from(delaySelect(h)!.options, option => [option.value, option.textContent?.trim()])).toEqual([
    ['auto', 'Auto (optimal)'], ['4', 'F25-4W'], ['6', 'F25-6W'], ['9', 'F25-9W'],
    ['Infinity', 'Custom (plugged)'], ['custom', 'Custom (simulation)…'],
  ]);
  act(() => {
    delaySelect(h)!.value = 'custom';
    delaySelect(h)!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(h.host.querySelector('input[aria-label="Custom delay (s)"]')).not.toBeNull();
});

it.each([
  ['E15W', '4,6,7,8,10', '7', 'E15-7W', true],
  ['HP-I65W', 'P', 'Infinity', 'I65W-PS', false],
] as const)('shows the verified fresh pick and Auto eligibility for %s', async (designation, delays, value, name, auto) => {
  const row = { ...labelMotor(designation, 'AeroTech', 'default-picker'), delays };
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '', liveCount: 1,
    added: [row], changed: [], removed: MOTOR_DB.filter(m => ['E15W', 'HP-I65W', 'I65W'].includes(m.designation))
      .map(m => m.motorId), rejected: [] });
  const h = openBrowser({ mountDiameterMm: 29 });
  onTestFinished(() => closeBrowser(h));
  search(h, designation);
  await settle(100);
  click(rowFor(h, 'AeroTech', designation.replace(/^HP-/, ''))!);
  const select = delaySelect(h)!;
  expect(select.value).toBe(value);
  expect(select.selectedOptions[0]?.textContent).toBe(name);
  expect(Array.from(select.options).some(option => option.value === 'auto')).toBe(auto);
  if (designation === 'E15W') expect(h.host.textContent).toContain('uses 7 s, the longest verified delay sold');
});

it('offers only the plugged setting for an AeroTech E6-RCT glider reload', async () => {
  const motor = { ...labelMotor('E6-RCT', 'AeroTech'), delays: 'P', type: 'reload' as const };
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '', liveCount: 1, added: [motor], changed: [],
    removed: MOTOR_DB.filter(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === motor.designation).map(m => m.motorId), rejected: [] });
  const h = openBrowser({ mountDiameterMm: motor.diameter });
  onTestFinished(() => closeBrowser(h));
  search(h, motor.designation);
  await settle(100);
  click(rowFor(h, motor.manufacturerAbbrev, motor.designation)!);
  expect(Array.from(delaySelect(h)!.options, option => [option.value, option.textContent])).toEqual([['Infinity', 'E6-RCT']]);
});

it('labels an out-of-range browser edit Custom simulation and loads the typed seconds', async () => {
  const motor = { ...labelMotor('H128W', 'AeroTech', 'picker-rms'), diameter: 29,
    delays: '2,4,6,8,10,16', type: 'reload' as const };
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '', liveCount: 1, added: [motor], changed: [],
    removed: MOTOR_DB.filter(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === motor.designation).map(m => m.motorId), rejected: [] });
  const fetchSpec = vi.spyOn(thrustcurve, 'fetchMotorSpec').mockImplementation(async (m, ejectionDelay) =>
    ({ ...testMotor().spec, designation: m.designation, ejectionDelay }));
  onTestFinished(() => fetchSpec.mockRestore());
  const h = openBrowser({ mountDiameterMm: motor.diameter });
  onTestFinished(() => closeBrowser(h));
  search(h, motor.designation);
  await settle(100);
  click(rowFor(h, motor.manufacturerAbbrev, motor.designation)!);
  const select = delaySelect(h)!;
  expect(select.value).toBe('14');
  expect(Array.from(select.options, option => option.value)).toEqual(['auto', '4', '6', '8', '10', '14', 'Infinity', 'custom']);
  act(() => { select.value = 'custom'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(select.selectedOptions[0]?.textContent).toContain('Custom (simulation)');
  const field = h.host.querySelector<HTMLInputElement>('input[aria-label="Custom delay (s)"]')!;
  act(() => field.focus());
  typeInto(field, '3');
  click(loadButton(h)!);
  await settle(20);
  expect(h.selected).toEqual([{ label: expect.stringContaining('Custom (simulation), 3 s'), ejectionDelay: 3 }]);
});
