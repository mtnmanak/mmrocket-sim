// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './App.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { MOTOR_DB, MOTOR_DB_DATE, getCatalogue, getCatalogueOverlay, setCatalogueOverlay } from './services/motorDb.js';
import { checkForCatalogueUpdates, discardCatalogueOverlay, RECHECK_MIN_MS } from './services/catalogueOverlay.js';
import { resetCatalogueAutoCheckForTests, startCatalogueAutoCheck, subscribeCatalogueCheckResult } from './services/catalogueAutoCheck.js';
import { CATALOGUE_BASE } from './services/catalogueClient.js';
import { catalogueFetch, daysAfter, manifestOf, publication } from './services/catalogueFixture.testSupport.js';
import * as thrustcurve from './services/thrustcurve.js';
import type { SessionState } from './services/session.js';
import { MOTOR_PICKER_LABEL } from './services/motorPickerLabel.js';
import * as designFile from './services/designFile.js';
import { defaultTree, motorMounts } from './tree/treeModel.js';
import { DEFAULT_CONDITIONS } from './services/launchConditions.js';
import { mountMotorFromDb } from './services/motorMatch.js';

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
  for (const { root, host } of mounted) { await act(async () => { root.unmount(); }); host.remove(); }
  mounted = [];
  flushTestAutosave();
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

it('the choice to fly the file as it is keeps a catalogue notice of the same motor', async () => {
  const row = await (async () => {
    for (const m of MOTOR_DB.filter(m => m.diameter === 18)) {
      const spec = await thrustcurve.fetchMotorSpec(m, 5, undefined, { cacheOnly: true }).catch(() => null);
      if (spec?.curveScale) return { m, spec };
    }
    throw new Error('no scaled 18 mm motor in the shipped data');
  })();
  const changed = { ...row.m, burnTimeS: row.m.burnTimeS + 0.1 };
  const pub = await publication(`${daysAfter(MOTOR_DB_DATE, 2)}.2`, MOTOR_DB.map(m => m.motorId === row.m.motorId ? changed : m));
  stubFetch(catalogueFetch(manifestOf(pub), [pub]));
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS,
    mountMotors: { [id]: mountMotorFromDb(row.m, row.spec, 5, { event: 'automatic', delay: 0 }) } }));
  const host = await mountApp();
  expect(await startCatalogueAutoCheck()).toBe('checked');
  await waitFor(() => /In this design/.test(notice()), 'the notice');
  await act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Motors & Configuration')!.click();
  });
  const box = [...host.querySelectorAll('label')].find(l => l.textContent?.trim() === 'Fly the file as it is')!
    .querySelector<HTMLInputElement>('input')!;
  await act(async () => { box.click(); });
  expect(box.checked).toBe(true);
  expect(notice()).toContain('In this design');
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

it('an automatic result for an unloaded motor and a service-only check stay out of the strip', async () => {
  const other = MOTOR_DB.find(m => m.motorId !== C6.motorId && m.manufacturerAbbrev === 'AeroTech')!;
  const pub = await publication(`${daysAfter(MOTOR_DB_DATE, 2)}.2`, MOTOR_DB.map(m => m.motorId === other.motorId ? { ...m, totImpulseNs: m.totImpulseNs + 1 } : m));
  stubFetch(catalogueFetch(manifestOf(pub), [pub]));
  await mountApp();
  await waitFor(starterStored, 'the starter motor');
  expect(await startCatalogueAutoCheck()).toBe('checked');
  await settle(200);
  expect(getCatalogueOverlay()?.changed).toHaveLength(1);
  expect(notice()).not.toMatch(/In this design/);
  // A service-only check installs the new row without publishing a UI receipt.
  const pub2 = await publication(`${daysAfter(MOTOR_DB_DATE, 2)}.3`, MOTOR_DB.map(m => m.motorId === C6.motorId ? { ...m, totImpulseNs: m.totImpulseNs + 1 } : m));
  await act(async () => { await checkForCatalogueUpdates({ force: true, fetchImpl: catalogueFetch(manifestOf(pub2), [pub2]) }); });
  await settle(200);
  expect(getCatalogueOverlay()?.changed.map(c => c.motorId)).toEqual([C6.motorId]);
  expect(notice()).not.toMatch(/In this design/);
}, 30_000);

it('S7d-b7 r3 keeps a catalogue correction through configuration copies and delay edits until a re-pick', async () => {
  const original = { ...C6, type: 'SU', delayAdjustable: false, delays: '3,5,7', totalWeightG: 24, propWeightG: 10 };
  const changed = { ...original, totalWeightG: 25 };
  // A curve that uses the row's masses makes the re-pick observable regardless
  // of whether the currently shipped C6 curve has its own masses.
  const fetchSpec = thrustcurve.fetchMotorSpec;
  vi.spyOn(thrustcurve, 'fetchMotorSpec').mockImplementation((motor, delay, signal, opts) =>
    motor.motorId === C6.motorId ? Promise.resolve({
      designation: motor.designation, diameter: motor.diameter / 1000, length: motor.length / 1000,
      cgX: motor.length / 2000, ejectionDelay: delay,
      times: [0, 0.5, 1], thrusts: [0, 12, 0],
      masses: [0, 0.5, 1].map(burned => ((motor.totalWeightG ?? original.totalWeightG) - burned * original.propWeightG) / 1000),
    }) : fetchSpec(motor, delay, signal, opts));
  const date = daysAfter(MOTOR_DB_DATE, 2);
  const intermediate = await publication(`${date}.2`, MOTOR_DB.map(m => m.motorId === C6.motorId ? changed : m));
  await checkForCatalogueUpdates({ force: true, now: () => Date.now() - RECHECK_MIN_MS - 1,
    fetchImpl: catalogueFetch(manifestOf(intermediate), [intermediate]) });
  expect(getCatalogue().find(m => m.motorId === C6.motorId)).toMatchObject({ totalWeightG: 25, propWeightG: 10 });
  const restored = await publication(`${date}.3`, MOTOR_DB.map(m => m.motorId === C6.motorId ? original : m));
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
  expect(intermediateSpec.masses[0]).toBeCloseTo(0.025, 9);
  await select(chooser, configB);
  expect(loaded()?.spec.designation).toBe('B6');

  const received = vi.fn();
  const unsubscribe = subscribeCatalogueCheckResult(received);
  try {
    await act(async () => { expect(await startCatalogueAutoCheck()).toBe('checked'); });
  } finally {
    unsubscribe();
  }
  expect(received).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ changed: [
    expect.objectContaining({ before: changed, after: original, fields: ['totalWeightG'] }),
  ] }));
  expect(getCatalogue().find(m => m.motorId === C6.motorId)).toMatchObject({ totalWeightG: 24, propWeightG: 10 });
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
  const delay = host.querySelector<HTMLSelectElement>('select[id^="ejection-delay-"]')!;
  await select(delay, 'custom');
  const custom = host.querySelector<HTMLInputElement>('input[aria-label^="Custom delay (s)"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(custom, '8');
    custom.dispatchEvent(new Event('input', { bubbles: true }));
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
  await waitFor(() => loaded()?.spec.masses[0] === original.totalWeightG / 1000 && !chooser.disabled, 'the refreshed motor');
  expect(loaded()?.meta.motorId).toBe(C6.motorId);
  expect(notice()).not.toContain('In this design');
  await select(chooser, configA);
  expect.soft(notice(), 'when another configuration still has the old curve').toContain(repick);
  await select(quickPicks, 'Estes B6-4');
  await waitFor(() => loaded()?.spec.designation === 'B6' && !chooser.disabled, 'the replacement motor');
  expect(notice()).not.toContain('In this design');
}, 30_000);

it('Open retires the prior catalogue notice even when the replacement reuses its motor and mount identity', async () => {
  const pub = await publication(`${daysAfter(MOTOR_DB_DATE, 2)}.2`,
    MOTOR_DB.map(m => m === C6 ? { ...m, totImpulseNs: m.totImpulseNs + 0.5 } : m));
  stubFetch(catalogueFetch(manifestOf(pub), [pub]));
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor');
  const before = session()!;
  const [mountId, loaded] = Object.entries(before.mountMotors!)[0]!;
  await act(async () => { expect(await startCatalogueAutoCheck()).toBe('checked'); });
  expect(notice()).toContain('In this design');

  // Feed the Open handler decoded data with the same mount ID, so only
  // retiring the old notice can prevent it from matching the replacement.
  const name = 'Replacement with the same motor';
  vi.spyOn(designFile, 'openDesignFile').mockResolvedValue({
    name, tree: { ...before.tree, name }, sourceFormat: 'ork', notes: [],
    motors: { [mountId]: { manufacturer: C6.manufacturerAbbrev, designation: C6.designation,
      diameter: loaded.spec.diameter, length: loaded.spec.length, delay: loaded.spec.ejectionDelay } },
    resolvedMotors: { working: { [mountId]: { motor: loaded, note: '' } }, configs: {} },
  });
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['fixture'], 'Replacement.ork')] });
  await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
  await waitFor(() => session()?.tree.name === name, 'the replacement design');
  expect(session()?.mountMotors?.[mountId]?.spec).toEqual(loaded.spec);
  expect(notice()).not.toContain('In this design');
}, 30_000);

it.each(['automatic', 'manual'] as const)('tracks a %s delay-list correction separately for each configuration', async mode => {
  const date = daysAfter(MOTOR_DB_DATE, 2);
  const publishedDelays = thrustcurve.delayOptions(C6);
  const staleDelay = Array.from({ length: 20 }, (_, index) => index + 6).find(delay => !publishedDelays.includes(delay))!;
  const intermediate = await publication(`${date}.2`, MOTOR_DB.map(m => m === C6 ? { ...m, delays: `3,5,${staleDelay}` } : m));
  await checkForCatalogueUpdates({ force: true, now: () => Date.now() - RECHECK_MIN_MS - 1,
    fetchImpl: catalogueFetch(manifestOf(intermediate), [intermediate]) });
  const restored = await publication(`${date}.3`, MOTOR_DB);
  stubFetch(catalogueFetch(manifestOf(restored, [intermediate]), [intermediate, restored]));
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor');
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!;
  await act(async () => { button('Motors & Configuration').click(); });
  const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
  const quickPicks = [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
  const select = (control: HTMLSelectElement, value: string) =>
    act(async () => { control.value = value; control.dispatchEvent(new Event('change', { bubbles: true })); });
  const loaded = () => {
    window.dispatchEvent(new Event('pagehide'));
    return Object.values(session()?.mountMotors ?? {})[0];
  };
  await act(async () => { button('+ New from loaded motors').click(); });
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  const configA = chooser.value;
  const old = loaded()!;
  expect(old.meta.availableDelays).toContain(staleDelay);
  await act(async () => { button('Duplicate').click(); });
  await select(quickPicks, 'Estes B6-4');
  await waitFor(() => loaded()?.spec.designation === 'B6' && !chooser.disabled, 'the unaffected configuration');

  const repick = 'In this design: Estes C6 (delays) — pick the motor again to fly the new figures.';
  if (mode === 'automatic') {
    await act(async () => { expect(await startCatalogueAutoCheck()).toBe('checked'); });
  } else {
    await act(async () => { button(`🔎 ${MOTOR_PICKER_LABEL}`).click(); });
    const check = button('↻ Check for newer motors');
    await act(async () => { check.click(); });
    await waitFor(() => !check.disabled, 'the manual catalogue receipt');
    expect.soft(host.querySelector('[role="dialog"]')?.textContent).toContain(repick);
    const priorRequests = catalogueRequests().length;
    await act(async () => { check.click(); });
    await waitFor(() => !check.disabled, 'the repeat check');
    expect(catalogueRequests()).toHaveLength(priorRequests + 1);
    expect.soft(host.querySelector('[role="dialog"]')?.textContent).toContain(repick);
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Close motor browser"]')!.click(); });
  }
  expect(notice()).not.toContain(repick);
  await select(chooser, configA);
  expect.soft(notice()).toContain(repick);
  await act(async () => { button('Duplicate').click(); });
  const copy = chooser.value;
  vi.spyOn(thrustcurve, 'fetchMotorSpec').mockImplementation(async (_motor, ejectionDelay) => ({ ...old.spec, ejectionDelay }));
  await select(quickPicks, 'Estes C6-5');
  await waitFor(() => !loaded()?.meta.availableDelays?.includes(staleDelay) && !chooser.disabled, 'the corrected delays');
  expect(notice()).not.toContain(repick);
  await select(chooser, configA);
  expect(loaded()?.meta.availableDelays).toContain(staleDelay);
  expect(notice()).toContain(repick);
  await select(chooser, copy);
  expect(notice()).not.toContain(repick);
}, 30_000);

it('keeps a metadata-only notice in the original configuration after refreshing its copy', async () => {
  const rows = MOTOR_DB.map(m => m === C6 ? { ...m, totImpulseNs: m.totImpulseNs + 0.5 } : m);
  const pub = await publication(`${daysAfter(MOTOR_DB_DATE, 2)}.2`, rows);
  stubFetch(catalogueFetch(manifestOf(pub), [pub]));
  let host = await mountApp();
  await waitFor(starterStored, 'the starter motor');
  const before = Object.values(session()!.mountMotors!)[0]!;
  vi.spyOn(thrustcurve, 'fetchMotorSpec').mockImplementation(async (_motor, ejectionDelay) => ({ ...before.spec, ejectionDelay }));
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!;
  const select = (control: HTMLSelectElement, value: string) =>
    act(async () => { control.value = value; control.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => { button('Motors & Configuration').click(); });
  const configSelect = () => host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
  const picks = () => [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
  await act(async () => { button('+ New from loaded motors').click(); });
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  const original = configSelect().value;
  await act(async () => { expect(await startCatalogueAutoCheck()).toBe('checked'); });
  const repick = 'In this design: Estes C6 (totImpulseNs) — pick the motor again to fly the new figures.';
  expect(notice()).toContain(repick);
  await act(async () => { button('Duplicate').click(); });
  const copy = configSelect().value;
  expect(copy).not.toBe(original);
  expect.soft(notice(), 'the copy inherits the pending notice').toContain(repick);

  const refresh = async () => {
    const plugged = [...host.querySelectorAll('label')].find(l => l.textContent?.trim() === 'plugged')!.querySelector('input')!;
    await act(async () => { plugged.click(); });
    expect(plugged.checked).toBe(true);
    await select(picks(), 'Estes C6-5');
    await waitFor(() => !plugged.checked && !configSelect().disabled, 'the same curve to be picked again');
    window.dispatchEvent(new Event('pagehide'));
    const refreshed = Object.values(session()!.mountMotors!)[0]!;
    expect(refreshed.spec).toEqual(before.spec);
    expect(refreshed.meta.availableDelays).toEqual(before.meta.availableDelays);
    expect(notice()).not.toContain(repick);
  };
  await refresh();
  await select(configSelect(), original);
  expect.soft(notice(), 'refreshing the copy leaves the original pending').toContain(repick);

  await select(configSelect(), copy);
  window.dispatchEvent(new Event('pagehide'));
  const previous = mounted.pop()!;
  await act(async () => { previous.root.unmount(); });
  previous.host.remove();
  setCatalogueOverlay(null);
  host = await mountApp();
  await act(async () => { button('Motors & Configuration').click(); });
  expect(configSelect().value).toBe(copy);
  expect(notice()).not.toContain(repick);
  await select(configSelect(), original);
  expect.soft(notice(), 'the original remains pending after autosave reload').toContain(repick);

  await act(async () => { button(`🔎 ${MOTOR_PICKER_LABEL}`).click(); });
  const repeatCheck = button('↻ Check for newer motors');
  await act(async () => { repeatCheck.click(); });
  await waitFor(() => !repeatCheck.disabled, 'the manual catalogue receipt after reload');
  expect.soft(host.querySelector('[role="dialog"]')?.textContent).toContain(repick);
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Close motor browser"]')!.click(); });
  await refresh();

  await act(async () => { button(`🔎 ${MOTOR_PICKER_LABEL}`).click(); });
  const check = button('↻ Check for newer motors');
  await act(async () => { check.click(); });
  await waitFor(() => !check.disabled, 'the repeat manual catalogue receipt');
  const receipt = host.querySelector('[role="dialog"]')?.textContent;
  expect(receipt).toContain('0 new, 1 changed, 0 no longer listed');
  expect(receipt).toContain('Estes C6: totImpulseNs');
  expect(receipt).not.toContain('pick the motor again');
}, 30_000);
