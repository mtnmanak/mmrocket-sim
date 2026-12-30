// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { BundleReplayBusy, prepareSharedFlight } from '../services/sharedFlight.js';
import { sharedFlightFixture } from '../services/flightDataBundle.testSupport.js';
import { FlightDataBundleDialog } from './FlightDataBundleDialog.js';
import { defaultTree } from '../tree/treeModel.js';
import { DEFAULT_CONDITIONS } from '../services/launchConditions.js';
import { PHYSICS_REVISION, type SimRun } from '../services/simReport.js';
import { onExportDownloadFallback, saveFile, type SaveOutcome } from '../services/saveFile.js';
import { runExportContext } from '../services/runExportContext.js';
import { LOCALE_DECIMAL_COMMA } from '../prefs/units.js';
import { loadRuns } from '../services/simStore.js';
import * as bundleService from '../services/flightDataBundle.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { DEFAULT_PREFS } from '../prefs/preferences.js';
import { IMPERIAL_UNITS } from '../prefs/units.js';
import { recordedFlight, recordedLog } from '../services/realFlights.testSupport.js';
vi.mock('../services/saveFile.js', async original => ({
  ...(await original<typeof import('../services/saveFile.js')>()),
  saveFile: vi.fn(async () => ({ kind: 'cancelled' })),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); vi.clearAllMocks(); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const source = () => {
  const selection = { design: { name: 'Test', tree: defaultTree(), launch: { ...DEFAULT_CONDITIONS, latitudeDeg: 61.234567 } },
  run: { id: 'chosen', rocket: 'Chosen run', motor: 'C6', manufacturer: 'Estes', when: 1000, comments: '',
    maxAltitude: 100, maxVelocity: 20, maxMach: 0.1, maxAcceleration: 30, windAvg: 0 } as SimRun,
  changedSince: ['the design'],
  };
  return { ...selection, prepare: async () => sharedFlightFixture({ ...selection.run, maxAltitude: 91 }) };
};
const click = (text: string) => act(async () => { Array.from(host.querySelectorAll('button')).find(b => b.textContent === text)!.click(); });
const fill = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

it.each([
  ['imported', 'An imported summary'],
  ['design', 'The design, motors or launch settings'],
  ['physics', 'different version of the simulation physics'],
  ['nozzles', 'nozzle data is still loading'],
  ['busy', 'A flight is running'],
  ['batch', 'This is a Batch run. Press Launch and export that run, or include the coordinates.'],
])('offers no unchecked preview or ZIP when replay is blocked by %s', async (reason, explanation) => {
  const selection = source();
  const run = { ...selection.run, importedSummary: reason === 'imported', batch: reason === 'batch',
    physicsRevision: reason === 'physics' ? 'older' : PHYSICS_REVISION };
  const hold = vi.fn(() => () => {});
  const prepare = (signal: AbortSignal) => prepareSharedFlight(run, () => ({
    input: null, hold, flightHoldsHandle: { current: reason === 'busy' }, nozzlePending: reason === 'nozzles',
    afterPaint: async () => {}, stillMatches: () => true, restore: { supersonic: false, kbf: true }, nozzleCautionFor: () => undefined,
  }), signal);
  await act(async () => root.render(<FlightDataBundleDialog source={{ ...selection, run, prepare }} onClose={() => {}} />));
  const submit = host.querySelector<HTMLButtonElement>('button[type=submit]')!;
  expect(submit.disabled).toBe(true);
  expect(host.textContent).toContain(explanation);
  if (reason === 'nozzles' || reason === 'busy') {
    expect(host.textContent).not.toContain('Press Launch');
    expect(host.textContent).toContain('Try again');
  } else if (reason !== 'batch') {
    expect(host.textContent).toContain('Press Launch and export the new run, or include the coordinates.');
  }
  expect(host.querySelector('details')).toBeNull();
  await click('Download ZIP');
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true })));
  expect(saveFile).not.toHaveBeenCalled();
  expect(hold).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  expect(submit.disabled).toBe(false);
  await click('Download ZIP');
  expect(saveFile).toHaveBeenCalledOnce();
});

it('prepares one copy across consent changes and keeps the original out of the default preview', async () => {
  const selection = source();
  const prepare = vi.fn(selection.prepare);
  await act(async () => root.render(<FlightDataBundleDialog source={{ ...selection, prepare }} onClose={() => {}} />));
  const toggle = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  const altitude = () => JSON.parse(host.querySelectorAll('details pre')[2]!.textContent!).maxAltitude;
  expect(host.querySelectorAll('input[type=checkbox]')).toHaveLength(1);
  expect(host.textContent).toContain('45 degrees latitude');
  expect(host.textContent).toContain('Weather with the site’s time zone, your computer’s time zone (inferred from the file name and export time)');
  expect(host.textContent).not.toContain('A saved real flight or a flight log can give the exact place.');
  expect(altitude()).toBe(91);
  await act(async () => toggle.click());
  expect(altitude()).toBe(100);
  await act(async () => toggle.click());
  expect(altitude()).toBe(91);
  expect(prepare).toHaveBeenCalledOnce();
  expect(selection.run.maxAltitude).toBe(100);
});

it('can retry a transient refusal without closing the bundle or launching again', async () => {
  const selection = source();
  const prepare = vi.fn(selection.prepare).mockRejectedValueOnce(new BundleReplayBusy('A flight is running.'));
  await act(async () => root.render(<FlightDataBundleDialog source={{ ...selection, prepare }} onClose={() => {}} />));
  const submit = host.querySelector<HTMLButtonElement>('button[type=submit]')!;
  expect(submit.disabled).toBe(true);
  expect(host.textContent).not.toContain('Press Launch');
  const again = [...host.querySelectorAll('button')].find(b => b.textContent === 'Try again')!;
  again.focus();
  await click('Try again');
  // The button is gone: the keyboard goes on from Close, not from the top of the page.
  expect(document.activeElement?.textContent).toBe('Close');
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(submit.disabled).toBe(false);
  expect(host.textContent).not.toContain('A flight is running.');
});

it('cancels a pending unchecked copy on consent and prepares once again when unchecked', async () => {
  const selection = source();
  const pending: Array<() => void> = [];
  const prepare = vi.fn(async (signal: AbortSignal) => {
    await new Promise<void>(resolve => { pending.push(resolve); });
    signal.throwIfAborted();
    return selection.prepare();
  });
  await act(async () => root.render(<FlightDataBundleDialog source={{ ...selection, prepare }} onClose={() => {}} />));
  const toggle = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  const submit = host.querySelector<HTMLButtonElement>('button[type=submit]')!;
  expect(submit.disabled).toBe(true);
  await act(async () => toggle.click());
  expect(prepare.mock.calls[0]![0].aborted).toBe(true);
  expect(submit.disabled).toBe(false);
  await act(async () => pending[0]!());
  expect(prepare).toHaveBeenCalledOnce();
  await act(async () => toggle.click());
  expect(submit.disabled).toBe(true);
  expect(prepare).toHaveBeenCalledTimes(2);
  await act(async () => pending[1]!());
  expect(submit.disabled).toBe(false);
  expect(JSON.parse(host.querySelectorAll('details pre')[2]!.textContent!).maxAltitude).toBe(91);
  await act(async () => toggle.click());
  await act(async () => toggle.click());
  expect(prepare).toHaveBeenCalledTimes(2);
});

it('keeps the form usable and cancels the scheduled copy when closed', async () => {
  const selection = source();
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const prepare = vi.fn(async (signal: AbortSignal) => {
    await pending;
    signal.throwIfAborted();
    return selection.prepare();
  });
  await act(async () => root.render(<FlightDataBundleDialog source={{ ...selection, prepare }} onClose={() => root.render(null)} />));
  expect(host.textContent).toContain('Preparing the bundle flight');
  expect(host.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
  expect(host.querySelector('details')).toBeNull();
  const field = host.querySelector<HTMLInputElement>('fieldset input')!;
  fill(field, 'My altimeter');
  expect(field.value).toBe('My altimeter');
  await click('Close');
  expect(prepare.mock.calls[0]![0].aborted).toBe(true);
  await act(async () => finish());
  expect(saveFile).not.toHaveBeenCalled();
  expect(host.childElementCount).toBe(0);
});

it('sizes the bundle dialog without requiring a :has selector', async () => {
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
  expect(host.querySelector('[role="dialog"]')?.classList.contains('flight-bundle-dialog')).toBe(true);
});

it.each([[44, 44], [null, 150]] as const)('prefills apogee and speed from the newest real flight with typed speed %s', async (typed, expected) => {
  const selection = source();
  const first = { ...recordedFlight('first', selection.run.id), apogeeM: 11, topSpeedMs: 22 };
  const second = { ...recordedFlight('new', selection.run.id), recordedAt: first.recordedAt + 100,
    apogeeM: 33, topSpeedMs: typed, log: recordedLog() };
  const other = { ...recordedFlight('other', 'another-run'), recordedAt: second.recordedAt + 100, apogeeM: 99 };
  await act(async () => root.render(<FlightDataBundleDialog source={{ ...selection, realFlights: [first, second, other] }} onClose={() => {}} />));
  const field = (label: string) => [...host.querySelectorAll('label')].find(el => el.textContent?.startsWith(label))!.querySelector('input')!;
  expect(Number(field('Measured apogee').value)).toBe(33);
  expect(Number(field('Measured max velocity').value)).toBe(expected);
  expect([...host.querySelectorAll('summary')].some(el => el.textContent?.startsWith('real-flights.json'))).toBe(true);
  expect(host.textContent).toContain('A saved real flight or a flight log can give the exact place.');
});

it('requires correction of an invalid prefilled apogee before export', async () => {
  const selection = source();
  const flight = { ...recordedFlight('saved', selection.run.id), apogeeM: null, log: recordedLog(-10) };
  await act(async () => root.render(<FlightDataBundleDialog source={{ ...selection, realFlights: [flight] }} onClose={() => {}} />));
  const invalid = host.querySelector<HTMLInputElement>('input[aria-invalid="true"]');
  expect(invalid?.value).toBe('-10');
  await click('Download ZIP');
  expect(saveFile).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(invalid);
});

it('updates measurement previews without rebuilding the design and flight files on each keystroke', async () => {
  const build = vi.spyOn(bundleService, 'flightDataBundleContents');
  try {
    await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
    const initial = build.mock.calls.length;
    const inputs = host.querySelectorAll<HTMLInputElement>('input[type=text], input:not([type])');
    for (const value of ['A', 'Al', 'Altimeter']) fill(inputs[0]!, value);
    fill(inputs[1]!, '12');
    expect(build).toHaveBeenCalledTimes(initial);
    await click('Download ZIP');
    const files = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
    expect(JSON.parse(strFromU8(files['measurements.json']!))).toMatchObject({ altimeterType: 'Altimeter', apogeeM: 12 });
    expect(strFromU8(files['measurements.json']!)).toBe(host.querySelectorAll('details pre')[5]!.textContent);
  } finally { build.mockRestore(); }
});

it('labels measured values in preferred units and converts them to SI in the preview and ZIP', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ ...DEFAULT_PREFS, units: IMPERIAL_UNITS }));
  try {
    await act(async () => root.render(<PrefsProvider><FlightDataBundleDialog source={source()} onClose={() => {}} /></PrefsProvider>));
    for (const [label, value] of [['Measured apogee above launch (ft)', '100'], ['Measured max velocity (ft/s)', '10'],
      ['As-flown liftoff mass, motor in (oz)', '16']] as const) {
      const found = [...host.querySelectorAll('label')].find(l => l.textContent === label);
      expect(found).toBeDefined();
      const field = found!.control as HTMLInputElement;
      fill(field, value);
    }
    await click('Download ZIP');
    const files = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
    const measurements = JSON.parse(strFromU8(files['measurements.json']!));
    expect(measurements.apogeeM).toBeCloseTo(30.48, 9);
    expect(measurements.maxVelocityMs).toBeCloseTo(3.048, 9);
    expect(measurements.liftoffMassKg).toBeCloseTo(0.45359237, 9);
  } finally { localStorage.removeItem('online-openrocket.prefs.v1'); }
});

it('refuses measurements whose conversion overflows SI rather than exporting null', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ ...DEFAULT_PREFS,
    units: { ...DEFAULT_PREFS.units, altitude: 'km' } }));
  try {
    await act(async () => root.render(<PrefsProvider><FlightDataBundleDialog source={source()} onClose={() => {}} /></PrefsProvider>));
    const field = [...host.querySelectorAll('label')].find(l => l.textContent === 'Measured apogee above launch (km)')!.control as HTMLInputElement;
    fill(field, '1' + '0'.repeat(306));
    await click('Download ZIP');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(saveFile).not.toHaveBeenCalled();
  } finally { localStorage.removeItem('online-openrocket.prefs.v1'); }
});

it.each([['16', '0.454', 0.45359237], ['unreadable', 'unreadable', null]] as const)(
  'Dec21:S3c-4 converts measurement drafts on live unit changes and exports their original SI values (mass %s)', async (massDraft, shownMass, massKg) => {
    const key = 'online-openrocket.prefs.v1';
    localStorage.setItem(key, JSON.stringify({ ...DEFAULT_PREFS, units: IMPERIAL_UNITS }));
    const field = (label: string) => [...host.querySelectorAll('label')].find(l => l.textContent === label)!.control as HTMLInputElement;
    try {
      await act(async () => root.render(<PrefsProvider><FlightDataBundleDialog source={source()} onClose={() => {}} /></PrefsProvider>));
      fill(field('Measured apogee above launch (ft)'), '100.123456');
      fill(field('Measured max velocity (ft/s)'), '10');
      fill(field('As-flown liftoff mass, motor in (oz)'), massDraft);
      const newValue = JSON.stringify({ ...DEFAULT_PREFS, units: { ...IMPERIAL_UNITS, altitude: 'm', velocity: 'm/s', mass: 'kg' } });
      act(() => {
        localStorage.setItem(key, newValue);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
      });
      expect(field('Measured apogee above launch (m)').value).toBe('30.518');
      expect(field('Measured max velocity (m/s)').value).toBe('3.048');
      const mass = field('As-flown liftoff mass, motor in (kg)');
      expect(mass.value).toBe(shownMass);
      if (massKg === null) fill(mass, '');
      await click('Download ZIP');
      const files = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
      const measurements = JSON.parse(strFromU8(files['measurements.json']!));
      expect(measurements.apogeeM).toBeCloseTo(100.123456 * 0.3048, 9);
      expect(measurements.maxVelocityMs).toBeCloseTo(3.048, 9);
      if (massKg === null) expect(measurements.liftoffMassKg).toBeNull();
      else expect(measurements.liftoffMassKg).toBeCloseTo(massKg, 9);
    } finally { localStorage.removeItem(key); }
  });

it.each([
  ['altitude', 'Measured apogee above launch', 'm', 'ft', '1e308', 'apogeeM'],
  ['velocity', 'Measured max velocity', 'm/s', 'ft/s', '1e308', 'maxVelocityMs'],
  ['mass', 'As-flown liftoff mass, motor in', 'kg', 'g', '1e306', 'liftoffMassKg'],
] as const)('Dec21:S3c-4 blocks %s ZIP export when the displayed unit overflows and recovers on switching back',
  async (quantity, label, from, to, draft, measurement) => {
    const key = 'online-openrocket.prefs.v1';
    const setUnit = (unit: string) => act(() => {
      const newValue = JSON.stringify({ ...DEFAULT_PREFS, units: { ...DEFAULT_PREFS.units, [quantity]: unit } });
      localStorage.setItem(key, newValue);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
    });
    const field = (unit: string) => [...host.querySelectorAll('label')].find(l => l.textContent === `${label} (${unit})`)!.control as HTMLInputElement;
    try {
      setUnit(from);
      await act(async () => root.render(<PrefsProvider><FlightDataBundleDialog source={source()} onClose={() => {}} /></PrefsProvider>));
      fill(field(from), draft);
      expect(field(from).getAttribute('aria-invalid')).toBe('false');

      setUnit(to);
      await click('Download ZIP');
      expect(saveFile).not.toHaveBeenCalled();
      const invalid = field(to);
      expect(invalid.getAttribute('aria-invalid')).toBe('true');
      expect(document.getElementById(invalid.getAttribute('aria-describedby')!)?.textContent).toContain('too large to show in the current unit');
      const alert = host.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain('too large to show in the current unit');
      expect(document.activeElement).toBe(invalid);

      setUnit(from);
      expect(field(from)).toBe(invalid);
      expect(field(from).value).toBe(draft);
      expect(field(from).getAttribute('aria-invalid')).toBe('false');
      expect(alert?.textContent).toBe('');
      await click('Download ZIP');
      const files = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
      expect(JSON.parse(strFromU8(files['measurements.json']!))[measurement]).toBe(Number(draft));
    } finally { localStorage.removeItem(key); }
  });
it('W4-r24 keeps focus in the dialog and updates an established status region while reading an attachment', async () => {
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
  const regions = new Set(host.querySelectorAll('[role="status"]'));
  const file = new File(['test'], 'log.csv');
  let release!: (v: ArrayBuffer) => void;
  Object.defineProperty(file, 'arrayBuffer', { value: () => new Promise<ArrayBuffer>(resolve => { release = resolve; }) });
  const input = host.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.focus();
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  const reading = [...host.querySelectorAll('[role="status"]')].find(el => el.textContent?.includes('Reading'))!;
  expect(regions.has(reading)).toBe(true);
  expect(reading.classList.contains('sr-only')).toBe(false);
  expect(input.disabled).toBe(true);
  expect(document.activeElement).toBe([...host.querySelectorAll('button')].find(b => b.textContent === 'Close'));
  await act(async () => { release(new ArrayBuffer(0)); });
  expect(reading.textContent).toBe('');
  expect(reading.classList.contains('sr-only')).toBe(true);
  const omit = [...host.querySelectorAll('button')].find(b => b.textContent === 'Leave out attachment')!;
  omit.focus();
  await click('Leave out attachment');
  expect(omit.isConnected).toBe(false);
  expect(document.activeElement).toBe(input);
});

it.each(['submit', 'form input'])('W4-r24 keeps focus in the dialog while the %s is disabled during ZIP export', async origin => {
  let finish!: (outcome: SaveOutcome) => void;
  vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
  const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  (origin === 'submit' ? submit : host.querySelector<HTMLInputElement>('fieldset input')!).focus();
  await click('Download ZIP');
  expect(submit.disabled).toBe(true);
  expect(document.activeElement).toBe([...host.querySelectorAll('button')].find(b => b.textContent === 'Close'));
  await act(async () => finish({ kind: 'cancelled' }));
});

it.each(['run', 'summary', 'design'] as const)('credits profile-only weather in the %s with place credit governed by consent', async location => {
  const x = source();
  const launch = { ...x.design.launch, windLevels: [{ altitude: 0, speed: 3, direction: 0 }],
    windProfileSource: { kind: 'open-meteo' as const, place: 'Test site', method: 'search' as const,
      validUnix: 1700000000, surfaceFromDeg: 20 } };
  await act(async () => root.render(<FlightDataBundleDialog source={{ ...x,
    ...(location === 'run' ? { run: { ...x.run, exportContext: runExportContext(launch) } }
      : location === 'summary' ? { run: { ...x.run, windLevels: launch.windLevels, windProfileSource: launch.windProfileSource } }
      : { design: { ...x.design, launch } }),
  }} onClose={() => {}} />));
  const credit = () => host.querySelector('a[href="https://open-meteo.com/"]');
  const places = () => host.querySelector('a[href="https://www.geonames.org/"]');
  expect(credit()).not.toBeNull();
  expect(places()).toBeNull();
  act(() => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  expect(credit()).not.toBeNull();
  expect(places()).not.toBeNull();
});

it('previews exact members, defaults coordinates off and exports the selected row without sending anything', async () => {
  const close = vi.fn();
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={close} />));
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
  expect(host.textContent).toContain('design changed');
  expect(host.textContent).toContain('not recorded');
  expect(host.querySelectorAll('details')).toHaveLength(7);
  await click('Download ZIP');
  const [blob, options] = vi.mocked(saveFile).mock.calls[0]!;
  expect(options.suggestedName).toMatch(/^Test-flight-data-bundle-\d{4}-\d\d-\d\d_\d{4}\.zip$/);
  const files = unzipSync(new Uint8Array(await (blob as Blob).arrayBuffer()));
  expect(Object.values(files).map(f => strFromU8(f)).join('\n')).not.toContain('61.234567');
  expect(JSON.parse(strFromU8(files['run.json']!)).id).toBe('chosen');
  expect(close).not.toHaveBeenCalled(); // cancelled picker preserves the form
  await act(async () => { host.querySelector('[role=dialog]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(close).toHaveBeenCalledTimes(1);
});

it('names the ZIP for the minute of the export, not for the minute in which the dialog was opened', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 27, 16, 41, 59) });
  try {
    await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
    vi.setSystemTime(new Date(2026, 11, 27, 16, 58));
    await click('Download ZIP');
  } finally { vi.useRealTimers(); }
  expect(vi.mocked(saveFile).mock.calls[0]![1].suggestedName).toBe('Test-flight-data-bundle-2026-12-27_1658.zip');
});

it('keeps failed save errors in the dialog and accepts missing measurements as unknown', async () => {
  vi.mocked(saveFile).mockRejectedValueOnce(new Error('Disk unavailable'));
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
  await click('Download ZIP');
  expect(host.querySelector('[role=alert]')!.textContent).toContain('Disk unavailable');
  expect(host.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(false);
});

it('O2 names the fallback ZIP inside the open bundle dialog', async () => {
  vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'downloaded', name: 'Test-flight-data-bundle.zip', fellBack: 'disk full' });
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
  await click('Download ZIP');
  const status = [...host.querySelectorAll('[role="dialog"] [role="status"]')]
    .find(region => region.textContent?.includes('disk full'));
  expect(status?.textContent).toContain('Test-flight-data-bundle.zip');
  expect(status?.textContent).toContain('You can attach it to a message or forum post.');
});

it('O2 forwards a bundle fallback to the listener captured before closing', async () => {
  let finish!: (outcome: SaveOutcome) => void;
  vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const outside = vi.fn();
  const unsubscribe = onExportDownloadFallback(() => outside);
  const close = () => root.render(null);
  try {
    await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={close} />));
    await click('Download ZIP');
    await click('Close');
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    unsubscribe();
    await act(async () => finish({ kind: 'downloaded', name: 'bundle.zip', fellBack: 'disk full' }));
    expect(outside).toHaveBeenCalledWith(expect.stringMatching(/disk full.*bundle\.zip/));
  } finally {
    unsubscribe();
  }
});

it('requires correction for invalid measurements while keeping the preview mounted, and accepts comma-decimal SI values and explicit coordinate consent', async () => {
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
  const apogee = [...host.querySelectorAll('label')].find(l => l.textContent?.startsWith('Measured apogee'))!.control as HTMLInputElement;
  fill(apogee, '-2');
  expect(host.querySelectorAll('details')).toHaveLength(7);
  expect(host.textContent).not.toContain('Preview unavailable');
  await click('Download ZIP');
  expect(saveFile).not.toHaveBeenCalled();
  expect(apogee.getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(apogee);
  fill(apogee, '.');
  expect(host.querySelectorAll('details')).toHaveLength(7);
  expect(apogee.getAttribute('aria-invalid')).toBe('true');
  fill(apogee, '111,5');
  expect(apogee.getAttribute('aria-invalid')).toBe('false');
  act(() => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click('Download ZIP');
  const files = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
  expect(JSON.parse(strFromU8(files['measurements.json']!)).apogeeM).toBe(111.5);
  expect(strFromU8(files['design.ork']!)).toContain('<launchlatitude>61.234567</launchlatitude>');
});

it('explains ambiguous separators at the field and after a refused download', async () => {
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
  const mass = [...host.querySelectorAll('label')].find(l => l.textContent?.startsWith('As-flown liftoff mass'))!.control as HTMLInputElement;
  fill(mass, LOCALE_DECIMAL_COMMA ? '1.234' : '1,500');
  expect(mass.getAttribute('aria-invalid')).toBe('true');
  expect(host.querySelector('#bundle-number-error')!.textContent).toContain('without thousands separators');
  expect(host.querySelector('#bundle-number-error')!.textContent).toContain('1.5 or 1,5');
  await click('Download ZIP');
  expect(saveFile).not.toHaveBeenCalled();
  expect(host.querySelector('[role=alert]')!.textContent).toBe(host.querySelector('#bundle-number-error')!.textContent);
  expect(document.activeElement).toBe(mass);
});

it('Dec21:S3c-4 clears a refused measurement alert when the field is edited', async () => {
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
  const apogee = [...host.querySelectorAll('label')].find(l => l.textContent?.startsWith('Measured apogee'))!.control as HTMLInputElement;
  const alert = host.querySelector('[role=alert]')!;
  fill(apogee, 'abc');
  await click('Download ZIP');
  expect(alert.textContent).toContain('Enter zero or a positive number');
  fill(apogee, '300');
  expect(alert.textContent).toBe('');
  fill(apogee, '300x');
  expect(alert.textContent).toBe('');
  expect(apogee.getAttribute('aria-describedby')).toBe('bundle-number-error');
});

it('reads only the chosen attachment, previews it, and lets the flyer leave it out', async () => {
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
  const input = host.querySelector<HTMLInputElement>('input[type=file]')!;
  const file = new File([new Uint8Array([0, 255, 42])], 'flight.log');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(host.textContent).toContain('attachment/flight.log');
  expect(host.textContent).toContain('A saved real flight or a flight log can give the exact place.');
  await click('Download ZIP');
  const files = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
  expect(files['attachment/flight.log']).toEqual(new Uint8Array([0, 255, 42]));
  await click('Leave out attachment');
  expect(host.textContent).not.toContain('attachment/flight.log');
  expect(host.textContent).not.toContain('A saved real flight or a flight log can give the exact place.');
  Object.defineProperty(input, 'files', { value: [{ name: 'large.log', size: 26 * 1024 * 1024 }], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(host.querySelector('[role=alert]')!.textContent).toContain('no larger than 25 MiB');
  // Dec21:S3c-4: editing a measurement clears a refused measurement only, not this message.
  fill([...host.querySelectorAll('label')].find(l => l.textContent?.startsWith('Measured apogee'))!.control as HTMLInputElement, '300');
  expect(host.querySelector('[role=alert]')!.textContent).toContain('no larger than 25 MiB');
  Object.defineProperty(input, 'files', { value: [{ name: 'unreadable.log', size: 1, arrayBuffer: () => Promise.reject(new Error('read failed')) }], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(host.querySelector('[role=alert]')!.textContent).toContain('Could not read that file');
});

it('resets a failed native selection so the same file can be retried without losing measurements', async () => {
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
  const apogee = [...host.querySelectorAll('label')].find(l => l.textContent?.startsWith('Measured apogee'))!.control as HTMLInputElement;
  fill(apogee, '111.5');
  const input = host.querySelector<HTMLInputElement>('input[type=file]')!;
  const file = new File([new Uint8Array([0, 255, 42])], 'flight.log');
  const read = file.arrayBuffer.bind(file);
  let unavailable = true;
  Object.defineProperty(file, 'arrayBuffer', { value: () => unavailable ? Promise.reject(new Error('drive unavailable')) : read() });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  // Emulate the browser-owned fake path; scripts cannot set a nonempty file value.
  Object.defineProperty(input, 'value', { value: 'C:\\fakepath\\flight.log', writable: true, configurable: true });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  expect(host.querySelector('[role=alert]')!.textContent).toContain('Could not read that file');
  expect(input.value).toBe('');
  expect(apogee.value).toBe('111.5');
  expect(input.disabled).toBe(false);
  unavailable = false;
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  await click('Download ZIP');
  const files = unzipSync(new Uint8Array(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).arrayBuffer()));
  expect(files['attachment/flight.log']).toEqual(new Uint8Array([0, 255, 42]));
  expect(JSON.parse(strFromU8(files['measurements.json']!)).apogeeM).toBe(111.5);
});

it('refuses a hex measurement rather than exporting it as decimal (closure audit of v0.194, row C)', async () => {
  await act(async () => root.render(<FlightDataBundleDialog source={source()} onClose={() => {}} />));
  const apogee = [...host.querySelectorAll('label')].find(l => l.textContent?.startsWith('Measured apogee'))!.control as HTMLInputElement;
  fill(apogee, '0x10');
  expect(apogee.getAttribute('aria-invalid')).toBe('true');
  await click('Download ZIP');
  expect(saveFile).not.toHaveBeenCalled();
  fill(apogee, '16');
  expect(apogee.getAttribute('aria-invalid')).toBe('false');
});

it('names a stored run with no motor as "Unknown motor"', async () => {
  localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify([{ ...source().run, motor: 7, manufacturer: undefined }]));
  const [run] = loadRuns();
  await act(async () => root.render(<FlightDataBundleDialog source={{ ...source(), run: run! }} onClose={() => {}} />));
  const selected = [...host.querySelectorAll('p')].find(p => p.textContent?.startsWith('Selected run:'))!;
  expect(selected.querySelector('strong')!.textContent).toBe('Chosen run · Unknown motor');
  localStorage.clear();
});
