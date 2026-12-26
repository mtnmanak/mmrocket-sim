// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './App.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import type { SessionState } from './services/session.js';
import { exportOrk } from './services/orkFile.js';
import { encodeShareFragment } from './services/shareLink.js';
import { DEFAULT_CONDITIONS, type LaunchConditions } from './components/LaunchPanel.js';
import { applyProposal, beforeOf, carrySigmaEstimate, carryWeatherProvenance, withSigmaEstimate, type WeatherSnapshot } from './services/weatherSnapshot.js';
import { kernelWindProfile } from './services/windProfile.js';
import { coordinatesLabel } from './services/coordinates.js';
import { ymdInZone } from './services/openMeteo.js';
import { APP_VERSION } from './version.js';
import * as weatherDialog from './components/WeatherDialog.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The input whose label's own words (the unit chip left out) start with
 * `words`, through the label's real association (`label.control`): a Launch
 * conditions box is named by its visible label alone.
 */
function labelledBox(root: ParentNode, words: string): HTMLInputElement | undefined {
  const own = (l: HTMLLabelElement) => {
    const c = l.cloneNode(true) as HTMLLabelElement;
    c.querySelectorAll('select').forEach((x) => x.remove());
    return (c.textContent ?? '').replace(/\s+/g, ' ').trim();
  };
  const label = [...root.querySelectorAll('label')].find((l) => own(l).startsWith(words));
  return (label?.control as HTMLInputElement | null) ?? undefined;
}

// happy-dom has no canvas (the same stub App.session.test.tsx uses).
const ctx2d = new Proxy({}, {
  get: (_t, prop) => (prop === 'measureText' ? () => ({ width: 0 }) : () => undefined),
});
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;

/**
 * The weather record's life in App (weather build, step 3): restored from the
 * autosave with the launch conditions it describes, and dropped when an opened
 * design — here a share link — brings launch conditions of its own. The whole
 * App, mounted, with fetch stubbed to fail as it would offline: nothing here
 * asks Open-Meteo anything.
 */

const SESSION_KEY = 'online-openrocket.session.v1';
const SNAP: WeatherSnapshot = {
  v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
  place: { label: 'Gerlach, Nevada, US', latitudeDeg: 40.65157, longitudeDeg: -119.35519, method: 'search' },
  grid: { latitudeDeg: 40.66386, longitudeDeg: -119.35593 },
  demElevationM: 1202, forAltitudeM: 1202, timezone: 'America/Los_Angeles',
  validUnix: Date.UTC(2026, 8, 26, 21) / 1000, retrievedAt: '2026-09-22T18:00:00.000Z',
  fetched: { temperatureC: 23.3, pressureHPa: 877.2, windSpeedMs: 1.75, windGustMs: 4.6, windFromDeg: 294 },
  applied: { temperatureC: 23.3, pressureHPa: 877.2, launchAltitudeM: 1202 },
  before: { temperatureC: null, pressureHPa: null, launchAltitudeM: 0 },
};
const APPLIED: LaunchConditions = { ...DEFAULT_CONDITIONS, temperatureC: 23.3, pressureHPa: 877.2, launchAltitudeM: 1202 };

let mounted: { root: Root; host: HTMLElement }[] = [];
const settle = async (ms = 0) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
async function waitFor(pred: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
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
const stored = (): SessionState | null => {
  const raw = localStorage.getItem(SESSION_KEY);
  return raw ? JSON.parse(raw) as SessionState : null;
};

beforeEach(() => {
  localStorage.clear();
  // The Motors & Configuration workspace, where the Launch panel lives; tour off.
  localStorage.setItem('online-openrocket.workspace.v1', 'motors');
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    tree: { name: 'Mine', components: [] }, launch: APPLIED, weather: SNAP, appVersion: APP_VERSION, savedAt: Date.now(),
  }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
});

afterEach(async () => {
  for (const { root, host } of mounted) {
    await act(async () => { root.unmount(); });
    host.remove();
  }
  mounted = [];
  flushTestAutosave();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', window.location.pathname);
});

describe('applied weather across a reload and an open', () => {
  it('Dec21:BX-22 keeps the weather source and Undo when only a RockSim guide is taken', async () => {
    const xml = `<RockSimDocument><DesignInformation><RocketDesign><Name>Guide only</Name><StageCount>1</StageCount>
      <Stage3Parts><BodyTube><Len>300</Len><OD>54</OD><ID>52</ID></BodyTube></Stage3Parts>
      </RocketDesign></DesignInformation><SimulationResultsList><SimulationResults>
      <LaunchLatitude>40</LaunchLatitude><LaunchLongitude>0</LaunchLongitude><LaunchGuideLen>2000</LaunchGuideLen>
      </SimulationResults></SimulationResultsList></RockSimDocument>`;
    const host = await mountApp();
    const picker = host.querySelector<HTMLInputElement>('[aria-label="Open a design file"]')!;
    Object.defineProperty(picker, 'files', { value: [new File([xml], 'Guide.rkt')] });
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
    const discard = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Open without saving'));
    if (discard) await act(async () => discard.click());
    await waitFor(() => host.querySelector('.vitals-item-name')?.textContent?.includes('Guide only') === true, 'RockSim open');
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(stored()?.launch.launchRodLengthM).toBe(2);
    expect(stored()?.weather?.place.label).toBe(SNAP.place.label);
    const undo = [...host.querySelectorAll<HTMLButtonElement>('[data-weather="strip"] button')].find(b => b.textContent === 'Undo');
    expect(undo).toBeDefined();
    await act(async () => undo!.click());
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(stored()?.launch).toMatchObject({ launchRodLengthM: 2, temperatureC: SNAP.before.temperatureC });
  });

  it('W4-r42(a) credits independently sourced winds aloft and does not reuse only the surface weather', async () => {
    const archive = { ...SNAP, endpoint: 'archive' as const, validUnix: Date.UTC(2025, 5, 14, 21) / 1000 };
    const launch = { ...APPLIED, launchAltitudeM: 1300, windAverage: 4,
      windLevels: [{ altitude: 0, speed: 4, direction: 0 }, { altitude: 100, speed: 6, direction: 0 }],
      windProfileSource: { kind: 'open-meteo', place: 'Another field', method: 'search',
        validUnix: SNAP.validUnix, surfaceFromDeg: 20 } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: { name: 'Mine', components: [] }, launch, weather: archive, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const dialog = vi.spyOn(weatherDialog, 'WeatherDialog').mockReturnValue(<></>);
    const host = await mountApp();
    const strip = host.querySelector('[data-weather="strip"]')!;
    expect.soft(strip.textContent).toContain('Mixed weather sources');
    expect.soft(strip.textContent).toContain('Temperature and Station pressure from Gerlach, Nevada, US (ERA5 reanalysis');
    expect.soft(strip.textContent).toContain('Winds aloft from Another field');
    expect.soft([...strip.querySelectorAll('button')].some(b => b.textContent === 'Fetch again')).toBe(false);
    await act(async () => host.querySelector<HTMLButtonElement>('.weather-btn')!.click());
    expect.soft(dialog.mock.lastCall![0].initialPlace).toBeNull();
    expect.soft(dialog.mock.lastCall![0].initialHour).toBeNull();
    await act(async () => dialog.mock.lastCall![0].onClose());
    const fly = [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')].find(b => b.textContent?.trim() === 'Fly')!;
    await act(async () => fly.click());
    expect.soft(host.querySelector('.fly-weather')?.textContent).toContain('Winds aloft from Another field');
    expect(host.querySelector('.fly-weather')?.textContent).toContain('Temperature and Station pressure from Gerlach, Nevada, US (ERA5 reanalysis');
  });

  it.each(['same coordinate label', 'matching archive air', 'legacy retained air'] as const)(
    'W4-r42(a) keeps aloft credit and leaves the weather picker unseeded with %s', async scenario => {
      const legacyAir = scenario === 'legacy retained air';
      const label = coordinatesLabel(40.0004, -119);
      const endpoint = scenario === 'matching archive air' ? 'archive' : 'forecast';
      const weather: WeatherSnapshot = {
        ...SNAP, endpoint, place: { latitudeDeg: 40.0001, longitudeDeg: -119,
          label: coordinatesLabel(40.0001, -119), method: 'coordinates' },
        applied: legacyAir ? {} : { temperatureC: APPLIED.temperatureC! },
        retainedAir: legacyAir ? { pressureHPa: { value: APPLIED.pressureHPa!, forAltitudeM: SNAP.forAltitudeM, endpoint } } : undefined,
      };
      expect(weather.place.label).toBe(label);
      const launch: LaunchConditions = { ...APPLIED, launchAltitudeM: 1300, windAverage: 4,
        windLevels: [{ altitude: 0, speed: 4, direction: 0 }, { altitude: 100, speed: 6, direction: 0 }],
        windProfileSource: { kind: 'open-meteo', place: label, method: 'coordinates',
          validUnix: SNAP.validUnix, surfaceFromDeg: SNAP.fetched.windFromDeg!,
          ...(scenario === 'same coordinate label' ? { retrievedAt: '2026-09-22T18:05:00.000Z' } : {}) } };
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        tree: { name: 'Mine', components: [] }, launch, weather, appVersion: APP_VERSION, savedAt: Date.now(),
      }));
      const dialog = vi.spyOn(weatherDialog, 'WeatherDialog').mockReturnValue(<></>);
      const host = await mountApp();
      const strip = host.querySelector('[data-weather="strip"]')!;
      expect.soft(strip.textContent?.includes('Mixed weather sources')).toBe(!legacyAir);
      expect.soft(strip.textContent).toContain(`Winds aloft from ${label}`);
      expect.soft(strip.textContent).toContain('Use Get weather to choose the place and time.');
      expect.soft([...strip.querySelectorAll('button')].some(b => b.textContent === 'Fetch again')).toBe(false);
      await act(async () => host.querySelector<HTMLButtonElement>('.weather-btn')!.click());
      expect.soft(dialog.mock.lastCall![0].initialPlace).toBeNull();
      expect(dialog.mock.lastCall![0].initialHour).toBeNull();
    },
  );

  it('Dec21:S7d-g1 opens Get weather at a shared place without reusing either hour', async () => {
    const first = { ...SNAP, applied: { temperatureC: 23.3 } };
    const launch = applyProposal({ ...DEFAULT_CONDITIONS, launchAltitudeM: 1524 }, first.applied);
    const patch = { windAverage: 4 };
    const later = { ...SNAP, place: { ...SNAP.place, method: 'coordinates' as const, label: 'Design site' },
      applied: patch, before: beforeOf(launch, patch), validUnix: SNAP.validUnix + 3600 };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: { name: 'Mine', components: [] }, launch: applyProposal(launch, patch),
      weather: carryWeatherProvenance(first, later, launch), appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const dialog = vi.spyOn(weatherDialog, 'WeatherDialog').mockReturnValue(<></>);
    const host = await mountApp();
    const strip = host.querySelector('[data-weather="strip"]')!;
    expect(strip.textContent).toContain('Mixed weather sources.');
    expect(strip.textContent).toContain('Use Get weather to choose the place and time.');
    expect([...strip.querySelectorAll('button')].some(b => b.textContent === 'Fetch again')).toBe(false);
    await act(async () => host.querySelector<HTMLButtonElement>('.weather-btn')!.click());
    expect(dialog.mock.lastCall![0].initialPlace).toMatchObject(later.place);
    expect(dialog.mock.lastCall![0].initialHour).toBeNull();
  });

  it.each(['Undo', 'edit'] as const)('W4-r42(a) groups retained air and winds aloft from the same fetch after %s', async action => {
    const applied: WeatherSnapshot['applied'] = {
      temperatureC: 23.3, windAverage: 4,
      windLevels: [{ altitude: 0, speed: 4, direction: 0 }, { altitude: 100, speed: 6, direction: 0 }],
      windProfileSource: { kind: 'open-meteo', place: SNAP.place.label, method: SNAP.place.method,
        validUnix: SNAP.validUnix, surfaceFromDeg: SNAP.fetched.windFromDeg!,
        ...(action === 'edit' ? { retrievedAt: SNAP.retrievedAt } : {}) },
    };
    const starting = { ...DEFAULT_CONDITIONS, launchAltitudeM: 1300 };
    const first: WeatherSnapshot = { ...SNAP, applied, before: beforeOf(starting, applied) };
    const launch = applyProposal(starting, applied);
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: { name: 'Mine', components: [] }, launch, weather: first, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const dialog = vi.spyOn(weatherDialog, 'WeatherDialog').mockReturnValue(<></>);
    const host = await mountApp();
    await act(async () => host.querySelector<HTMLButtonElement>('.weather-btn')!.click());
    const { onApply, onClose } = dialog.mock.lastCall![0];
    const patch = action === 'Undo' ? { temperatureC: 19 } : { pressureHPa: 850 };
    await act(async () => onApply(patch, {
      ...SNAP, place: { ...SNAP.place, label: 'Place B' },
      validUnix: SNAP.validUnix + 86400, retrievedAt: '2026-09-23T18:00:00.000Z',
      applied: patch, before: beforeOf(launch, patch),
    }));
    await act(async () => onClose());
    const strip = host.querySelector('[data-weather="strip"]')!;
    const button = (label: string) => [...strip.querySelectorAll('button')].find(b => b.textContent === label);
    if (action === 'Undo') {
      await act(async () => button('Undo')!.click());
      expect(button('Undo')).toBeUndefined();
    } else {
      const box = labelledBox(host, 'Station pressure')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, '');
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      });
    }
    const receipt = strip.querySelector('[data-weather="status"]')?.textContent;
    expect.soft(receipt).toContain(SNAP.place.label);
    expect.soft(receipt).not.toContain('Mixed weather sources');
    expect.soft(receipt).not.toContain('Place B');
    const fetchAgain = button('Fetch again');
    expect.soft(fetchAgain).toBeDefined();
    await act(async () => (fetchAgain ?? host.querySelector<HTMLButtonElement>('.weather-btn')!).click());
    expect.soft(dialog.mock.lastCall![0].initialPlace).toMatchObject(SNAP.place);
    expect(dialog.mock.lastCall![0].initialHour).toEqual({ validUnix: SNAP.validUnix, timezone: SNAP.timezone });
  });

  it.each(['fresh place', 'cleared pressure', 'edited pressure', 'later wind', 'gust estimate'] as const)('W4-r18(a) credits the surviving weather after Undo (%s)', async scenario => {
    const temperature = { temperatureC: 23.3 };
    const pressure = { pressureHPa: 850 };
    const gust = scenario === 'gust estimate';
    const first: WeatherSnapshot = { ...SNAP,
      place: scenario === 'later wind' || gust ? { ...SNAP.place, method: 'coordinates' } : SNAP.place,
      applied: temperature, before: beforeOf(DEFAULT_CONDITIONS, temperature) };
    const firstLaunch = applyProposal(gust ? { ...DEFAULT_CONDITIONS, windAverage: SNAP.fetched.windSpeedMs! } : DEFAULT_CONDITIONS, temperature);
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: { name: 'Mine', components: [] }, launch: firstLaunch, weather: first, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const realDialog = weatherDialog.WeatherDialog;
    const dialog = vi.spyOn(weatherDialog, 'WeatherDialog').mockReturnValue(<></>);
    const host = await mountApp();
    await act(async () => host.querySelector<HTMLButtonElement>('.weather-btn')!.click());
    const apply = dialog.mock.lastCall![0].onApply;
    const second: WeatherSnapshot = {
      ...SNAP, place: { ...SNAP.place, method: gust ? 'search' : 'coordinates', label: 'Place B', latitudeDeg: 42, longitudeDeg: -120 },
      validUnix: SNAP.validUnix + 86400, retrievedAt: '2026-09-23T18:00:00.000Z',
      applied: pressure, before: beforeOf(firstLaunch, pressure),
    };
    await act(async () => apply(pressure, second));
    const both = { temperatureC: 19, pressureHPa: 900 };
    await act(async () => apply(both, {
      ...SNAP, place: { ...SNAP.place, label: 'Place C' },
      retrievedAt: '2026-09-24T18:00:00.000Z', applied: both,
      before: beforeOf(applyProposal(firstLaunch, pressure), both),
    }));
    const strip = host.querySelector('[data-weather="strip"]')!;
    await act(async () => [...strip.querySelectorAll('button')].find(b => b.textContent === 'Undo')!.click());
    const status = () => strip.querySelector('[data-weather="status"]')?.textContent;
    const temperaturePlace = scenario === 'later wind' || gust ? '40.652' : 'Gerlach';
    expect(status()).toContain('Mixed weather sources');
    expect(status()).toContain(`Temperature from ${temperaturePlace}`);
    expect(status()).toContain(`Station pressure from ${gust ? 'Place B' : '42.000'}`);
    expect(strip.textContent?.includes('GeoNames')).toBe(scenario !== 'later wind');
    expect(strip.querySelector('[data-weather="stale"]')).not.toBeNull();
    expect([...strip.querySelectorAll('button')].some(b => b.textContent === 'Fetch again')).toBe(false);
    window.dispatchEvent(new Event('pagehide'));
    expect(stored()?.launch).toMatchObject({ ...temperature, ...pressure });
    const pressureChanged = scenario === 'cleared pressure' || scenario === 'edited pressure' || gust;
    if (scenario === 'fresh place') {
      await act(async () => dialog.mock.lastCall![0].onClose());
      dialog.mockImplementation(realDialog);
      await act(async () => host.querySelector<HTMLButtonElement>('.weather-btn')!.click());
      expect(host.querySelector('.weather-dialog')).not.toBeNull();
      expect(host.querySelector('.weather-chosen')).toBeNull();
      await act(async () => dialog.mock.lastCall![0].onClose());
    } else if (pressureChanged) {
      const box = labelledBox(host, 'Station pressure')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, scenario === 'edited pressure' ? '900' : '');
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      });
      window.dispatchEvent(new Event('pagehide'));
      expect(stored()?.launch.pressureHPa).not.toBe(pressure.pressureHPa);
      expect(status()).toContain(`Temperature from ${temperaturePlace}`);
      expect(status()).not.toContain('42.000');
      await act(async () => dialog.mock.lastCall![0].onClose());
      if (gust) {
        expect(status()).not.toContain('Place B');
        expect(strip.textContent).not.toContain('GeoNames');
        const estimate = host.querySelector<HTMLButtonElement>('.gust-estimate button')!;
        expect(estimate.textContent).toBe('Estimate from forecast gust');
        await act(async () => estimate.click());
        expect(status()).toMatch(/Mixed weather sources.*Temperature from 40\.652.*Place B/);
        expect(strip.textContent).toContain('GeoNames');
        expect([...strip.querySelectorAll('button')].some(b => b.textContent === 'Fetch again')).toBe(false);
        await act(async () => host.querySelector<HTMLButtonElement>('.weather-btn')!.click());
        expect(dialog.mock.lastCall![0].initialPlace).toBeNull();
        expect(dialog.mock.lastCall![0].initialHour).toBeNull();
      } else {
        expect(strip.textContent).toContain('GeoNames');
        await act(async () => [...strip.querySelectorAll('button')].find(b => b.textContent === 'Fetch again')!.click());
        expect(dialog.mock.lastCall![0].initialPlace).toMatchObject(first.place);
        expect(dialog.mock.lastCall![0].initialHour).toEqual({ validUnix: first.validUnix, timezone: first.timezone });
      }
      await act(async () => dialog.mock.lastCall![0].onClose());
    } else {
      const wind = { windAverage: 2.5 };
      await act(async () => apply(wind, {
        ...SNAP, place: { ...SNAP.place, label: 'Place C' },
        retrievedAt: '2026-09-25T18:00:00.000Z', applied: wind,
        before: beforeOf(applyProposal(firstLaunch, pressure), wind),
      }));
      expect(status()).toMatch(/Temperature from 40\.652.*Station pressure from 42\.000.*Place C/);
      expect(strip.textContent).toContain('GeoNames');
    }
    const fly = [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')].find(b => b.textContent?.trim() === 'Fly')!;
    await act(async () => fly.click());
    const flyReceipt = host.querySelector('.fly-weather')?.textContent;
    expect(flyReceipt).toContain(`Temperature from ${temperaturePlace}`);
    expect(flyReceipt).toContain('GeoNames');
    if (pressureChanged) expect(flyReceipt).not.toContain('42.000');
    else expect(flyReceipt).toContain('Station pressure from 42.000');
    if (scenario === 'later wind') expect(flyReceipt).toContain('Place C');
    if (gust) expect(flyReceipt).toContain('Place B');
  });

  it.each([false, true])('S7d-2 Undo restores the earlier air source (overwrites air %s)', async replacesAir => {
    const first: WeatherSnapshot = { ...SNAP, endpoint: 'archive' };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: { name: 'Mine', components: [] }, launch: APPLIED, weather: first, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const realDialog = weatherDialog.WeatherDialog;
    let apply: Parameters<typeof realDialog>[0]['onApply'] | undefined;
    vi.spyOn(weatherDialog, 'WeatherDialog').mockImplementation(props => {
      apply = props.onApply;
      return realDialog(props);
    });
    let host = await mountApp();
    await act(async () => host.querySelector<HTMLButtonElement>('.weather-btn')!.click());
    const patch = { launchAltitudeM: 1500, ...(replacesAir ? { temperatureC: 25, pressureHPa: 850 } : {}) };
    const second: WeatherSnapshot = { ...SNAP, place: { ...SNAP.place, label: 'Place B' },
      forAltitudeM: 1500, validUnix: SNAP.validUnix + 86400, retrievedAt: '2026-12-08T09:00:00.000Z',
      applied: patch, before: beforeOf(APPLIED, patch) };
    await act(async () => apply!(patch, second));
    const appliedStatus = host.querySelector('[data-weather="status"]')?.textContent;
    expect(appliedStatus).toContain(replacesAir ? 'Forecast for Place B' : 'Site altitude from Place B');
    if (!replacesAir) {
      expect(appliedStatus).not.toContain('Mixed weather sources');
      expect(appliedStatus).toMatch(/^Temperature and Station pressure from Gerlach.*Site altitude from Place B\.$/);
    }
    if (replacesAir) {
      const altitude = labelledBox(host, 'Site altitude')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(altitude, '6000');
        altitude.dispatchEvent(new Event('input', { bubbles: true }));
        altitude.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      });
      window.dispatchEvent(new Event('pagehide'));
      expect(stored()!.launch.launchAltitudeM).not.toBe(patch.launchAltitudeM);
      const previous = mounted.pop()!;
      await act(async () => previous.root.unmount());
      previous.host.remove();
      host = await mountApp();
    }
    const undo = [...host.querySelectorAll<HTMLButtonElement>('[data-weather="strip"] button')].find(b => b.textContent === 'Undo')!;
    await act(async () => undo.click());
    const status = host.querySelector('[data-weather="status"]')?.textContent;
    expect(status).toContain('ERA5 reanalysis for Gerlach');
    expect(status).not.toContain('Place B');
    expect(host.querySelector('[data-weather="stale"]') !== null).toBe(replacesAir);
    window.dispatchEvent(new Event('pagehide'));
    expect(stored()?.weather).toMatchObject({ place: first.place, validUnix: first.validUnix, retrievedAt: first.retrievedAt });
    expect(stored()?.launch).toMatchObject({ temperatureC: APPLIED.temperatureC, pressureHPa: APPLIED.pressureHPa });
    const fly = [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')].find(b => b.textContent?.trim() === 'Fly')!;
    await act(async () => fly.click());
    expect(host.querySelector('.fly-weather')?.textContent).toContain('ERA5 reanalysis for Gerlach');
  });

  it.each(['Fly', 'Undo'] as const)('S7d-2 keeps the retained-air warning on %s after a second Apply', async surface => {
    const realDialog = weatherDialog.WeatherDialog;
    let apply: Parameters<typeof realDialog>[0]['onApply'] | undefined;
    vi.spyOn(weatherDialog, 'WeatherDialog').mockImplementation(props => {
      apply = props.onApply;
      return realDialog(props);
    });
    const host = await mountApp();
    const workspace = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')]
      .find(b => b.textContent?.trim() === label)!;
    if (surface === 'Fly') await act(async () => workspace('Fly').click());
    await act(async () => host.querySelector<HTMLButtonElement>('.weather-btn')!.click());
    const patch = { launchAltitudeM: 1524 };
    await act(async () => apply!(patch, { ...SNAP, forAltitudeM: patch.launchAltitudeM, applied: patch, before: beforeOf(APPLIED, patch) }));
    const warning = 'The launch still uses weather values for a previous altitude.';
    if (surface === 'Fly') {
      expect(host.querySelector('.fly-weather')?.textContent).toContain(warning);
    } else {
      const stale = () => host.querySelector('[data-weather="stale"]')?.textContent;
      expect(stale()).toContain(warning);
      const altitude = labelledBox(host, 'Site altitude')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(altitude, '6000');
        altitude.dispatchEvent(new Event('input', { bubbles: true }));
        altitude.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      });
      window.dispatchEvent(new Event('pagehide'));
      const editedAltitude = stored()!.launch.launchAltitudeM;
      expect(editedAltitude).not.toBe(patch.launchAltitudeM);
      const undo = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Undo')!;
      await act(async () => undo.click());
      expect(stale()).toContain(warning);
      expect(host.contains(undo)).toBe(false);
      window.dispatchEvent(new Event('pagehide'));
      expect(stored()!.launch).toMatchObject({ launchAltitudeM: editedAltitude, temperatureC: APPLIED.temperatureC, pressureHPa: APPLIED.pressureHPa });
    }
  });

  it('S3b-1 closes the weather dialog when a held file open replaces the document', async () => {
    const xml = exportOrk({
      name: 'Replacement',
      tree: { name: 'Replacement', components: [{ type: 'stage', children: [
        { type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.001 },
      ] }] },
      launch: DEFAULT_CONDITIONS,
    });
    const file = new File([xml], 'Replacement.ork');
    const bytes = file.arrayBuffer();
    let finish!: (buffer: ArrayBuffer) => void;
    const read = vi.spyOn(file, 'arrayBuffer').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const host = await mountApp();
    const picker = host.querySelector<HTMLInputElement>('[aria-label="Open a design file"]')!;
    Object.defineProperty(picker, 'files', { value: [file] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    const discard = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Open without saving'));
    if (discard) await act(async () => { discard.click(); });
    await waitFor(() => read.mock.calls.length > 0, 'the open to wait for file bytes');
    await act(async () => { host.querySelector<HTMLButtonElement>('.panel-head .weather-btn')!.click(); });
    expect(host.querySelector('.weather-dialog')).not.toBeNull();
    const buffer = await bytes;
    await act(async () => { finish(buffer); });
    await waitFor(() => host.querySelector('.vitals-item-name')?.textContent?.includes('Replacement') === true,
      'the replacement design');
    expect(host.querySelector('.weather-dialog')).toBeNull();
  }, 30000);

  it('W3C r2 restores a legacy gust receipt for Undo without attributing it to the current forecast', async () => {
    const launch = { ...DEFAULT_CONDITIONS, windAverage: 6, windStdDev: 1 };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: { name: 'Mine', components: [] }, launch, appVersion: APP_VERSION, savedAt: Date.now(),
      weather: { ...SNAP, fetched: { ...SNAP.fetched, windSpeedMs: 6, windGustMs: 9 },
        applied: { windAverage: 6 }, before: { windAverage: 5 }, sigmaEstimate: { applied: 1, before: 0.7 } },
    }));
    const host = await mountApp();
    const gust = host.querySelector('.gust-estimate')!;
    expect(gust.querySelector('button')?.textContent).toBe('Estimate from forecast gust');
    expect(gust.textContent).not.toContain('is an estimate from');
    const undo = [...host.querySelectorAll<HTMLButtonElement>('[data-weather="strip"] button')]
      .find(button => button.textContent?.trim() === 'Undo')!;
    await act(async () => { undo.click(); });
    expect(labelledBox(host, 'Wind gusts')?.value).toBe('0.7');
  });

  it('W3C r2 attributes the estimate again after the 5/8 to 6/9 to 5/8 round trip', async () => {
    const original: WeatherSnapshot = { ...SNAP, applied: { windAverage: 5 }, before: { windAverage: 0 },
      fetched: { ...SNAP.fetched, windSpeedMs: 5, windGustMs: 8 } };
    const other: WeatherSnapshot = { ...original, applied: { windAverage: 6 }, before: { windAverage: 5 },
      fetched: { ...original.fetched, windSpeedMs: 6, windGustMs: 9 } };
    const launch = { ...DEFAULT_CONDITIONS, windAverage: 5, windStdDev: 1 };
    const first = withSigmaEstimate(original, 1, 0.7);
    const replaced = carrySigmaEstimate(first, other, launch);
    const returned = carrySigmaEstimate(replaced, original, launch);
    for (const [snapshot, attributed] of [[replaced, false], [returned, true]] as const) {
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        tree: { name: 'Mine', components: [] }, launch: { ...launch, ...snapshot.applied }, appVersion: APP_VERSION,
        savedAt: Date.now(), weather: snapshot,
      }));
      const host = await mountApp();
      expect(host.querySelector('.gust-estimate')?.textContent?.includes('is an estimate from the forecast')).toBe(attributed);
      expect(!!host.querySelector('.gust-estimate button')).toBe(!attributed);
      const { root } = mounted.pop()!;
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('W3C r3 keeps the original Undo value after re-estimating the same gust sigma', async () => {
    const first: WeatherSnapshot = { ...SNAP, applied: { windAverage: 5 }, before: { windAverage: 0 },
      fetched: { ...SNAP.fetched, windSpeedMs: 5, windGustMs: 8 } };
    const other: WeatherSnapshot = { ...first, applied: { windAverage: 6 }, before: { windAverage: 5 },
      fetched: { ...first.fetched, windSpeedMs: 6, windGustMs: 9 } };
    const launch = { ...DEFAULT_CONDITIONS, windAverage: 6, windStdDev: 1 };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: { name: 'Mine', components: [] }, launch, appVersion: APP_VERSION, savedAt: Date.now(),
      weather: carrySigmaEstimate(withSigmaEstimate(first, 1, 0.7), other, launch),
    }));
    const host = await mountApp();
    const estimate = host.querySelector<HTMLButtonElement>('.gust-estimate button')!;
    expect(estimate.textContent).toBe('Estimate from forecast gust');
    await act(async () => { estimate.click(); });
    expect(host.querySelector('.gust-estimate')?.textContent).toContain('is an estimate from the forecast');
    const undo = [...host.querySelectorAll<HTMLButtonElement>('[data-weather="strip"] button')]
      .find(button => button.textContent?.trim() === 'Undo')!;
    await act(async () => { undo.click(); });
    expect(labelledBox(host, 'Wind gusts')?.value).toBe('0.7');
  });

  it('Dec21:S7d-g1 keeps a surviving gust marker and consumes Undo across reload', async () => {
    const applied: WeatherSnapshot['applied'] = {
      windAverage: 5, windLevels: [{ altitude: 0, speed: 5, direction: 0, standardDeviation: 0.7 }],
      windProfileSource: { kind: 'open-meteo', place: SNAP.place.label, validUnix: SNAP.validUnix,
        surfaceFromDeg: 294, method: 'search', retrievedAt: SNAP.retrievedAt },
    };
    const initial = { ...DEFAULT_CONDITIONS, windStdDev: 0.7 };
    const weather: WeatherSnapshot = { ...SNAP, applied, before: beforeOf(initial, applied),
      fetched: { ...SNAP.fetched, windSpeedMs: 5, windGustMs: 11 } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: { name: 'Mine', components: [] }, launch: applyProposal(initial, applied), weather,
      appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const host = await mountApp();
    await act(async () => host.querySelector<HTMLButtonElement>('.gust-estimate button')!.click());
    const wind = labelledBox(host, 'Wind avg')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(wind, '8');
      wind.dispatchEvent(new Event('input', { bubbles: true }));
      wind.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    const undo = (h: HTMLElement) => [...h.querySelectorAll<HTMLButtonElement>('[data-weather="strip"] button')]
      .find(b => b.textContent === 'Undo');
    await act(async () => undo(host)!.click());
    expect(undo(host)).toBeUndefined();
    window.dispatchEvent(new Event('pagehide'));
    const { root } = mounted.pop()!;
    await act(async () => root.unmount());
    host.remove();
    const reloaded = await mountApp();
    expect(undo(reloaded)).toBeUndefined();
    expect(reloaded.querySelector('.gust-estimate')?.textContent).toContain('was estimated against the forecast’s');
    expect(reloaded.querySelector('[data-weather="status"]')?.textContent).toContain('Wind gusts σ');
  });

  it.each(['sigma', 'average', 'gust', 'gust then average', 'clear', 'clear then undo clear'] as const)(
    'displayed surface matches the kernel after Apply, %s, weather Undo', async (action) => {
      const initial = { ...DEFAULT_CONDITIONS, windStdDev: 0.7 };
      const patch: WeatherSnapshot['applied'] = {
        windAverage: 5, windLevels: [
          { altitude: 10, speed: 5, direction: 0, standardDeviation: 0.7 },
          { altitude: 80, speed: 10, direction: 0.2, standardDeviation: 1.4 },
        ],
        windProfileSource: { kind: 'open-meteo', place: SNAP.place.label, validUnix: SNAP.validUnix,
          surfaceFromDeg: SNAP.fetched.windFromDeg!, method: SNAP.place.method, retrievedAt: SNAP.retrievedAt },
      };
      const launch = applyProposal(initial, patch);
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        tree: { name: 'Mine', components: [] }, launch,
        weather: { ...SNAP, applied: patch, before: beforeOf(initial, patch),
          fetched: { ...SNAP.fetched, windSpeedMs: 5, windGustMs: 11 } },
        appVersion: APP_VERSION, savedAt: Date.now(),
      }));
      const host = await mountApp();
      const box = (label: string) => labelledBox(host, label)!;
      const click = async (selector: string) => {
        await act(async () => { host.querySelector<HTMLButtonElement>(selector)!.click(); });
      };
      const edit = async (label: string, value: string) => {
        await act(async () => {
          const input = box(label);
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        });
      };
      const check = () => {
        window.dispatchEvent(new Event('pagehide'));
        const current = stored()!.launch;
        const surface = kernelWindProfile(current).windLevels?.[0];
        expect(Number(box('Wind avg').value)).toBeCloseTo(surface?.speed ?? current.windAverage, 12);
        expect(Number(box('Wind gusts').value)).toBeCloseTo(surface?.standardDeviation ?? current.windStdDev, 12);
        return current;
      };
      check();
      if (action.startsWith('gust')) await click('.gust-estimate button');
      if (action === 'sigma') await edit('Wind gusts', '2');
      if (action.includes('average')) await edit('Wind avg', '8');
      if (action.startsWith('clear')) await click('.wind-profile button');
      if (action === 'clear then undo clear') await click('.wind-profile button');
      const edited = check();
      if (action === 'sigma') expect(edited.windStdDev).toBe(2);
      if (action.includes('average')) expect(edited.windAverage).toBe(8);
      await click('[data-weather="strip"] button');
      const back = check();
      if (['sigma', 'average', 'gust then average'].includes(action)) {
        expect(back.windLevels).toEqual(edited.windLevels);
        expect(back.windLevels).toHaveLength(2);
      } else {
        expect(back.windLevels).toBeUndefined();
        expect(back.windAverage).toBe(0);
      }
      const strip = host.querySelector('[data-weather="strip"]');
      if (action === 'gust then average') {
        expect(strip?.textContent).toContain('Wind gusts σ and Winds aloft');
        expect([...strip!.querySelectorAll('button')].some(b => b.textContent === 'Undo')).toBe(false);
      } else if (action === 'sigma') {
        expect(strip?.textContent).toContain('Wind avg and Winds aloft');
        expect(host.querySelector('[data-launch-field="windAverage"] .field-provenance')?.textContent).toBe('forecast');
        expect([...strip!.querySelectorAll('button')].some(b => b.textContent === 'Undo')).toBe(false);
      } else expect(strip).toBeNull();
      expect(host.textContent).not.toContain('Undo clear winds aloft');
    }, 30000);

  it('comes back with the session, strip and field lines included, and is autosaved again', async () => {
    const host = await mountApp();
    await waitFor(() => host.querySelector('[data-weather="strip"]') !== null, 'the weather strip');
    expect(host.querySelector('[data-weather="strip"]')!.textContent).toContain('Gerlach, Nevada, US');
    expect(host.querySelector('[data-provenance="temperatureC"]')?.textContent).toBe('forecast');
    window.dispatchEvent(new Event('pagehide'));
    expect(stored()!.weather).toEqual(SNAP);
  }, 30000);

  // Provenance, not design: a saved-clean design that gains a weather record
  // across a reload is still saved-clean — App's own dirty check, read through
  // ✕ New, which asks "Start a new design?" only when there is unsaved work.
  it('does not make a saved-clean design dirty', async () => {
    localStorage.removeItem(SESSION_KEY);
    localStorage.setItem('online-openrocket.workspace.v1', 'design');
    await mountApp();
    // A first visit is clean once the starter motor has landed and been autosaved.
    await waitFor(() => Object.keys(stored()?.mountMotors ?? {}).length > 0, 'the starter motor to be autosaved');
    window.dispatchEvent(new Event('pagehide'));
    for (const { root, host } of mounted) {
      await act(async () => { root.unmount(); });
      host.remove();
    }
    mounted = [];
    const s = stored()!;
    expect(s.savedMark, 'the clean first visit left a mark').toBeTruthy();
    expect(s.weather).toBeUndefined();
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...s, weather: SNAP }));
    const host = await mountApp();
    await settle(600);
    const newButton = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('✕ New'))!;
    await act(async () => { newButton.click(); });
    expect(host.textContent).not.toContain('Start a new design?');
  }, 30000);

  // The stale strip's Fetch again opens on the applied weather's own date —
  // it opened on today, so fetching again for a moved Site altitude brought
  // today's air for Saturday's launch (review of 2026-09-23). ☁ Get weather
  // still opens on today, at the site.
  it('opens Fetch again on the applied hour’s date, and ☁ Get weather on today', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: { name: 'Mine', components: [] }, launch: { ...APPLIED, launchAltitudeM: 1524 }, weather: SNAP,
      appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const host = await mountApp();
    const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
    const dateBox = () => host.querySelector<HTMLInputElement>('.weather-dialog input[type="date"]');
    await waitFor(() => button('Fetch again') !== undefined, 'the stale line’s Fetch again');
    expect(host.querySelector('[data-weather="strip"]')!.classList.contains('message-caution')).toBe(true);
    await act(async () => { button('Fetch again')!.click(); });
    expect(dateBox()!.value).toBe('2026-09-26');
    expect(host.querySelector('.weather-chosen')!.textContent).toContain('Gerlach, Nevada, US');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Close the weather dialog"]')!.click(); });
    expect(dateBox()).toBeNull();
    const before = ymdInZone(Date.now(), SNAP.timezone);
    await act(async () => { host.querySelector<HTMLButtonElement>('.panel-head .weather-btn')!.click(); });
    expect([before, ymdInZone(Date.now(), SNAP.timezone)]).toContain(dateBox()!.value);
  }, 30000);

  // Review of 2026-09-23: Undo took the gust chip's explanation away and left
  // the σ it had written from the forecast, unlabelled. Undo now puts that σ
  // back too; Dismiss keeps it, as it keeps every value, and only the notes go.
  it('Undo puts back the σ the gust chip wrote; Dismiss keeps it', async () => {
    const windLevels = [{ altitude: 10, speed: 1.75, direction: 0, standardDeviation: 0.3 }, { altitude: 80, speed: 3.5, direction: 0.2, standardDeviation: 0.6 }];
    const WIND_SNAP: WeatherSnapshot = {
      ...SNAP, applied: { ...SNAP.applied, windAverage: 1.75, windLevels }, before: { ...SNAP.before, windAverage: 0, windLevels: [] },
    };
    const start = { ...APPLIED, windAverage: 1.75, windStdDev: 0.3, windLevels };
    const sigmaBox = (host: HTMLElement) => labelledBox(host, 'Wind gusts σ')!;
    const button = (host: HTMLElement, text: string) => [...host.querySelectorAll('button')]
      .find((b) => b.textContent?.trim() === text)!;
    for (const [end, expected] of [['Undo', 0.3], ['Dismiss', 0.95]] as const) {
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        tree: { name: 'Mine', components: [] }, launch: start, weather: WIND_SNAP, appVersion: APP_VERSION, savedAt: Date.now(),
      }));
      const host = await mountApp();
      await waitFor(() => host.querySelector('.gust-estimate button') !== null, 'the gust chip');
      expect(sigmaBox(host).value).toBe('0.3');
      await act(async () => { host.querySelector<HTMLButtonElement>('.gust-estimate button')!.click(); });
      expect(sigmaBox(host).value).toBe('0.95');
      await act(async () => { button(host, end).click(); });
      expect(host.querySelector('[data-weather="strip"]'), end).toBeNull();
      expect(host.querySelector('.gust-estimate'), end).toBeNull();
      expect(sigmaBox(host).value, end).toBe(String(expected));
      window.dispatchEvent(new Event('pagehide'));
      expect(stored()!.launch.windStdDev, end).toBe(expected);
      if (end === 'Undo') expect(stored()!.launch.windLevels).toBeUndefined();
      else expect(stored()!.launch.windLevels![1]!.standardDeviation).toBe(1.9);
      // Undo puts back every field the weather wrote, Wind avg included.
      if (end === 'Undo') expect(stored()!.launch).toMatchObject({ windAverage: 0, launchAltitudeM: 0, temperatureC: null });
      for (const m of mounted) {
        await act(async () => { m.root.unmount(); });
        m.host.remove();
      }
      mounted = [];
    }
  }, 30000);

  it('is dropped when a share link opens a design with launch conditions of its own', async () => {
    const xml = exportOrk({
      name: 'Linked',
      tree: {
        name: 'Linked',
        components: [{
          type: 'stage', name: 'Sustainer',
          children: [
            { type: 'nosecone', length: 0.07, aftRadius: 0.012, thickness: 0.002 },
            { type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.0005 },
          ],
        }],
      } as never,
      launch: { ...DEFAULT_CONDITIONS, windAverage: 3, launchAltitudeM: 300 },
    });
    window.location.hash = (await encodeShareFragment(xml)).replace(/^#/, '');
    const host = await mountApp();
    await waitFor(() => [...host.querySelectorAll('button')].some((b) => /^Open “Linked”/.test(b.textContent ?? '')),
      'the open-from-link offer');
    await act(async () => {
      [...host.querySelectorAll('button')].find((b) => /^Open “Linked”/.test(b.textContent ?? ''))!.click();
    });
    await waitFor(() => host.querySelector('[data-weather="strip"]') === null, 'the strip to go');
    expect(host.querySelector('[data-provenance]')).toBeNull();
    // The link's Longitude was blank, and it opens blank — the greyed −80.6
    // it flies, not a typed one (review of 2026-09-23).
    const lon = labelledBox(host, 'Longitude')!;
    expect(lon.value).toBe('');
    expect(lon.placeholder).toBe('-80.6');
    window.dispatchEvent(new Event('pagehide'));
    const s = stored()!;
    expect(s.weather).toBeUndefined();
    expect(s.launch).toMatchObject({ windAverage: 3, launchAltitudeM: 300, longitudeDeg: null });
  }, 30000);
});
