// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { FlightResult } from '@online-openrocket/engine';
import { PrefsProvider, usePrefs } from '../prefs/PrefsContext.js';
import { IMPERIAL_UNITS, INITIAL_UNITS } from '../prefs/units.js';
import { DEFAULT_CONDITIONS } from '../services/launchConditions.js';
import { barometricApogee } from '../services/barometricAltitude.js';
import { freezeRealFlightSimulation, realFlightDefaults, realFlightDrag } from '../services/realFlightComparison.js';
import { createRealFlightStore } from '../services/realFlightStore.js';
import { readRealFlightLog, reduceRealFlightLog, type LogAnswer, type LogRequest } from '../services/realFlightLog.js';
import { makeRealFlightCsv, recordedFlight, savedRun, sharedRealFlightDatabase } from '../services/realFlights.testSupport.js';
import { realFlightArchive } from '../services/realFlights.js';
import { saveFile } from '../services/saveFile.js';
import { openHeadlessDesign, planHeadlessImport } from '../services/simulateFile.js';
import { simulateDesign } from '../services/simulateDesign.js';
import { RealFlights } from './RealFlights.js';

vi.mock('../services/saveFile.js', async original => ({
  ...(await original<typeof import('../services/saveFile.js')>()),
  saveFile: vi.fn(async () => ({ kind: 'cancelled' })),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
let truth: FlightResult;

// In the DOM test, run the worker's read/reduce calls with local File objects.
class LogWorker {
  onmessage?: (event: MessageEvent<LogAnswer>) => void;
  reading?: ReturnType<typeof readRealFlightLog>;
  stopped = false;
  async postMessage({ id, files, conditions }: LogRequest) {
    if (files) this.reading = readRealFlightLog(files);
    const parsed = await this.reading;
    if (this.stopped) return;
    const data = parsed?.ok ? { id, result: reduceRealFlightLog(parsed.flight, conditions) }
      : { id, error: parsed?.reason ?? 'Choose the Blue Raven files again.' };
    this.onmessage?.(new MessageEvent('message', { data }));
  }
  terminate() { this.stopped = true; }
}

beforeAll(async () => {
  const example = await openHeadlessDesign(readFileSync('src/data/examples/dual-deploy.ork'), 'dual-deploy.ork');
  const plan = await planHeadlessImport(example);
  truth = (await simulateDesign({ ...plan.snapshot,
    launch: { ...DEFAULT_CONDITIONS, windAverage: 0, windStdDev: 0, timeStepS: .008, launchRodAngleDeg: 3 } },
  { reportSeries: 'full' })).result;
}, 30000);

beforeEach(() => {
  vi.stubGlobal('indexedDB', undefined);
  vi.stubGlobal('Worker', LogWorker);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: INITIAL_UNITS }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (name: string) => [...host.querySelectorAll('button')].find(el => el.textContent?.startsWith(name))!;
const click = async (name: string) => act(async () => button(name).click());
const pick = async (selector: string, files: File[]) => act(async () => {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
});
const textInput = (label: string) => [...host.querySelectorAll('label')].find(el => el.textContent?.startsWith(label))!.querySelector('input')!;
const fill = (label: string, value: string) => act(() => {
  const input = textInput(label);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const waitForLog = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); });

function harness(sim?: FlightResult, changed = false, store = createRealFlightStore()) {
  const options = sim && makeRealFlightCsv(sim).options;
  const run = sim ? { ...savedRun, burnoutMass: options!.coastingMassKg, maxAltitude: sim.summary.maxAltitude,
    barometricApogeeM: barometricApogee(sim) ?? undefined } : savedRun;
  const defaults = sim ? { temperatureK: options!.padAirTemperatureK, gravityMs2: options!.gravityMs2,
    burnoutKg: options!.coastingMassKg, propellantKg: .05 } : realFlightDefaults(run);
  const summary = freezeRealFlightSimulation(run, 'This simulation is Changed.');
  const replay = sim && !changed ? vi.fn(async () => freezeRealFlightSimulation(run, '', sim)) : undefined;
  function Screen({ deleted, changedNow }: { deleted: boolean; changedNow: boolean }) {
    const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
    const { editPrefs } = usePrefs();
    return <><button type="button" onClick={() => editPrefs(previous => ({ ...previous, units: IMPERIAL_UNITS }))}>Switch units</button>
      <RealFlights store={store} snapshot={snapshot} selected={deleted ? undefined : { run, summary,
        defaults: changedNow ? { ...defaults, propellantKg: null } : defaults, replay: changedNow ? undefined : replay }}
        runs={deleted ? [] : [run]} /></>;
  }
  const render = (deleted = false, changedNow = changed) => act(async () => {
    await store.load();
    root.render(<PrefsProvider><Screen deleted={deleted} changedNow={changedNow} /></PrefsProvider>);
  });
  return { store, render, replay, run };
}

function logFiles(sim: FlightResult, change?: Parameters<typeof makeRealFlightCsv>[3], day = 29) {
  const { csv } = makeRealFlightCsv(sim, 1, false, change);
  const summary = 'Rocket Name,Example\nMax Altitude,5976.68 feet\nMax velocity,1066.53 feet/sec'
    + `\nLaunch date,${day}-Dec-26\nLaunch time,12:34:54.000\nTime to first burnout,1.3 sec\nLaunch rod angle,0.8 deg`;
  return [new File([summary], 'summary.csv'), new File([csv[1].replaceAll('2026,12,29,', `2026,12,${day},`)], 'low.csv'),
    new File([csv[0].replaceAll('2026,12,29,', `2026,12,${day},`)], 'high.csv')];
}

it('takes an unordered local log through the SI comparison table and keeps only the reduction', async () => {
  const { store, render, replay, run } = harness(truth);
  await render();
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  await click('Add a real flight');
  expect(host.querySelector('label.file-btn')?.textContent).toContain('Import real flights');
  expect(button('Choose the Blue Raven files…')).toBeTruthy();
  expect(host.textContent).not.toContain('Leave empty to use the log.');
  const logHeading = [...host.querySelectorAll('form h3')].find(heading => heading.textContent === 'Blue Raven log')!;
  expect(logHeading).toBeTruthy();
  expect(host.querySelector<HTMLInputElement>('form input[type=file]')?.hidden).toBe(true);
  button('Choose the Blue Raven files…').focus();
  await pick('form input[type=file]', logFiles(truth));
  expect(button('Choose the Blue Raven files…')).toBeUndefined();
  expect(button('Replace log')).toBeTruthy();
  expect(document.activeElement).toBe(button('Replace log'));
  expect(button('Remove log')).toBeTruthy();
  const fileNames = host.querySelector('form ul')!;
  expect(fileNames.textContent).toContain('summary.csv');
  expect(logHeading.compareDocumentPosition(fileNames) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  for (const label of ['Apogee', 'Top speed']) {
    const input = textInput(label);
    expect(input.value).toBe('');
    const hint = document.getElementById(input.getAttribute('aria-describedby')!)?.textContent;
    expect(hint).toBe(label === 'Apogee' ? 'Leave empty to use the log.'
      : 'A speed you enter compares with simulated ground speed. Leave empty to compare the log’s air speed with simulated air speed.');
  }
  expect(host.textContent).toContain('Reading and reducing');
  await waitForLog();
  expect(host.textContent).toContain('Air speed');
  expect(host.textContent).toContain('Coast drag by Mach step');
  expect(host.textContent).toContain('A barometric altimeter would read');
  expect(host.textContent).toContain('5 % off changes it by 5 %');
  expect(host.textContent).toContain("From the altimeter's summary");
  expect(host.textContent).toContain('Blue Raven board peak ground speed');
  expect(host.querySelector<HTMLSelectElement>('form select')?.value).toBe('Barometric');
  expect(host.querySelector<HTMLInputElement>('form input[type=date]')?.value).toBe('2026-12-29');
  expect(textInput('Pad air temperature').parentElement?.nextElementSibling?.matches('.real-flight-hint')).toBe(true);
  for (const [field, checkText] of [['Liftoff weight', 'I weighed the rocket at liftoff'],
    ['Weight after burnout', 'I weighed the rocket after burnout']] as const) {
    const group = textInput(field).closest('label')!.parentElement!;
    const check = group.querySelector('label.real-flight-check')!;
    expect(check.textContent?.trim()).toBe(checkText);
    expect(check.querySelector('input[type=checkbox]')).toBeTruthy();
    expect(group.firstElementChild?.nextElementSibling).toBe(check);
    if (field === 'Liftoff weight') {
      fill(field, '1100');
      await act(async () => check.querySelector('input')!.click());
    }
    expect(check.nextElementSibling?.matches('.real-flight-hint')).toBe(true);
  }
  const coastCells = host.querySelectorAll('form table:first-of-type tbody tr:last-child td');
  expect(coastCells[0]?.textContent).toMatch(/^Measured \d+ %$/);
  expect(coastCells[1]?.textContent).toBe('Simulated 100 %');
  expect(coastCells[2]?.textContent).toMatch(/^Difference No difference found \(± \d+ %\)$/);
  expect(host.textContent).toContain('±');
  await click('Save real flight');
  const [row] = store.getSnapshot().records;
  expect(row).toMatchObject({ date: '2026-12-29', dateEntered: false, altimeter: 'Barometric' });
  expect(host.querySelector('article summary')?.textContent).toMatch(/2026-12-29 · Barometric · Apogee .+ \(\+\d+ m\) · Coast drag No difference found/);
  expect(row?.log?.names).toEqual(['summary.csv', 'low.csv', 'high.csv']);
  expect(row?.log?.topSpeed?.uncertaintyMs).toBeGreaterThan(0);
  expect(row?.log?.bins.length).toBeGreaterThanOrEqual(3);
  expect(row?.simulated.replayPhysicsRevision).toBeTruthy();
  expect(JSON.stringify(row)).not.toContain('Gyro_X');
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(replay).toHaveBeenCalledOnce();
  const baseline = realFlightDrag(row!.log, row!.simulated)!.weightedMean!.ratio;
  const heavier = { ...row!.log!, burnout: { kg: row!.log!.burnout!.kg * 1.05, source: 'weighed' as const } };
  expect(realFlightDrag(heavier, row!.simulated)?.weightedMean?.ratio).toBeCloseTo(baseline * 1.05, 8);
  const staged = freezeRealFlightSimulation(run, '', truth, false);
  expect(staged.bins).toEqual([]);
  expect(staged.dragReason).toContain('single-stage');
});

it('shows recorded barometric apogee and air speed for a Changed run with a usable log', async () => {
  const { render, store, run } = harness(truth, true);
  await render();
  await click('Add a real flight');
  await pick('form input[type=file]', logFiles(truth));
  await waitForLog();
  expect(host.textContent).toContain('This simulation is Changed.');
  expect(host.querySelector('table')?.textContent).toContain('Air speed');
  expect(host.textContent).not.toContain('Coast drag by Mach step');
  await click('Save real flight');
  expect(store.getSnapshot().records[0]?.simulated).toMatchObject({ barometricApogeeM: run.barometricApogeeM,
    airSpeedMs: run.maxAirspeedMs, replayPhysicsRevision: null, bins: [] });
});

it('keeps SI through an open-form unit switch and saves two flights on one Changed run', async () => {
  const { render, store } = harness();
  await render();
  await click('Add a real flight');
  fill('Apogee', '100.25');
  fill('Top speed', '87.25');
  await click('Switch units');
  expect(textInput('Apogee').value).not.toBe('100.25');
  await click('Save real flight');
  expect(store.getSnapshot().records[0]).toMatchObject({ apogeeM: 100.25, topSpeedMs: 87.25, simulated: { bins: [], groundSpeedMs: 87 } });
  await click('Add a real flight');
  fill('Top speed', '30');
  await click('Save real flight');
  expect(store.getSnapshot().records.map(row => row.runId)).toEqual(['saved', 'saved']);
});

it('edits, deletes, undoes and lists a flight after the saved simulation is deleted', async () => {
  const { render, store } = harness();
  await store.save(recordedFlight());
  await render();
  await click('Edit');
  fill('Apogee', '125');
  await click('Save real flight');
  expect(store.getSnapshot().records[0]?.apogeeM).toBe(125);
  await click('Delete');
  expect(store.getSnapshot().records).toHaveLength(0);
  await click('Undo delete');
  expect(store.getSnapshot().records[0]?.apogeeM).toBe(125);
  await render(true);
  expect(host.textContent).toContain('Real flights without their simulation');
  expect(host.textContent).toContain('Test rocket · Flight day · C6');
  expect(host.textContent).toContain('session only');
  expect(host.textContent).toContain('This simulation is Changed.');
});

it.each([
  ['quiet', 'There is too little quiet pad data before launch.'],
  ['clip', 'The acceleration and velocity records do not match through boost.'],
  ['second burn', 'The acceleration trace may contain more than one burn.'],
  ['backward', 'The pressure-fit and backward coast speeds disagree by more than 3%.'],
] as const)('keeps the reducer’s refusal sentence for %s', async (change, sentence) => {
  const { render } = harness(truth);
  await render();
  await click('Add a real flight');
  await pick('form input[type=file]', logFiles(truth, change));
  await waitForLog();
  expect(host.querySelector('form [role=alert]')?.textContent).toContain(sentence);
  expect(host.textContent?.split(sentence)).toHaveLength(2);
  expect(host.querySelector('table')?.textContent).not.toContain(sentence);
  expect(host.textContent).not.toContain('Coast drag by Mach step');
  expect(host.querySelector('table')?.textContent).not.toContain('Air speed');
});

it('alerts on an unreadable pair and supports replace and remove', async () => {
  const { render, store } = harness(truth);
  await render();
  await click('Add a real flight');
  await pick('form input[type=file]', [new File(['bad'], 'one.csv'), new File(['bad'], 'two.csv')]);
  await waitForLog();
  expect(host.querySelector('form [role=alert]')?.textContent).toContain('Expected a Blue Raven');
  await click('Save real flight');
  expect(store.getSnapshot().records).toHaveLength(0);
  await pick('form input[type=file]', logFiles(truth));
  await waitForLog();
  expect(host.textContent).toContain('Coast drag by Mach step');
  await click('Remove log');
  expect(document.activeElement).toBe(button('Choose the Blue Raven files…'));
  expect(host.textContent).not.toContain('summary.csv');
  await click('Save real flight');
  expect(host.querySelector('form [role=alert]')?.textContent).toContain('Enter an apogee or top speed');
});

it('reports imports and rejects hostile JSON without adding a record', async () => {
  const { render, store } = harness();
  await render();
  const file = new File([JSON.stringify(realFlightArchive([recordedFlight(), recordedFlight()]))], 'backup.json');
  await pick('.real-flight-actions input[type=file]', [file]);
  expect(host.textContent).toContain('1 imported. 1 duplicates skipped.');
  const hostile = new File(['{"__proto__":{"bad":true}}'], 'hostile.json');
  await pick('.real-flight-actions input[type=file]', [hostile]);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('version 1 real flights');
  expect(store.getSnapshot().records).toHaveLength(1);
});

it('shows saved details and rounds presentation without changing saved SI', async () => {
  const { render, store } = harness();
  const row = recordedFlight();
  const bins = [{ machLow: .2, machHigh: .25, mach: .23, seconds: .5, cdaPerMassM2Kg: .00897, uncertaintyM2Kg: .000412 },
    { machLow: .3, machHigh: .35, mach: .32, seconds: .5, cdaPerMassM2Kg: .00897, uncertaintyM2Kg: .000412 }];
  await store.save({ ...row, date: '', apogeeM: null, topSpeedMs: null, notes: 'Field observation',
    log: { names: ['high.csv', 'low.csv'], padTemperatureK: 294.261, padTemperatureFromSimulation: true, gravityMs2: 9.8,
      liftoff: null, burnout: { kg: .873065, source: 'weighed' }, apogeeM: 315, pressureApogeeM: 315,
      topSpeed: { ms: 315, uncertaintyMs: 2.31 }, boardTopSpeedMs: 314, coastTiltRad: 18 * Math.PI / 180,
      bins, notes: ['A log note.'], reasons: [] },
    simulated: { ...row.simulated, barometricApogeeM: 300, burnoutKg: .873065, dragReason: '',
      bins: bins.map(bin => ({ ...bin, cdaPerMassM2Kg: .01, uncertaintyM2Kg: 0 })) } });
  await render();
  const summary = host.querySelector('article summary');
  expect(summary?.textContent).toMatch(/No date · GPS · Apogee 315 m \(\+15 m\) · Coast drag 10 % ± 4 % less than simulated/);
  expect(host.textContent).toContain('315 ± 2 m/s');
  const tables = [...host.querySelectorAll('article .real-flight-table')];
  expect(tables).toHaveLength(2);
  expect(tables[0]?.querySelector('tbody tr:last-child th small')?.textContent).toBe('Mach 0.20 to 0.35 (2 of 3 steps)');
  for (const [index, table] of tables.entries()) {
    expect(table.getAttribute('role')).toBe('table');
    expect([...table.querySelectorAll('thead [scope="col"]')].map(cell => cell.textContent))
      .toEqual([index === 0 ? 'Reading' : 'Mach step', 'Measured', 'Simulated', 'Difference']);
    for (const reading of table.querySelectorAll('tbody [role="row"]')) {
      expect(reading.firstElementChild?.matches('[scope="row"]')).toBe(true);
      expect([...reading.querySelectorAll('td > .real-flight-column-label[aria-hidden="true"]')].map(label => label.textContent))
        .toEqual(['Measured ', 'Simulated ', 'Difference ']);
    }
    expect([...table.querySelectorAll('tbody tr:last-child td')].map(cell => cell.textContent))
      .toEqual(['Measured 90 %', 'Simulated 100 %', 'Difference 10 % ± 4 % less than simulated']);
  }
  expect(tables[0]?.querySelector('tbody th small')?.textContent).toBe('A barometric altimeter would read');
  const css = readFileSync('src/styles.css', 'utf8');
  expect(css).toMatch(/\.real-flight-column-label \{ display: none; \}/);
  const phone = css.match(/@media screen and \(max-width: 767px\) \{\s+\.real-flight-fields[^]*?\n\}/)?.[0];
  expect(phone).toContain('.real-flight-table { display: block; overflow-wrap: normal; word-break: normal; }');
  expect(phone).toContain('.real-flight-table tbody :is(tr, th, td) { display: block; }');
  expect(phone).toContain('.real-flight-column-label { display: inline; }');
  expect(host.textContent).toContain('The rocket flew 18° off vertical');
  expect(host.querySelector('article details')?.textContent).toContain('Field observation');
  expect(host.querySelector('article details')?.textContent).toContain('A log note.');
  await click('Edit');
  expect(textInput('Pad air temperature').value).toBe('21.1');
  expect(textInput('Weight after burnout').value).toBe('873');
  await click('Save real flight');
  expect(store.getSnapshot().records[0]?.log).toMatchObject({ padTemperatureK: 294.261, burnout: { kg: .873065 } });
});

it('keeps the flyer’s date and altimeter if chosen before reading a log', async () => {
  const { render, store } = harness(truth);
  await render();
  await click('Add a real flight');
  const day = host.querySelector<HTMLInputElement>('form input[type=date]')!;
  const altimeter = host.querySelector<HTMLSelectElement>('form select')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(day, '2026-08-15');
    day.dispatchEvent(new Event('input', { bubbles: true }));
    altimeter.value = 'GPS';
    altimeter.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pick('form input[type=file]', logFiles(truth));
  await waitForLog();
  expect(day.value).toBe('2026-08-15');
  expect(altimeter.value).toBe('GPS');
  await click('Save real flight');
  await click('Edit');
  await pick('form input[type=file]', logFiles(truth, undefined, 30));
  await waitForLog();
  await click('Save real flight');
  expect(store.getSnapshot().records[0]).toMatchObject({ date: '2026-08-15', dateEntered: true, altimeter: 'GPS' });
});

it('updates an automatic date on replacement and retains a deliberately blank altimeter', async () => {
  const { render, store } = harness(truth);
  await render();
  await click('Add a real flight');
  await pick('form input[type=file]', logFiles(truth));
  await waitForLog();
  fill('Apogee', '125');
  fill('Top speed', '100');
  const speedRow = host.querySelector('form tbody tr:nth-child(2)')!;
  expect(speedRow.textContent).toContain('Ground speed');
  expect(speedRow.textContent).toContain('Measured 100');
  expect(speedRow.textContent).toContain('Simulated 87');
  await act(async () => {
    const type = host.querySelector<HTMLSelectElement>('form select')!;
    type.value = '';
    type.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('Save real flight');
  expect(store.getSnapshot().records[0]).toMatchObject({ date: '2026-12-29', dateEntered: false, altimeter: '' });
  await click('Edit');
  expect(host.querySelector<HTMLSelectElement>('form select')?.value).toBe('');
  await pick('form input[type=file]', logFiles(truth, undefined, 30));
  await waitForLog();
  expect(host.querySelector<HTMLInputElement>('form input[type=date]')?.value).toBe('2026-12-30');
  await click('Save real flight');
  expect(store.getSnapshot().records[0]).toMatchObject({ date: '2026-12-30', dateEntered: false, altimeter: '', altimeterEntered: true });
});

it('defaults to Barometric when a log is added to a saved flight with no altimeter choice', async () => {
  const { render, store } = harness(truth, true);
  await render();
  await click('Add a real flight');
  fill('Apogee', '125');
  await click('Save real flight');
  expect(store.getSnapshot().records[0]).toMatchObject({ altimeter: '', altimeterEntered: false });
  await click('Edit');
  await pick('form input[type=file]', logFiles(truth));
  await waitForLog();
  expect(host.querySelector<HTMLSelectElement>('form select')?.value).toBe('Barometric');
  await click('Save real flight');
  expect(store.getSnapshot().records[0]).toMatchObject({ altimeter: 'Barometric', altimeterEntered: false });
});

it('keeps a saved derived weight on log replacement after the simulation changes and recalculates from its saved propellant', async () => {
  const { render, store } = harness(truth);
  await render();
  await click('Add a real flight');
  await pick('form input[type=file]', logFiles(truth));
  await waitForLog();
  fill('Liftoff weight', '1100');
  await act(async () => host.querySelector<HTMLInputElement>('form input[type=checkbox]')!.click());
  await click('Use liftoff minus simulated propellant');
  await waitForLog();
  await click('Save real flight');
  const old = store.getSnapshot().records[0]!.log!;
  expect(old).toMatchObject({ propellantKg: .05, burnout: { source: 'weighed liftoff minus simulated propellant' }, reasons: [] });
  expect(old.burnout!.kg).toBeCloseTo(1.05, 8);
  await render(false, true);
  await click('Edit');
  await pick('form input[type=file]', logFiles(truth));
  await waitForLog();
  expect(button('Use liftoff minus simulated propellant')).toBeUndefined();
  await click('Save real flight');
  expect(store.getSnapshot().records[0]?.log).toMatchObject({ burnout: old.burnout, propellantKg: .05, reasons: [] });
  await click('Edit');
  await pick('form input[type=file]', logFiles(truth));
  fill('Liftoff weight', '1200');
  await waitForLog();
  await click('Save real flight');
  expect(store.getSnapshot().records[0]!.log!.burnout!.kg).toBeCloseTo(1.15, 8);
});

it('exports refreshed records and reports the conflict in a form opened before another tab saved', async () => {
  vi.stubGlobal('indexedDB', sharedRealFlightDatabase());
  const other = createRealFlightStore();
  const original = recordedFlight();
  await other.save(original);
  const { render } = harness();
  await render();
  await click('Edit');
  await other.save({ ...original, apogeeM: 125 }, original);
  await click('Export real flights');
  const exported = vi.mocked(saveFile).mock.lastCall?.[0] as Blob;
  expect(JSON.parse(await exported.text()).records[0].apogeeM).toBe(125);
  await click('Save real flight');
  expect(host.querySelector('form [role=alert]')?.textContent).toBe('This flight was changed in another tab. Open it again.');
});

it('documents the measurement basis, drag bias and difference threshold, and the derived weight gate', () => {
  const section = readFileSync('user-guide.md', 'utf8').split('### Compare with a real flight')[1]!.split('\n### ')[0]!;
  expect(section).toContain('the speed you enter and compares it with simulated ground speed');
  expect(section).toContain('empty to compare the log’s usable air speed estimate with simulated air speed');
  expect(section).toContain('single-stage simulation is **Current**, you can subtract the simulated propellant weight');
  expect(section).toContain('The method tends to read 1 to 2 % low.');
  expect(section).toContain('Differences under 3 % or within the stated uncertainty read **No difference found**.');
});

it('keeps the rate files when reading an optional summary fails', async () => {
  const [, low, high] = logFiles(truth);
  const text = vi.fn(async () => { throw new Error('File removed'); });
  const result = await readRealFlightLog([low!, { size: 50, text }, high!]);
  expect(result).toMatchObject({ ok: true, flight: { notes: [expect.stringMatching(/summary values.*skipped/)] } });
});
