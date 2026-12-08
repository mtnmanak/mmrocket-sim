// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './App.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { MOTOR_DB, MOTOR_DB_DATE, getCatalogueOverlay, setCatalogueOverlay } from './services/motorDb.js';
import { checkForCatalogueUpdates, discardCatalogueOverlay, RECHECK_MIN_MS } from './services/catalogueOverlay.js';
import { resetCatalogueAutoCheckForTests, startCatalogueAutoCheck } from './services/catalogueAutoCheck.js';
import { CATALOGUE_BASE } from './services/catalogueClient.js';
import { catalogueFetch, daysAfter, manifestOf, publication } from './services/catalogueFixture.testSupport.js';
import * as thrustcurve from './services/thrustcurve.js';
import type { SessionState } from './services/session.js';

/**
 * The automatic catalogue check beside the running App (row 110, part C):
 * App's tests never start it (main.tsx does), it never holds up the first
 * render or a flight, and a result that changes a motor loaded in the design
 * says so once in the message strip.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom has no canvas, and a Launch lands on the Results tab's uPlot charts.
const ctx2d = new Proxy({}, { get: (_t, prop) => (prop === 'measureText' ? () => ({ width: 0 }) : () => undefined) });
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;

const SESSION_KEY = 'online-openrocket.session.v1';
const RUNS_KEY = 'online-openrocket.sim-runs.v1';
const C6 = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Estes' && m.designation === 'C6')!;
let mounted: { root: Root; host: HTMLElement }[] = [];
const settle = async (ms = 0) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); };
async function waitFor(pred: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await settle(50);
  }
}
async function mountApp(): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  await act(async () => { root.render(<PrefsProvider><App /></PrefsProvider>); });
  return host;
}
const session = () => JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as SessionState | null;
const starterStored = () => Object.keys(session()?.mountMotors ?? {}).length > 0;
const runs = () => (JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as unknown[]).length;
const notice = () => document.querySelector('.notice-bar')?.textContent ?? '';

/** Every request App made, by URL; a fetch that fails as offline for anything but the catalogue. */
let seen: string[] = [];
const stubFetch = (catalogue: typeof fetch | null) => vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  seen.push(String(input));
  if (catalogue && String(input).startsWith(CATALOGUE_BASE)) return catalogue(input, init);
  throw new TypeError('offline (test)');
}));
const catalogueRequests = () => seen.filter(u => u.startsWith(CATALOGUE_BASE));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('online-openrocket.workspace.v1', 'design');
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  setCatalogueOverlay(null);
  resetCatalogueAutoCheckForTests();
  seen = [];
});
afterEach(async () => {
  window.dispatchEvent(new Event('pagehide'));
  for (const { root, host } of mounted) { await act(async () => { root.unmount(); }); host.remove(); }
  mounted = [];
  discardCatalogueOverlay();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('App makes no catalogue request under the default test setup; the started check makes exactly one manifest request', async () => {
  const pub = await publication(`${daysAfter(MOTOR_DB_DATE, 2)}.2`, MOTOR_DB);
  stubFetch(catalogueFetch(manifestOf(pub), [pub]));
  await mountApp();
  await waitFor(starterStored, 'the starter motor');
  await settle(100);
  expect(catalogueRequests()).toEqual([]);
  // Positive control: the same App, with the check started as main.tsx starts it.
  expect(await startCatalogueAutoCheck()).toBe('checked');
  expect(catalogueRequests().filter(u => u.endsWith('manifest.json'))).toHaveLength(1);
}, 30_000);

it('never blocks startup: with the manifest held, the first render commits and a flight completes', async () => {
  let answered = false;
  stubFetch(() => new Promise<Response>(() => { /* the manifest never answers */ }));
  const outcome = startCatalogueAutoCheck().then((o) => { answered = true; return o; });
  const host = await mountApp();
  expect(host.querySelector('.workspace-tabs')).not.toBeNull();
  await waitFor(starterStored, 'the starter motor');
  await act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Launch')!.click();
  });
  await waitFor(() => runs() === 1, 'the flight to be saved');
  expect(catalogueRequests()).toEqual([`${CATALOGUE_BASE}manifest.json`]);
  expect(answered).toBe(false);
  void outcome;
}, 30_000);

it('an automatic result shows once, leaves flight data as it was, and clears on a re-pick of the same curve', async () => {
  const changed = { ...C6, totImpulseNs: C6.totImpulseNs + 0.5 };
  const pub = await publication(`${daysAfter(MOTOR_DB_DATE, 2)}.2`, MOTOR_DB.map(m => m.motorId === C6.motorId ? changed : m));
  stubFetch(catalogueFetch(manifestOf(pub), [pub]));
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor');
  const before = Object.values(session()!.mountMotors!)[0]!;
  expect(before.meta.motorId).toBe(C6.motorId);
  expect(notice()).not.toMatch(/In this design/);
  expect(await startCatalogueAutoCheck()).toBe('checked');
  await waitFor(() => /In this design/.test(notice()), 'the notice');
  expect(document.querySelectorAll('.notice-bar').length).toBe(1);
  expect(notice()).toContain('In this design: Estes C6 (totImpulseNs) — pick the motor again to fly the new figures.');
  expect(getCatalogueOverlay()?.changed.map(c => c.motorId)).toEqual([C6.motorId]);
  // The installed change does not alter the loaded motor's flight data: the
  // spec a Launch flies is the one loaded before the check.
  await settle(500);
  const after = Object.values(session()!.mountMotors!)[0]!;
  expect(after.spec).toEqual(before.spec);

  vi.spyOn(thrustcurve, 'fetchMotorSpec').mockImplementation(async (_motor, ejectionDelay) => ({ ...before.spec, ejectionDelay }));
  await act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Motors & Configuration')!.click();
  });
  const plugged = [...host.querySelectorAll('label')].find(l => l.textContent?.trim() === 'plugged')!
    .querySelector<HTMLInputElement>('input')!;
  await act(async () => { plugged.click(); });
  expect(plugged.checked).toBe(true);
  expect(notice()).toContain('In this design');
  const quickPicks = [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
  await act(async () => {
    quickPicks.value = 'Estes C6-5';
    quickPicks.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await waitFor(() => !quickPicks.disabled && !plugged.checked, 'the same curve to be picked again');
  expect(notice()).not.toContain('In this design');
}, 30_000);

// The notice is derived from what is loaded: a Discard of the fetched catalogue takes it away
// (Gemini review of 28 Oct, verified; a re-pick, new design or open replaces the spec the same way).
it('a Discard of the fetched catalogue takes the automatic result\'s notice away', async () => {
  const changed = { ...C6, totImpulseNs: C6.totImpulseNs + 0.5 };
  const pub = await publication(`${daysAfter(MOTOR_DB_DATE, 2)}.2`, MOTOR_DB.map(m => m.motorId === C6.motorId ? changed : m));
  stubFetch(catalogueFetch(manifestOf(pub), [pub]));
  await mountApp();
  await waitFor(starterStored, 'the starter motor');
  expect(await startCatalogueAutoCheck()).toBe('checked');
  await waitFor(() => /In this design/.test(notice()), 'the notice');
  await act(async () => { discardCatalogueOverlay(); });
  await waitFor(() => !/In this design/.test(notice()), 'the notice to go');
}, 30_000);

it('a new design\'s starter motor retires the replaced design\'s catalogue notice', async () => {
  const changed = { ...C6, totImpulseNs: C6.totImpulseNs + 0.5 };
  const pub = await publication(`${daysAfter(MOTOR_DB_DATE, 2)}.2`, MOTOR_DB.map(m => m.motorId === C6.motorId ? changed : m));
  stubFetch(catalogueFetch(manifestOf(pub), [pub]));
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor');
  expect(await startCatalogueAutoCheck()).toBe('checked');
  await waitFor(() => /In this design/.test(notice()), 'the notice');
  await act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '✕ New')!.click();
  });
  const confirm = host.querySelector('[aria-label="Start a new design"]');
  if (confirm) {
    await act(async () => {
      [...confirm.querySelectorAll('button')].find(b => /start|new/i.test(b.textContent ?? '') && !/cancel/i.test(b.textContent ?? ''))!.click();
    });
  }
  await waitFor(starterStored, 'the new design\'s starter motor');
  await settle(500);
  expect(notice()).not.toMatch(/In this design/);
}, 30_000);

it('an automatic result that changes no loaded motor shows nothing; the button\'s result never reaches the strip', async () => {
  const other = MOTOR_DB.find(m => m.motorId !== C6.motorId && m.manufacturerAbbrev === 'AeroTech')!;
  const pub = await publication(`${daysAfter(MOTOR_DB_DATE, 2)}.2`, MOTOR_DB.map(m => m.motorId === other.motorId ? { ...m, totImpulseNs: m.totImpulseNs + 1 } : m));
  stubFetch(catalogueFetch(manifestOf(pub), [pub]));
  await mountApp();
  await waitFor(starterStored, 'the starter motor');
  expect(await startCatalogueAutoCheck()).toBe('checked');
  await settle(200);
  expect(getCatalogueOverlay()?.changed).toHaveLength(1);
  expect(notice()).not.toMatch(/In this design/);
  // A button check that does change the loaded C6: still nothing in the strip.
  const pub2 = await publication(`${daysAfter(MOTOR_DB_DATE, 2)}.3`, MOTOR_DB.map(m => m.motorId === C6.motorId ? { ...m, totImpulseNs: m.totImpulseNs + 1 } : m));
  await act(async () => { await checkForCatalogueUpdates({ force: true, fetchImpl: catalogueFetch(manifestOf(pub2), [pub2]) }); });
  await settle(200);
  expect(getCatalogueOverlay()?.changed.map(c => c.motorId)).toEqual([C6.motorId]);
  expect(notice()).not.toMatch(/In this design/);
}, 30_000);

it('S7d-b7 r3 keeps a catalogue correction through configuration copies and delay edits until a re-pick', async () => {
  const changed = { ...C6, totalWeightG: C6.totalWeightG! + 1 };
  // A curve that uses the row's masses makes the re-pick observable regardless
  // of whether the currently shipped C6 curve has its own masses.
  const fetchSpec = thrustcurve.fetchMotorSpec;
  vi.spyOn(thrustcurve, 'fetchMotorSpec').mockImplementation((motor, delay, signal, opts) =>
    motor.motorId === C6.motorId ? Promise.resolve({
      designation: motor.designation, diameter: motor.diameter / 1000, length: motor.length / 1000,
      cgX: motor.length / 2000, ejectionDelay: delay,
      times: [0, 0.5, 1], thrusts: [0, 12, 0],
      masses: [0, 0.5, 1].map(burned => (motor.totalWeightG! - burned * motor.propWeightG!) / 1000),
    }) : fetchSpec(motor, delay, signal, opts));
  const date = daysAfter(MOTOR_DB_DATE, 2);
  const intermediate = await publication(`${date}.2`, MOTOR_DB.map(m => m === C6 ? changed : m));
  await checkForCatalogueUpdates({ force: true, now: () => Date.now() - RECHECK_MIN_MS - 1,
    fetchImpl: catalogueFetch(manifestOf(intermediate), [intermediate]) });
  expect(getCatalogueOverlay()?.changed.map(c => c.after)).toEqual([changed]);
  const restored = await publication(`${date}.3`, MOTOR_DB);
  const restoringFetch = catalogueFetch(manifestOf(restored, [intermediate]), [intermediate, restored]);
  stubFetch(restoringFetch);
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor');
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!;
  await act(async () => { button('Motors & Configuration').click(); });
  const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
  const quickPicks = [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
  const select = async (control: HTMLSelectElement, value: string) => {
    await act(async () => { control.value = value; control.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  const create = async () => {
    await act(async () => { button('+ New from loaded motors').click(); });
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    return chooser.value;
  };
  const loaded = () => {
    window.dispatchEvent(new Event('pagehide'));
    return Object.values(session()?.mountMotors ?? {})[0];
  };

  await select(quickPicks, 'Estes B6-4');
  await waitFor(() => loaded()?.spec.designation === 'B6' && !chooser.disabled, 'the unaffected motor');
  const configB = await create();
  await select(quickPicks, 'Estes C6-5');
  await waitFor(() => loaded()?.meta.motorId === C6.motorId && !chooser.disabled, 'the intermediate-catalogue motor');
  const configA = await create();
  const intermediateSpec = loaded()!.spec;
  await select(chooser, configB);
  expect(loaded()?.spec.designation).toBe('B6');

  await act(async () => { expect(await startCatalogueAutoCheck()).toBe('checked'); });
  expect(getCatalogueOverlay()?.changed).toEqual([]);
  expect(notice()).not.toContain('In this design');
  await select(chooser, configA);
  expect(loaded()?.spec).toEqual(intermediateSpec);
  const repick = 'In this design: Estes C6 (totalWeightG) — pick the motor again to fly the new figures.';
  expect(notice()).toContain(repick);
  await act(async () => {
    const same = await checkForCatalogueUpdates({ force: true, fetchImpl: restoringFetch });
    expect(same.changedThisCheck).toEqual([]);
  });
  expect(notice()).toContain(repick);

  await act(async () => { button('Duplicate').click(); });
  const duplicate = chooser.value;
  expect(duplicate).not.toBe(configA);
  await select(chooser, configB);
  await select(chooser, duplicate);
  expect(loaded()?.spec).toEqual(intermediateSpec);
  expect.soft(notice(), 'after switching back to the duplicate').toContain(repick);

  await select(chooser, configA);
  const delay = host.querySelector<HTMLInputElement>('input[id^="ejection-delay-"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(delay, '8');
    delay.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(loaded()?.spec).toEqual({ ...intermediateSpec, ejectionDelay: 8 });
  expect.soft(notice(), 'after typing a delay').toContain(repick);

  await select(chooser, duplicate);
  const plugged = [...host.querySelectorAll('label')].find(l => l.textContent?.trim() === 'plugged')!
    .querySelector<HTMLInputElement>('input')!;
  await act(async () => { plugged.click(); });
  expect(plugged.checked).toBe(true);
  expect(loaded()?.spec.masses).toEqual(intermediateSpec.masses);
  expect.soft(notice(), 'after plugging the motor').toContain(repick);

  await select(quickPicks, 'Estes C6-5');
  await waitFor(() => loaded()?.spec.masses[0] === C6.totalWeightG! / 1000 && !chooser.disabled, 'the refreshed motor');
  expect(loaded()?.meta.motorId).toBe(C6.motorId);
  expect(notice()).not.toContain('In this design');
  await select(chooser, configA);
  expect.soft(notice(), 'when another configuration still has the old curve').toContain(repick);
  await select(quickPicks, 'Estes B6-4');
  await waitFor(() => loaded()?.spec.designation === 'B6' && !chooser.disabled, 'the replacement motor');
  expect(notice()).not.toContain('In this design');
}, 30_000);
