// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import {
  canonicalRodAimDeg, DEFAULT_CONDITIONS, DEFAULT_TIME_STEP_S, DENSITY_ALTITUDE_HELP, flownRodAimDeg, GEODETIC_HELP,
  kernelSimOptions,
  hasLaunchGuides, rodLengthHelp, LaunchField, LaunchPanel, LONGITUDE_HELP, normalizeRodAimDeg, ROD_AIM_DEG_RANGE, ROD_AIM_HELP, timeStepCostFactor,
  type LaunchConditions,
} from './LaunchPanel.js';
import { densityAltitudeM, isaPressurePa, isaTemperatureK, type AtmosphereModel } from '../services/atmosphere.js';
import { importedLaunch } from '../services/importApply.js';
import { importCdx1 } from '../services/rasaeroFile.js';
import pressureFixture from '../services/__fixtures__/vb38-dragstudy02.CDX1?raw';
import { fmtSi } from '../prefs/units.js';
import { applyProposal, carryWeatherProvenance, undoApply, type WeatherSnapshot } from '../services/weatherSnapshot.js';
import { editProfileSurface, profileSurface } from '../services/windProfile.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

it('CFG-1 labels launch conditions as shared by every configuration below the heading', () => {
  render();
  const heading = host.querySelector('h2')!;
  expect(heading.textContent).toBe('Launch conditions');
  expect(heading.parentElement!.nextElementSibling!.textContent).toBe('Shared by every flight configuration.');
});
it('updates existing status regions when the time step and pressure need cautions', () => {
  render();
  const regions = new Set(host.querySelectorAll('[role="status"]'));
  act(() => root.render(<PrefsProvider><LaunchPanel value={{ ...DEFAULT_CONDITIONS, timeStepS: 0.01,
    pressureHPa: 1013.25, launchAltitudeM: 2000 }} onChange={() => {}} onLaunch={() => {}} simulating={false} canLaunch /></PrefsProvider>));
  for (const note of host.querySelectorAll('.field-caution')) {
    expect(regions.has(note.closest('[role="status"]')!)).toBe(true);
  }
  expect(host.querySelectorAll('.field-caution')).toHaveLength(2);
});

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** A label's own words: its text without the unit chip's options. */
const labelWords = (l: HTMLLabelElement): string => {
  const c = l.cloneNode(true) as HTMLLabelElement;
  c.querySelectorAll('select').forEach((x) => x.remove());
  return (c.textContent ?? '').replace(/\s+/g, ' ').trim();
};

/**
 * The box whose label's words start with `words`, through the label's own
 * association (`label.control`): the visible label is the box's one name.
 */
const launchBox = (words: string): HTMLInputElement | undefined => {
  const label = [...host.querySelectorAll('label')].find((l) => labelWords(l).startsWith(words));
  return (label?.control as HTMLInputElement | null) ?? undefined;
};

function render(timeStepS?: number | null, lastRun?: { ms: number; timeStepS?: number } | null,
    canLaunch = true) {
  act(() => {
    root.render(
      <PrefsProvider>
        <LaunchPanel
          value={{ ...DEFAULT_CONDITIONS, ...(timeStepS !== undefined ? { timeStepS } : {}) }}
          onChange={() => {}}
          onLaunch={() => {}}
          simulating={false}
          canLaunch={canLaunch}
          lastRun={lastRun}
        />
      </PrefsProvider>,
    );
  });
  return host.querySelector('.field-caution');
}

it('N032 Site altitude and density altitude use Altitude without changing launch SI options', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'ft', distance: 'km' } }));
  const value = { ...DEFAULT_CONDITIONS, launchAltitudeM: 304.8 };
  const before = kernelSimOptions(value);
  act(() => root.render(<PrefsProvider><LaunchPanel value={value} onChange={() => {}}
    onLaunch={() => {}} simulating={false} canLaunch /></PrefsProvider>));
  expect(launchBox('Site altitude')?.value).toBe('1000');
  expect(host.querySelector('[data-readout="density-altitude"] output')?.textContent).toBe('1000');
  expect(kernelSimOptions(value)).toEqual(before);
  localStorage.clear();
});

/**
 * EVERY LAUNCH CONDITIONS LABEL IS ITS BOX'S (board Tier 2, v0.148). The .field
 * idiom put a bare <label> beside the box: eight wrapped a unit chip, so the
 * label reached the chip — clicking "Rod length" opened the unit list — and
 * Time step, Latitude and Longitude reached nothing; the box was named by a
 * second copy of the words in an aria-label. The printer boxes' fix
 * (PreferencesDialog, 2026-10-01): each label points at its box, and the
 * visible words are the box's one name. `label.control` is the DOM's own
 * association, so this fails on the unit chip and on no association at all.
 */
describe('the Launch conditions labels', () => {
  it('each label reaches its own box, which carries no second name', () => {
    render();
    const fields = [...host.querySelectorAll('.field')].filter((f) => f.querySelector('input[inputmode], input[type="text"]'));
    const words = fields.map((f) => {
      const label = f.querySelector('label')!;
      const box = f.querySelector<HTMLInputElement>('input')!;
      const text = labelWords(label);
      expect(label.control, text).toBe(box);
      expect(box.getAttribute('aria-label'), text).toBeNull();
      return text;
    });
    for (const w of ['Rod angle', 'Rod length', 'Wind avg', 'Site altitude', 'Temperature', 'Station pressure',
      'Time step (s)', 'Latitude (°)', 'Longitude (°)']) {
      expect(words, w).toContain(w);
    }
  });
});

describe('the time-step field', () => {
  it('is offered in the panel', () => {
    render();
    const labels = [...host.querySelectorAll('label')].map((l) => l.textContent);
    expect(labels.some((l) => /Time step/i.test(l ?? ''))).toBe(true);
  });

  it('says nothing at the default, or when the field is blank', () => {
    expect(render()).toBeNull();
    expect(render(null)).toBeNull();
    expect(render(DEFAULT_TIME_STEP_S)).toBeNull();
  });

  it('says nothing for a step COARSER than the default — that is cheaper, not riskier', () => {
    expect(render(0.1)).toBeNull();
  });

  // The user is allowed below 0.05, but never silently: a beta tester lost
  // ~40 s a flight to a 0.01 s step he could not see.
  it('cautions below the default, with the measured cost multiplier', () => {
    const el = render(0.01);
    expect(el).not.toBeNull();
    const text = el!.textContent ?? '';
    expect(text).toMatch(/0\.01 s is finer than the 0\.05 s default/);
    // toContain, not a built RegExp: the factor renders as e.g. "4.3×", and
    // an unescaped "." in a RegExp would match "4x3×" too.
    expect(text).toContain(`${timeStepCostFactor(0.01).toFixed(1)}×`);
    expect(text).toMatch(/Guide/);
  });

  it('quotes seconds per flight once a flight has been timed', () => {
    // A 4.9 s flight measured AT the default: at 0.01 s it should quote the
    // multiplier applied to that, and name the default's own figure too.
    const el = render(0.01, { ms: 4900, timeStepS: DEFAULT_TIME_STEP_S });
    const text = el!.textContent ?? '';
    const expected = (4.9 * timeStepCostFactor(0.01)).toFixed(0);
    expect(text).toContain(`${expected} s`);
    expect(text).toMatch(/per flight instead of 4\.9 s/);
  });

  it('scales from the step the timed flight actually used, not from the default', () => {
    // Same 4.9 s, but measured at 0.01 s — so the default would have been much
    // faster, and re-selecting 0.01 should quote ~the same 4.9 s, not 21 s.
    const el = render(0.01, { ms: 4900, timeStepS: 0.01 });
    const text = el!.textContent ?? '';
    expect(text).toMatch(/roughly 4\.9 s/);
    const atDefault = (4.9 / timeStepCostFactor(0.01)).toFixed(1);
    expect(text).toContain(`instead of ${atDefault} s`);
  });
});

describe('timeStepCostFactor', () => {
  it('is 1 at the default and grows as the step gets finer', () => {
    expect(timeStepCostFactor(DEFAULT_TIME_STEP_S)).toBeCloseTo(1, 6);
    expect(timeStepCostFactor(0.04)).toBeGreaterThan(1);
    expect(timeStepCostFactor(0.01)).toBeGreaterThan(timeStepCostFactor(0.02));
  });

  // Fitted to whole-flight timings on four designs with real thrust curves.
  it('reproduces the measured cost bands', () => {
    expect(timeStepCostFactor(0.04)).toBeGreaterThanOrEqual(1.1);
    expect(timeStepCostFactor(0.04)).toBeLessThanOrEqual(1.3);
    expect(timeStepCostFactor(0.02)).toBeGreaterThanOrEqual(2.0);
    expect(timeStepCostFactor(0.02)).toBeLessThanOrEqual(2.8);
    expect(timeStepCostFactor(0.01)).toBeGreaterThanOrEqual(3.7);
    expect(timeStepCostFactor(0.01)).toBeLessThanOrEqual(6.0);
  });
});

/**
 * THE PAD'S OWN PRESSURE (2026-09-08).
 *
 * The kernel reads the launch site's temperature and pressure as a PAIR: type
 * a temperature, leave the pressure blank, and it flies sea-level 101,325 Pa at
 * the pad however high the site. The field used to be labelled "Pressure",
 * which let every reader supply their own meaning — and the common one, the
 * altimeter setting an airport broadcasts, is the wrong number by 15 % at
 * 3,900 ft. Mechanism and measurements: services/atmosphere.ts.
 */
/** The last conditions the panel committed, so a spinner step can be asserted. */
let lastLaunch: LaunchConditions | null = null;

function renderConditions(over: Partial<typeof DEFAULT_CONDITIONS>, flownAtmosphere?: AtmosphereModel) {
  lastLaunch = null;
  act(() => {
    root.render(
      <PrefsProvider>
        <LaunchPanel
          value={{ ...DEFAULT_CONDITIONS, ...over }}
          {...(flownAtmosphere ? { flownAtmosphere } : {})}
          onChange={(v) => { lastLaunch = v; }}
          onLaunch={() => {}}
          simulating={false}
          canLaunch
        />
      </PrefsProvider>,
    );
  });
  return host.querySelector('[data-caution="pad-pressure"]');
}

function editConditions(initial = DEFAULT_CONDITIONS) {
  const show = (value: LaunchConditions) => {
    lastLaunch = value;
    root.render(<PrefsProvider><LaunchPanel value={value} onChange={show} onLaunch={() => {}} simulating={false} canLaunch /></PrefsProvider>);
  };
  act(() => show(initial));
  return show;
}

const typeLaunch = (box: HTMLInputElement, ...texts: string[]) => {
  for (const text of texts) act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

it.each([false, true])('Dec21:S3b-b5 restores site altitude and derived air after Tab (pressure unit changed: %s)', changePressureUnit => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'm' } }));
  const initial = { ...DEFAULT_CONDITIONS, launchAltitudeM: 310.1234567890123, pressureHPa: null, temperatureC: null };
  editConditions(initial);
  const site = launchBox('Site altitude')!;
  const temperature = launchBox('Temperature')!;
  const pressure = launchBox('Station pressure')!;
  const airBefore = [temperature.placeholder, pressure.placeholder];
  act(() => site.focus());
  typeLaunch(site, '1', '12', '120', '1200', '12000');
  expect(lastLaunch!.launchAltitudeM).toBe(1200);
  expect([temperature.placeholder, pressure.placeholder]).not.toEqual(airBefore);
  expect(site.getAttribute('aria-invalid')).toBe('true');
  const notice = site.closest('.field')!.querySelector('[role="status"]')!;
  expect(notice.textContent).toBe('');
  if (changePressureUnit) act(() => {
    const prefsKey = 'online-openrocket.prefs.v1';
    localStorage.setItem(prefsKey, JSON.stringify({ units: { altitude: 'm', pressure: 'inHg' } }));
    window.dispatchEvent(new StorageEvent('storage', { key: prefsKey, storageArea: localStorage }));
    expect(document.activeElement).toBe(site);
  });
  act(() => temperature.focus()); // The next focus target after the site field.
  expect(lastLaunch).toEqual(initial);
  expect(temperature.placeholder).toBe(airBefore[0]);
  expect(pressure.placeholder).toBe(changePressureUnit
    ? fmtSi('pressure', 'inHg', isaPressurePa(initial.launchAltitudeM)) : airBefore[1]);
  expect(site.closest('.field')!.querySelector('[role="status"]')).toBe(notice);
  expect(notice.textContent).toContain('The previous altitude was restored.');
});

it('Dec21:S3b-b5 retires an altitude refusal after stepping away and back', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'm' } }));
  editConditions();
  const site = launchBox('Site altitude')!;
  act(() => site.focus());
  typeLaunch(site, '1200', '12000');
  act(() => site.blur());
  const field = site.closest('.field')!;
  const notice = field.querySelector('[role="status"]')!;
  expect(notice.textContent).toContain('The previous altitude was restored.');
  act(() => field.querySelector<HTMLButtonElement>('[aria-label="Increment"]')!.click());
  expect(notice.textContent).toBe('');
  act(() => field.querySelector<HTMLButtonElement>('[aria-label="Decrement"]')!.click());
  expect(site.value).toBe(String(DEFAULT_CONDITIONS.launchAltitudeM));
  expect(notice.textContent).toBe('');
});

it.each([
  { start: 0, aloft: 4, keys: ['1', '12'] },
  { start: 0, aloft: 4, keys: ['1', '0'] },
  { start: 5, aloft: 7.3, keys: ['1', '5'] },
  { start: 5, aloft: 7.3, keys: ['0', '0.5'], gust: true },
  { start: 5, aloft: 7.3, keys: ['1', '12', '120'], outside: true },
])('num270 applies $keys to the starting wind profile (pad $start, aloft $aloft, gust $gust, outside $outside)', ({ start, aloft, keys, gust, outside }) => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { windspeed: 'm/s' } }));
  const windStdDev = gust ? 0.5 : 0;
  const conditions = (pad: number, high: number): LaunchConditions => ({ ...DEFAULT_CONDITIONS, windAverage: pad, windStdDev,
    windLevels: [{ altitude: 0, speed: pad, direction: 0, standardDeviation: windStdDev },
      { altitude: 500, speed: high, direction: 0, standardDeviation: 0.1 }] });
  const initial = conditions(start, aloft);
  const external = { ...conditions(0, 8), launchAltitudeM: 120 };
  const field = gust ? 'windStdDev' : 'windAverage';
  const show = editConditions(initial);
  const box = launchBox(gust ? 'Wind gusts' : 'Wind avg')!;
  act(() => box.focus());
  for (const [i, key] of keys.entries()) {
    if (outside && i === 1) act(() => show(external));
    typeLaunch(box, key);
  }
  act(() => box.blur());
  const baseline = outside ? external : initial;
  expect(lastLaunch).toEqual(editProfileSurface(baseline, { ...baseline, [field]: Number(keys.at(-1)) }));
  localStorage.clear();
});

it.each(['arrow keys', 'spinner clicks'])('starts every wind step from the original profile (%s)', way => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { windspeed: 'm/s' } }));
  const initial: LaunchConditions = { ...DEFAULT_CONDITIONS, windAverage: 0, windStdDev: 0,
    windLevels: [{ altitude: 0, speed: 0, direction: 0, standardDeviation: 0 }, { altitude: 500, speed: 4, direction: 0, standardDeviation: 0 }] };
  editConditions(initial);
  const box = launchBox('Wind avg')!;
  const step = (name: 'Increment' | 'Decrement') => act(() => {
    if (way === 'arrow keys') box.dispatchEvent(new KeyboardEvent('keydown', { key: name === 'Increment' ? 'ArrowUp' : 'ArrowDown', bubbles: true }));
    else box.closest('.numfield')!.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!.click();
  });
  if (way === 'arrow keys') act(() => box.focus());
  for (let i = 0; i < 6; i++) step('Increment');
  expect(lastLaunch!.windAverage).toBeGreaterThan(1);
  expect(lastLaunch!.windLevels!.map(l => l.speed)).toEqual([lastLaunch!.windAverage, 4]);
  for (let i = 0; i < 6; i++) step('Decrement');
  expect(lastLaunch!.windAverage).toBe(0);
  expect(lastLaunch!.windLevels!.map(l => l.speed)).toEqual([0, 4]);
  // A refused entry goes back to the wind before it, and the next one still starts from the original profile.
  act(() => box.focus());
  typeLaunch(box, '1', '12');
  act(() => box.blur());
  act(() => box.focus());
  typeLaunch(box, '7', '-');
  act(() => box.blur());
  expect(lastLaunch!.windLevels!.map(l => l.speed)).toEqual([12, 4]);
  act(() => box.focus());
  typeLaunch(box, '1', '10');
  act(() => box.blur());
  expect(lastLaunch!.windLevels!.map(l => l.speed)).toEqual([10, 4]);
  localStorage.clear();
});

it('Dec21:S7b-10 explains why Wind avg needs room for a pad level', () => {
  const windLevels = [{ altitude: -10, speed: 4, direction: 0 },
    ...Array.from({ length: 499 }, (_, i) => ({ altitude: 10 + i, speed: 4, direction: Math.PI }))];
  renderConditions({ windAverage: profileSurface(windLevels).windAverage, windLevels });
  const input = launchBox('Wind avg')!;
  act(() => input.focus());
  expect.soft(input.value).toBe('0');
  expect.soft(input.getAttribute('aria-invalid')).not.toBe('true');
  const attachedNotes = () => (input.getAttribute('aria-describedby') ?? '').split(' ')
    .map(id => document.getElementById(id)?.textContent).join(' ');
  expect(attachedNotes()).toContain('The wind profile is full. Clear the winds aloft under Launch conditions, or remove a level from the profile in its source file and open it again.');
  act(() => input.closest('.field')!.querySelector<HTMLButtonElement>('[aria-label="Increment"]')!.click());
  expect(lastLaunch).toBeNull();
  renderConditions({ windAverage: 0, windLevels: windLevels.slice(0, -1) });
  expect(attachedNotes()).not.toContain('The wind profile is full');
  act(() => input.closest('.field')!.querySelector<HTMLButtonElement>('[aria-label="Increment"]')!.click());
  expect(lastLaunch).toMatchObject({ windLevels: expect.arrayContaining([expect.objectContaining({ altitude: 0 })]) });
});

it('W2-WARN shows surface-wind Caution above 20 mph and leaves Launch enabled', () => {
  renderConditions({ windAverage: 8.9408 });
  const input = launchBox('Wind avg')!;
  const statuses = new Set(host.querySelectorAll('[role="status"]'));
  expect(host.textContent).not.toContain('exceeds 20 mph');
  expect(input.hasAttribute('aria-describedby')).toBe(false);
  renderConditions({ windAverage: 9 });
  const note = document.getElementById(input.getAttribute('aria-describedby') ?? '');
  expect(note?.textContent).toContain('Surface wind average');
  expect(note?.querySelector('.message-caution')).not.toBeNull();
  expect(statuses.has(note!.closest('[role="status"]')!)).toBe(true);
  expect(host.querySelector<HTMLButtonElement>('.launch-btn')?.disabled).toBe(false);
  renderConditions({ windAverage: 8.9408 });
  expect(input.hasAttribute('aria-describedby')).toBe(false);
});

describe('the station-pressure field', () => {
  it('names what it wants: the pressure AT THE PAD, not "Pressure"', () => {
    renderConditions({});
    const labels = [...host.querySelectorAll('label')].map((l) => l.textContent ?? '');
    expect(labels.some((l) => /Station pressure/.test(l))).toBe(true);
    // The bare word is gone — a label that reads only "Pressure" is the thing
    // being fixed, so it must not survive anywhere in the grid.
    expect(labels.some((l) => /^\s*Pressure/.test(l))).toBe(false);
  });

  it('matches how the other launch fields are labelled', () => {
    renderConditions({});
    const labels = [...host.querySelectorAll('label')].map((l) => (l.textContent ?? '').trim());
    expect(labels.some((l) => l.startsWith('Site altitude'))).toBe(true);
    expect(labels.some((l) => l.startsWith('Station pressure'))).toBe(true);
  });

  /**
   * REWRITTEN 2026-09-08b. The help used to explain a trap; there is no trap
   * now, so it explains a default instead. What it must NOT do again is ask the
   * user for a barometer reading at a pad they have not driven to yet.
   */
  it('says the field fills itself in, and does not ask for a reading nobody has', () => {
    renderConditions({});
    const help = [...host.querySelectorAll('.field')]
      .map((f) => f.getAttribute('title') ?? '')
      .find((t) => /^Filled in from your Site altitude/.test(t) && /STATION pressure/.test(t)) ?? '';
    expect(help, 'the Station pressure help').toBeTruthy();
    expect(help).toMatch(/follows the altitude when you change it/);
    expect(help).toMatch(/Type a value only to try a specific day/);
    // Still names the KIND of number, because a typed one can still be wrong.
    expect(help).toMatch(/not the\s+sea-level altimeter setting/);
    // The v0.120 copy, and the instruction it carried, are both gone.
    expect(help).not.toMatch(/AT THE PAD/);
    expect(help).not.toMatch(/BOTH blank/);
    expect(help).not.toMatch(/Type the two together/);
  });

  it('shows the computed pressure in the box, not the word "standard"', () => {
    // Eric's ask: "the user should get this filled in automatically based on
    // the altitude". A placeholder rather than a committed value, so the number
    // stays LINKED to Site altitude — see LaunchField.autoStored.
    renderConditions({ launchAltitudeM: 1189 });
    const input = launchBox('Station pressure');
    expect(input, 'the Station pressure input').toBeTruthy();
    // 878 mbar is the standing pressure at 1,189 m.
    expect(input!.getAttribute('placeholder')).toMatch(/878/);
    expect(input!.getAttribute('placeholder')).not.toBe('standard');
  });

  it('moves the shown pressure when the site altitude moves', () => {
    const at = (h: number) => {
      renderConditions({ launchAltitudeM: h });
      return launchBox('Station pressure')!
        .getAttribute('placeholder') ?? '';
    };
    // The whole reason it is a placeholder and not a written value: a real
    // number typed into the box would freeze at the old site's air.
    expect(at(0)).toMatch(/1013/);
    expect(at(2682)).toMatch(/730/);
  });

  it('reaches a screen reader and the keyboard, not only the mouse', () => {
    // The help used to be a `title` on the wrapper div: not announced, not
    // focusable (2026-09-08, from review). It is now on the input itself
    // through aria-describedby, which is what the `.field` idiom — label
    // BESIDE the control, not around it — otherwise never provides.
    renderConditions({});
    const input = launchBox('Station pressure');
    expect(input, 'the Station pressure input').toBeTruthy();
    const described = input!.getAttribute('aria-describedby');
    expect(described, 'aria-describedby on the pressure input').toBeTruthy();
    const target = host.querySelector(`#${CSS.escape(described!)}`);
    expect(target?.textContent ?? '').toMatch(/^Filled in from your Site altitude/);
    expect(target?.className).toContain('sr-only');
  });
});

/**
 * THE ASSERTION THE WHOLE CHANGE RESTS ON (2026-09-08b).
 *
 * Everything above is copy. This is the behaviour: a blank field flies the
 * value for the SITE, not the value for sea level. It is asserted against
 * kernelSimOptions because that is the ONE construction Launch, the full-series
 * CSV re-run and the batch runner all share — right here is right everywhere
 * that flies.
 */
describe('kernelSimOptions fills a blank atmosphere field from the site altitude', () => {
  const opts = (over: Partial<LaunchConditions>) =>
    kernelSimOptions({ ...DEFAULT_CONDITIONS, ...over });

  it('gives a blank pressure the standing pressure for the site, not 101,325 Pa', () => {
    // The MESOS case: a file states a temperature and no pressure at 2,682 m.
    // This flew sea level through v0.120 and cost 29.7 % of apogee.
    const o = opts({ launchAltitudeM: 2682, temperatureC: 12.8 });
    expect(o.pressure).toBeCloseTo(isaPressurePa(2682), 6);
    expect(o.pressure!).toBeLessThan(80000);
    expect(o.temperature).toBeCloseTo(12.8 + 273.15, 6);
  });

  it('gives a blank temperature the standing temperature for the site, not 288.15 K', () => {
    const o = opts({ launchAltitudeM: 2682, pressureHPa: 730 });
    expect(o.temperature).toBeCloseTo(isaTemperatureK(2682), 6);
    expect(o.temperature!).toBeLessThan(280);
    expect(o.pressure).toBeCloseTo(73000, 6);
  });

  it('still defers to the kernel when BOTH are blank, so those flights are unchanged', () => {
    // Deliberately undefined rather than a value computed here: the kernel's
    // own atmosphere is the reference, and passing our numbers instead would
    // move every existing design by whatever the two implementations disagree
    // by. Both-blank is the common case, so this is the bit-identical guard.
    const o = opts({ launchAltitudeM: 2682 });
    expect(o.temperature).toBeUndefined();
    expect(o.pressure).toBeUndefined();
  });

  it('passes both through untouched when both are typed', () => {
    const o = opts({ launchAltitudeM: 2682, temperatureC: -2.4, pressureHPa: 730 });
    expect(o.temperature).toBeCloseTo(270.75, 2);
    expect(o.pressure).toBeCloseTo(73000, 6);
  });

  it('does the same at sea level, where the fill is the sea-level value anyway', () => {
    const o = opts({ launchAltitudeM: 0, temperatureC: 30 });
    expect(o.pressure).toBeCloseTo(101325, 0);
  });

  /**
   * THE CHOKEPOINT (audit 2026-09-22). A stored atmosphere used to reach the
   * kernel raw: the .CDX1 reader had none of the .ork reader's envelope, so a
   * pressure typed in hPa into RASAero's in-Hg field flew 3,431,260 Pa — 34x
   * sea-level density — and -300 °F flew 88.7 K, with no note. Whatever put
   * such a value in the store, it now flies as blank: the site's standard day.
   */
  it('flies an atmosphere outside the panel’s own envelope as blank, never raw', () => {
    const hPaAsInHg = opts({ launchAltitudeM: 1500, temperatureC: 20, pressureHPa: 1013.25 * 33.8639 });
    expect(hPaAsInHg.pressure).toBe(isaPressurePa(1500));
    expect(hPaAsInHg.temperature).toBeCloseTo(293.15, 9);

    const coldF = opts({ launchAltitudeM: 1500, temperatureC: (-300 - 32) * 5 / 9, pressureHPa: 850 });
    expect(coldF.temperature).toBe(isaTemperatureK(1500));
    expect(coldF.pressure).toBe(85000);

    // Both unusable is both blank, so the kernel flies its own standard day.
    const both = opts({ launchAltitudeM: 1500, temperatureC: -184, pressureHPa: 34313 });
    expect(both.temperature).toBeUndefined();
    expect(both.pressure).toBeUndefined();
  });

  it('flies the site altitude clamped to the field’s own range, the same one it reads the air at', () => {
    const o = opts({ launchAltitudeM: 150000 / 3.28084, temperatureC: 20 });
    expect(o.launchAltitude).toBe(10000);
    expect(o.pressure).toBe(isaPressurePa(10000));
    expect(opts({ launchAltitudeM: -30 }).launchAltitude).toBe(0);
  });
});

describe('the site-temperature field', () => {
  it.each([0, 0.1, 1.1, 5.1, 10.1, 20.1, -0.1, -5.1, 0.100000000123])(
    'N005 preserves a stored Celsius draft %s and commits only the edited value', (temperatureC) => {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { temperature: '°C' } }));
      const changes: LaunchConditions[] = [];
      const value = { ...DEFAULT_CONDITIONS, temperatureC };
      const options = kernelSimOptions(value);
      try {
        act(() => root.render(<PrefsProvider><LaunchField label="Temperature" field="temperatureC"
          value={value} onChange={v => changes.push(v)} stepStored={1} nullable /></PrefsProvider>));
        const input = launchBox('Temperature')!;
        act(() => input.focus());
        expect(input.value).toBe(String(temperatureC));
        act(() => input.blur());
        expect(changes).toEqual([]);
        expect(kernelSimOptions(value)).toEqual(options);
        act(() => input.focus());
        const edited = input.value.slice(0, -1);
        act(() => {
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, edited);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        if (edited === '') expect(changes.at(-1)?.temperatureC).toBeNull();
        else expect(changes.at(-1)?.temperatureC).toBe(Number(edited));
      } finally { localStorage.clear(); }
    },
  );
  it.each(['0.1', '1.1', '5.1', '-0.1', '-40', '98.6', '15.2', '0.0625', '0.01', '0.001', '-0.001', '0.0001',
    '1.23456789012', '0.123456789012'])(
    'N005 Fahrenheit refocus and Backspace edit the typed digits: %s', text => {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { temperature: '°F' } }));
      const changes: LaunchConditions[] = [];
      let value = { ...DEFAULT_CONDITIONS, temperatureC: null as number | null };
      const draw = () => root.render(<PrefsProvider><LaunchField label="Temperature" field="temperatureC"
        value={value} onChange={v => { changes.push(v); value = v; draw(); }} stepStored={1} nullable
      /></PrefsProvider>);
      try {
        act(draw);
        const input = launchBox('Temperature')!;
        const type = (draft: string) => act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, draft);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        act(() => input.focus());
        type(text);
        expect(input.value).toBe(text);
        expect(changes).toHaveLength(1);
        // Independent Fahrenheit/Celsius formula; 10 decimals allow affine roundoff.
        expect(value.temperatureC).toBeCloseTo((Number(text) - 32) * 5 / 9, 10);
        const stored = value.temperatureC;
        const options = kernelSimOptions(value);
        act(() => input.blur());
        act(() => input.focus());
        expect(input.value).toBe(text);
        expect(changes).toHaveLength(1);
        expect(value.temperatureC).toBe(stored);
        expect(kernelSimOptions(value)).toEqual(options);
        act(() => {
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
        });
        type(input.value.slice(0, -1));
        expect(input.value).toBe(text.slice(0, -1));
        expect(changes).toHaveLength(2);
        expect(value.temperatureC).toBeCloseTo((Number(text.slice(0, -1)) - 32) * 5 / 9, 10);
        act(() => input.blur());
      } finally { localStorage.clear(); }
    },
  );
  it('says the field fills itself in from the site altitude', () => {
    renderConditions({});
    const help = [...host.querySelectorAll('.field')]
      .map((f) => f.getAttribute('title') ?? '')
      .find((t) => /falling to/.test(t)) ?? '';
    expect(help, 'the Temperature field help').toBeTruthy();
    expect(help).toMatch(/^Filled in from your Site altitude/);
    expect(help).toMatch(/follows the altitude when\s+you change it/);
    // The v0.120 instruction is gone from this half too.
    expect(help).not.toMatch(/BOTH blank/);
    expect(help).not.toMatch(/station pressure with it/);
  });

  /**
   * ASSERT THE NUMBER, not a pattern it happens to contain.
   *
   * This test used to read `toMatch(/-2/)`, which passes on "-2.43" and passes
   * just as happily on "-275.58" — and -275.58 is what v0.122 actually shipped,
   * because the placeholder hand-rolled the stored->SI conversion and dropped
   * temperature's 273.15 offset. A blank Temperature field advertised the
   * sea-level standard as MINUS 258.15 C. The test could not tell the right
   * answer from one 273 degrees out, so it did not.
   */
  it('shows the computed temperature in its box, as an actual temperature', () => {
    renderConditions({ launchAltitudeM: 0 });
    const at = (label: string) => launchBox(label)!
      .getAttribute('placeholder') ?? '';
    // Sea level: the ISA standard, 15 C. NOT -258.15.
    expect(Number(at('Temperature'))).toBeCloseTo(15, 1);

    renderConditions({ launchAltitudeM: 2682 });
    // 2,682 m: 15 - 6.5 * 2.682 = -2.43 C.
    expect(Number(at('Temperature'))).toBeCloseTo(-2.43, 1);

    renderConditions({ launchAltitudeM: 1189 });
    expect(Number(at('Temperature'))).toBeCloseTo(7.27, 1);
  });

  it('never advertises a temperature colder than the field will accept', () => {
    // The blunt guard: whatever the conversion does, a standing temperature is
    // an ordinary air temperature. The field's own range is -60..60 C.
    for (const h of [0, 500, 1189, 2682, 5000, 10000]) {
      renderConditions({ launchAltitudeM: h });
      const shown = Number(launchBox('Temperature')!
        .getAttribute('placeholder'));
      expect(shown, `site altitude ${h} m`).toBeGreaterThan(-60);
      expect(shown, `site altitude ${h} m`).toBeLessThan(60);
    }
  });

  it('seeds the spinner from the shown value, not from a parsed placeholder', () => {
    // Why this matters: NumField digs the auto value out of the placeholder
    // text with a regex when it is not given one explicitly. With the wrong
    // placeholder that made the display bug REACHABLE — stepping up from a
    // blank Temperature field seeded from -258.15 and committed the field's own
    // -60 C floor, and a typed value IS flown. LaunchField now passes
    // autoValue, so the spinner cannot depend on formatted text at all.
    renderConditions({ launchAltitudeM: 0 });
    const input = launchBox('Temperature')!;
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    // One step of 1 C up from the sea-level standard 15 C.
    expect(lastLaunch?.temperatureC).toBeCloseTo(16, 1);
  });

  it('reaches a screen reader, the same way the pressure help does', () => {
    renderConditions({});
    const input = launchBox('Temperature');
    expect(input, 'the Temperature input').toBeTruthy();
    const described = input!.getAttribute('aria-describedby');
    expect(described, 'aria-describedby on the temperature input').toBeTruthy();
    const target = host.querySelector(`#${CSS.escape(described!)}`);
    expect(target?.textContent ?? '').toMatch(/^Filled in from your Site altitude/);
    for (const word of ['shaded air', 'board sensor', 'midday', 'dawn', 'Lapse rate in the Guide glossary']) {
      expect(target?.textContent).toContain(word);
    }
    expect(target?.className).toContain('sr-only');
  });
});

describe('the pad-pressure caution', () => {
  it('says nothing on the defaults — a sea-level pad with both fields blank', () => {
    expect(renderConditions({})).toBeNull();
  });

  /**
   * The four cases that used to fire and must not any more. Each is correct
   * input now: the app fills the blank field from the site altitude, so a
   * caution here would be the app warning the user about its own default.
   */
  it('says nothing whenever a field is left blank, however high the site', () => {
    expect(renderConditions({ launchAltitudeM: 2682 })).toBeNull();
    expect(renderConditions({ launchAltitudeM: 1189, temperatureC: 32.2 })).toBeNull();
    expect(renderConditions({ launchAltitudeM: 2682, temperatureC: null, pressureHPa: 730 })).toBeNull();
    expect(renderConditions({ launchAltitudeM: 213, temperatureC: 15 })).toBeNull();
  });

  it('fires on an altimeter setting typed at a high site', () => {
    // 30 in-Hg = 1015.9 mbar at 1,189 m, where a barometer reads about 878.
    // The one case a default cannot rescue: the user typed a number, and it is
    // the wrong KIND of number.
    const c = renderConditions({ launchAltitudeM: 1189, temperatureC: 32.2, pressureHPa: 1015.9 });
    expect(c).not.toBeNull();
    const t = c!.textContent ?? '';
    expect(t).toMatch(/is about sea-level\s+pressure/);
    expect(t).toMatch(/looks like an altimeter setting/);
    expect(t).toMatch(/878\.356 mbar \(25\.938 inHg\)/);
    // The fix is now "clear it", not "type the right one" — because clearing
    // it gets the right one automatically.
    expect(t).toMatch(/Clear the field/);
    expect(t).toMatch(/See Launch Conditions in the Guide/);
  });

  it.each(['Station pressure', 'Site altitude'])('keeps the CDX1 conversion until an edit to %s', field => {
    const xml = pressureFixture
      .replace('<Altitude>700</Altitude>', '<Altitude>3900</Altitude>')
      .replace('<Pressure>29.92</Pressure>', '<Pressure>31.5</Pressure>');
    const source = importCdx1(xml).launch!;
    const initial = importedLaunch(DEFAULT_CONDITIONS, source);
    expect(initial.pressureHPa).toBeCloseTo(924.708, 2);
    let current = initial;
    function ImportedConditions() {
      const [value, setValue] = useState(initial);
      return <LaunchPanel value={value} onChange={next => { current = next; setValue(next); }}
        onLaunch={() => {}} simulating={false} canLaunch />;
    }
    act(() => root.render(<PrefsProvider><ImportedConditions /></PrefsProvider>));
    const caution = () => host.querySelector('[data-caution="pad-pressure"]');
    const step = (label: string) => act(() => {
      launchBox(label)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(caution()).toBeNull();
    step('Temperature');
    expect(caution()).toBeNull();
    expect(current.cdx1PressureConversion).toEqual(initial.cdx1PressureConversion);
    step(field);
    expect(caution()?.textContent).toContain('Clear the field');
    expect(current.cdx1PressureConversion).toBeUndefined();
    // Another file's station reading carries its own provenance, even at the same numeric value.
    expect(importedLaunch(initial, { pressureHPa: initial.pressureHPa }).cdx1PressureConversion).toBeUndefined();
  });

  it('fires with the temperature blank too — there is no second issue to outrank', () => {
    const c = renderConditions({ launchAltitudeM: 1189, temperatureC: null, pressureHPa: 1015.9 });
    expect(c).not.toBeNull();
    expect(c!.textContent ?? '').toMatch(/is about sea-level\s+pressure/);
  });

  it('says nothing when a plausible station pressure is typed at a high site', () => {
    // A tester who typed the real reading must not be nagged: 878 mbar at
    // 1,189 m is that site's own standard pressure.
    expect(renderConditions({ launchAltitudeM: 1189, temperatureC: 32.2, pressureHPa: 878 })).toBeNull();
    // And a LOW reading is weather or height, never this mistake.
    expect(renderConditions({ launchAltitudeM: 1189, temperatureC: 32.2, pressureHPa: 820 })).toBeNull();
  });

  /**
   * The NaN reproduction, at the panel. An imported site altitude is not
   * clamped by NumField's `max` (that only rejects TYPED text), so a .CDX1
   * stating 150,000 ft reaches the caution intact. `isaPressurePa` is total
   * now, so the caution quotes a real figure instead of "—".
   */
  it('quotes a real pressure at an absurd imported site altitude', () => {
    const c = renderConditions({ launchAltitudeM: 45720, temperatureC: null, pressureHPa: 500 });
    expect(c).not.toBeNull();
    const t = c!.textContent ?? '';
    expect(t).not.toMatch(/NaN/);
    expect(t).not.toMatch(/—\s*(mbar|°C)/);
  });
});

/**
 * Audit 2026-09-30: the blank Temperature and Station pressure boxes, and the
 * value their spinners step from, read the STORED Site altitude, while the
 * flight flies `padAir`'s — clamped into 0–10,000 m. A session stored before
 * that chokepoint with 12,000 m advertised 12 km air, and one spinner step
 * from blank COMMITTED it, at a pad the design flies at 10 km. (A NaN altitude
 * was already read as 0 by the ISA helpers themselves; it is pinned here too.)
 */
describe('a stored site altitude outside the range the flight flies', () => {
  const box = (label: string) => launchBox(label)!;
  const placeholder = (label: string) => box(label).getAttribute('placeholder') ?? '';

  it('shows the air at the altitude flown in the blank boxes', () => {
    renderConditions({ launchAltitudeM: 12000 });
    // Flown at 10,000 m: −50 °C and 264 mbar, not 12 km's −56.5 °C and 193.
    expect(Number(placeholder('Temperature'))).toBeCloseTo(-49.9, 1);
    expect(placeholder('Station pressure')).toBe('265');
    renderConditions({ launchAltitudeM: NaN });
    expect(Number(placeholder('Temperature'))).toBeCloseTo(15, 1);
    expect(placeholder('Station pressure')).toBe('1013');
  });

  it('steps the spinner from that air, so a step commits the flown site’s day', () => {
    renderConditions({ launchAltitudeM: 12000 });
    act(() => {
      box('Temperature').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(lastLaunch?.temperatureC).toBeCloseTo(-48.9, 1);
  });

  it('quotes the flown site, and the pressure clearing would give, in the pad-pressure caution', () => {
    const t = renderConditions({ launchAltitudeM: 12000, pressureHPa: 1013.25 })?.textContent ?? '';
    expect(t).toMatch(/this pad is 10000 m \(32808\.4 ft\) up, where a barometer reads about 264\.999 mbar \(7\.825 inHg\)/);
    expect(t).toMatch(/Clear the field and the app uses 264\.999 mbar \(7\.825 inHg\)/);
    // Neither figure of the STORED site, which the caution quoted before the
    // fix. Its pressure is derived through the caution's own formatter: this
    // guard used to look for "194 mbar", which the app never printed (ISA at
    // 12 km is 19,330 Pa, printed as 193), so that half of it could not fail.
    const stored = `${fmtSi('pressure', 'mbar', isaPressurePa(12000))} mbar`;
    expect(stored).toBe('193 mbar');
    expect(t).not.toContain('12000');
    expect(t).not.toContain(stored);
  });
});

/**
 * THE THIRD LAUNCH BUTTON. This one was enabled with no motor assigned, and
 * the click fell through onLaunch's early return with no message and no
 * navigation — silence — while the vitals strip on the same workspace showed
 * a greyed-out Launch at that moment. FlyScreen's button already took this
 * prop from the same expression; all three agree now.
 */
describe('Launch is disabled until a motor is assigned', () => {
  const launchBtn = () => [...host.querySelectorAll('button')]
    .find((b) => /Launch/.test(b.textContent ?? '')) as HTMLButtonElement | undefined;

  it('is disabled and says why with no motor', () => {
    render(undefined, null, false);
    const b = launchBtn();
    expect(b).toBeTruthy();
    expect(b!.disabled).toBe(true);
    expect(b!.title).toBe('Assign a motor first');
  });

  it('is enabled once one is', () => {
    render(undefined, null, true);
    const b = launchBtn();
    expect(b!.disabled).toBe(false);
    expect(b!.title).toBe('Simulate the flight');
  });
});

/**
 * THE ONE CONSTRUCTION MUST NOT MOVE (weather build, 2026-09-22). Every new
 * launch field is spread into kernelSimOptions only when it changes the flight,
 * so what the kernel is handed for an existing design stays byte-identical
 * through the whole build. Captured from the code BEFORE step 1 changed
 * anything; any drift here re-flies every design in every user's history.
 */
describe('kernelSimOptions is byte-identical for every existing design', () => {
  it('matches the golden, with row 129 explicitly sending the unchanged default limit', () => {
    expect(JSON.stringify(kernelSimOptions(DEFAULT_CONDITIONS))).toBe(
      '{"maxTime":1200,"launchRodLength":1,"launchRodAngle":0,"windAverage":0,"windStdDeviation":0,'
      + '"launchAltitude":0,"launchLatitude":28.61}');
    expect(JSON.stringify(kernelSimOptions({
      ...DEFAULT_CONDITIONS, launchAltitudeM: 1219.2, temperatureC: 35, windAverage: 4, windStdDev: 1,
      launchRodAngleDeg: 5, latitudeDeg: 40.65, timeStepS: 0.02,
    }))).toBe(
      '{"maxTime":1200,"launchRodLength":1,"launchRodAngle":0.08726646259971647,"windAverage":4,"windStdDeviation":1,'
      + '"launchAltitude":1219.2,"temperature":308.15,"pressure":87510.54501623093,"launchLatitude":40.65,'
      + '"timeStep":0.02}');
  });

  // Weather build, step 2: a Rod aim that leaves the flight as it was — 0,
  // the absent key of every design saved before the field, NaN, or any aim
  // with a vertical rod — hands the kernel the same bytes as the golden.
  it('is unchanged by a Rod aim that does not move the flight', () => {
    const golden = JSON.stringify(kernelSimOptions(DEFAULT_CONDITIONS));
    for (const launchRodAimDeg of [0, -0, 360, NaN, Infinity, 90, 180]) {
      // Rod angle 0 (the default): a vertical rod has no direction.
      expect(JSON.stringify(kernelSimOptions({ ...DEFAULT_CONDITIONS, launchRodAimDeg })), String(launchRodAimDeg))
        .toBe(golden);
    }
    const tilted = { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, windAverage: 4 };
    for (const launchRodAimDeg of [0, -0, 360, -720, NaN, 1e-12]) {
      expect(JSON.stringify(kernelSimOptions({ ...tilted, launchRodAimDeg })), String(launchRodAimDeg))
        .toBe(JSON.stringify(kernelSimOptions(tilted)));
    }
  });

  // GS1: an Earth model that flies as spherical — absent (every design saved
  // before the setting), named, or a stored value that is not a method — hands
  // the kernel the golden's bytes; Flat and WGS84 are sent, and nothing else is.
  it('is unchanged by an Earth model that flies as spherical, and sends the other two', () => {
    const golden = JSON.stringify(kernelSimOptions(DEFAULT_CONDITIONS));
    for (const m of [undefined, 'spherical', 'Flat', 'ellipsoid', null]) {
      const geodeticMethod = m as LaunchConditions['geodeticMethod'];
      expect(JSON.stringify(kernelSimOptions({ ...DEFAULT_CONDITIONS, geodeticMethod })), String(m)).toBe(golden);
    }
    for (const m of ['flat', 'wgs84'] as const) {
      const sent = kernelSimOptions({ ...DEFAULT_CONDITIONS, geodeticMethod: m });
      expect(sent.geodeticMethod).toBe(m);
      const { geodeticMethod: _sent, ...rest } = sent;
      expect(JSON.stringify(rest)).toBe(golden);
    }
  });
});

/**
 * GEODETIC CALCULATIONS (board Tier 1 row 2, GS1): desktop OpenRocket's Earth
 * model, as a selector under the coordinates its Coriolis term reads (the grid
 * order is pinned below). It shows what the flight flies, so a design from
 * before the setting reads Spherical Earth, and nothing is written until the
 * user picks.
 */
describe('the geodetic selector', () => {
  const select = () => [...host.querySelectorAll('select')]
    .find((s) => [...s.options].some((o) => o.value === 'wgs84'))!;
  const pick = (v: string) => act(() => {
    select().value = v;
    select().dispatchEvent(new Event('change', { bubbles: true }));
  });

  it('offers desktop’s three, and shows Spherical Earth for a design that never chose', () => {
    renderConditions({});
    expect([...select().options].map((o) => [o.value, o.textContent]))
      .toEqual([['flat', 'Flat Earth'], ['spherical', 'Spherical Earth'], ['wgs84', 'WGS84 ellipsoid']]);
    expect(select().value).toBe('spherical');
    expect(lastLaunch, 'showing the default writes nothing').toBeNull();
  });

  it('writes the model picked, and the flight is handed it', () => {
    renderConditions({});
    pick('flat');
    expect(lastLaunch!.geodeticMethod).toBe('flat');
    expect(kernelSimOptions(lastLaunch!).geodeticMethod).toBe('flat');
    renderConditions({ geodeticMethod: 'flat' });
    expect(select().value).toBe('flat');
    pick('wgs84');
    expect(lastLaunch!.geodeticMethod).toBe('wgs84');
  });

  it('shows a stored value that is not a model as the Spherical Earth it flies', () => {
    renderConditions({ geodeticMethod: 'Flat' as never });
    expect(select().value).toBe('spherical');
  });

  it('is labelled, and carries its help where a screen reader and the keyboard reach it', () => {
    renderConditions({});
    const label = [...host.querySelectorAll('label')].find((l) => l.textContent === 'Geodetic calculations')!;
    expect(label.htmlFor).toBe(select().id);
    const described = select().getAttribute('aria-describedby')!;
    expect(host.querySelector(`#${CSS.escape(described)}`)?.textContent).toBe(GEODETIC_HELP);
    expect(select().closest('.field')!.getAttribute('title')).toBe(GEODETIC_HELP);
    expect(GEODETIC_HELP).toMatch(/desktop’s “Spherical approximation”/);
    expect(GEODETIC_HELP).toMatch(/Flat Earth leaves it out/);
    expect(GEODETIC_HELP).toMatch(/names no model on Flat Earth, and so does this app/);
    // Not shaped like the atmosphere helps, which other tests find by pattern.
    expect(GEODETIC_HELP).not.toMatch(/falling 6\.5|STATION pressure|^Filled in from your Site altitude/);
  });
});

/**
 * DENSITY ALTITUDE (weather build, step 1): a readout of the air the flight
 * flies, under the two air fields it is worked out from (the grid-order test
 * below pins where). Worked numbers in services/atmosphere.test.ts.
 */
describe('the density-altitude readout', () => {
  const readout = () => host.querySelector('[data-readout="density-altitude"]');
  const shown = () => readout()?.querySelector('output');

  afterEach(() => { localStorage.clear(); });

  it('reads the site altitude, muted, when both air fields are blank', () => {
    renderConditions({});
    expect(readout(), 'the readout').toBeTruthy();
    // "0", never fmtSi's ladder "0.000".
    expect(shown()!.textContent).toBe('0');
    expect(shown()!.className).toContain('readout-muted');

    renderConditions({ launchAltitudeM: 1219.2 });
    expect(shown()!.textContent).toBe('1219');
    expect(shown()!.className).toContain('readout-muted');
    expect(shown()!.textContent).not.toMatch(/vs site/);
  });

  it('reads a hot day at a 4,000 ft field, with the difference from the site', () => {
    renderConditions({ launchAltitudeM: 1219.2, temperatureC: 35 });
    expect(shown()!.textContent).toBe('2171 (+952 vs site)');
    expect(shown()!.className).not.toContain('readout-muted');
    // The same Kbf air in feet: 7,124 ft, 3,124 above the 4,000 ft site.
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { distance: 'ft' } }));
    act(() => root.unmount());
    root = createRoot(host);
    renderConditions({ launchAltitudeM: 1219.2, temperatureC: 35 });
    expect(shown()!.textContent).toBe('7124 (+3124 vs site)');
  });

  it('goes negative, unclamped, on an altimeter setting — beside the caution that names it', () => {
    const caution = renderConditions({ launchAltitudeM: 1190, pressureHPa: 1013.25 });
    expect(caution).not.toBeNull();
    expect(shown()!.textContent).toMatch(/^-284 /);
  });

  it('is a readout, not an input, and its help reaches a screen reader', () => {
    renderConditions({});
    const out = shown()!;
    const label = readout()!.querySelector('label')!;
    expect(label.htmlFor).not.toBe('');
    expect(document.getElementById(label.htmlFor)).toBe(out);
    expect(readout()!.querySelector('input')).toBeNull();
    const help = host.querySelector(`#${CSS.escape(out.getAttribute('aria-describedby')!)}`);
    expect(help?.textContent).toBe(DENSITY_ALTITUDE_HELP);
    expect(help?.textContent).toMatch(/Dry air/);
    expect(host.querySelector(`#${CSS.escape(out.getAttribute('aria-labelledby')!)}`)?.textContent)
      .toMatch(/^Density altitude/);
    // Not shaped like the two field helps, which other tests find by pattern.
    expect(DENSITY_ALTITUDE_HELP).not.toMatch(/falling 6\.5|STATION pressure|^Filled in from your Site altitude/);
  });

  // The help's roughly 110 ft (33.5 m) per degree Celsius at a 4,000 ft field, held
  // to the readout's own slope: 105.5 ft/°C on a 95 °F day, 118.6 on a
  // standard one, so 110 sits between them.
  it('moves about 110 ft per °C at a 4,000 ft field, as its help says', () => {
    expect(DENSITY_ALTITUDE_HELP).toContain('roughly 33.5 m [110 ft] for warming from 15 °C [59 °F] to 16 °C [60.8 °F] at a 1,219.2 m [4,000 ft] field');
    const slopeFtPerC = (tC: number) => (densityAltitudeM({ launchAltitudeM: 1219.2, temperatureC: tC + 0.01, pressureHPa: null })
      - densityAltitudeM({ launchAltitudeM: 1219.2, temperatureC: tC - 0.01, pressureHPa: null })) / 0.02 / 0.3048;
    const standardC = isaTemperatureK(1219.2) - 273.15;
    expect(slopeFtPerC(35)).toBeCloseTo(105.5, 1);
    expect(slopeFtPerC(standardC)).toBeCloseTo(118.6, 1);
    expect(110).toBeGreaterThan(slopeFtPerC(35));
    expect(110).toBeLessThan(slopeFtPerC(standardC));
    expect(33 / 0.3048).toBeCloseTo(108.3, 1);
  });
});

/**
 * LONGITUDE (weather build, step 3): a new OPTIONAL field that moves no flight
 * number. Absent, cleared, non-finite and the kernel's own −80.6 all hand the
 * kernel byte-identical options (the golden above), and the box shows what a
 * blank flies rather than NaN or "0.000".
 */
describe('the longitude field', () => {
  const lonInput = () => launchBox('Longitude');

  it('shows hemisphere readouts while leaving signed inputs and stored precision alone', () => {
    renderConditions({ latitudeDeg: 26.380273, longitudeDeg: 80.126879 });
    expect(host.querySelector('[data-coordinate="latitudeDeg"]')?.textContent).toBe('26.380273° N');
    expect(host.querySelector('[data-coordinate="longitudeDeg"]')?.textContent).toBe('80.126879° E');
    expect(lastLaunch).toBeNull();
    renderConditions({ latitudeDeg: -26.380273, longitudeDeg: -80.126879 });
    expect(host.querySelector('[data-coordinate="latitudeDeg"]')!.textContent).toBe('26.380273° S');
    expect(host.querySelector('[data-coordinate="longitudeDeg"]')!.textContent).toBe('80.126879° W');
    renderConditions({ longitudeDeg: null });
    expect(host.querySelector('[data-coordinate="longitudeDeg"]')!.textContent).toBe('80.600000° W (blank; flown default)');
  });

  it('hands the kernel a longitude only when it would move something', () => {
    for (const longitudeDeg of [undefined, null, NaN, -80.6]) {
      expect(kernelSimOptions({ ...DEFAULT_CONDITIONS, longitudeDeg }), String(longitudeDeg))
        .not.toHaveProperty('launchLongitude');
    }
    expect(kernelSimOptions({ ...DEFAULT_CONDITIONS, longitudeDeg: -119.355 }).launchLongitude).toBe(-119.355);
  });

  it('shows the −80.6 a blank flies, for a session that predates the field — not NaN, and no crash', () => {
    renderConditions({});
    const input = lonInput();
    expect(input, 'the Longitude input').toBeTruthy();
    expect(input!.value).toBe('');
    expect(input!.getAttribute('placeholder')).toBe('-80.6');
    renderConditions({ longitudeDeg: -119.355 });
    expect(lonInput()!.value).toBe('-119.355');
  });

  // The guard behind every OPTIONAL launch field: absent must read as blank.
  // Longitude itself cannot catch a regression here — it has no unit spec, so
  // an absent value passes through toUi as undefined and the box is blank
  // either way — but a field WITH a unit spec (the Rod aim the spec plans for
  // step 2 is one) converts undefined to NaN, which the box shows as "—".
  // Pinned on a spec'd field.
  it('renders an absent value of a field with a unit spec as blank, not "—" or NaN', () => {
    const { temperatureC: _gone, ...noTemperature } = DEFAULT_CONDITIONS;
    act(() => {
      root.render(
        <PrefsProvider>
          <LaunchField label="Temperature" field="temperatureC" value={noTemperature as LaunchConditions}
            onChange={() => {}} stepStored={1} nullable />
        </PrefsProvider>,
      );
    });
    expect(host.querySelector('input')!.value).toBe('');
  });

  it('commits null — never undefined — when the box is cleared', () => {
    renderConditions({ longitudeDeg: -119.355 });
    const input = lonInput()!;
    act(() => input.focus());
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(lastLaunch).not.toBeNull();
    expect(Object.hasOwn(lastLaunch!, 'longitudeDeg')).toBe(true);
    expect(lastLaunch!.longitudeDeg).toBeNull();
  });

  it('says which way is negative, and that it moves no flight number', () => {
    renderConditions({});
    const described = lonInput()!.getAttribute('aria-describedby');
    expect(host.querySelector(`#${CSS.escape(described!)}`)?.textContent).toBe(LONGITUDE_HELP);
    // The conversion, not "every US site is negative" — false for Guam, the
    // Northern Marianas and the western Aleutians (review of 2026-09-23).
    expect(LONGITUDE_HELP).toMatch(/119\.06° W is −119\.06/);
    expect(LONGITUDE_HELP).not.toMatch(/every US site/);
    expect(LONGITUDE_HELP).toMatch(/moves no flight number/);
  });

  it('sits beside Latitude in the two-column grid', () => {
    renderConditions({});
    const cells = [...host.querySelectorAll<HTMLElement>('.field-grid > *')].filter(c => c.style.position !== 'absolute');
    const at = (label: string) => cells.findIndex((c) => (c.querySelector('label')?.textContent ?? '').startsWith(label));
    const lat = at('Latitude');
    expect(lat % 2, 'Latitude opens a row').toBe(0);
    expect(at('Longitude')).toBe(lat + 1);
  });
});

/**
 * ☁ GET WEATHER in the panel (weather build, step 3): the button, the strip
 * that says where applied weather came from, the per-field provenance line
 * and the stale-altitude note. The dialog itself is WeatherDialog.test.tsx.
 */
describe('applied weather in the Launch panel', () => {
  const SNAP: WeatherSnapshot = {
    v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
    place: { label: 'Gerlach, Nevada, US', latitudeDeg: 40.65157, longitudeDeg: -119.35519, method: 'search', townCentre: true },
    grid: { latitudeDeg: 40.66386, longitudeDeg: -119.35593 },
    demElevationM: 1202, forAltitudeM: 1202, timezone: 'America/Los_Angeles',
    validUnix: Date.UTC(2026, 8, 26, 21) / 1000, retrievedAt: '2026-09-22T18:00:00.000Z',
    fetched: { temperatureC: 23.3, pressureHPa: 877.2, windSpeedMs: 1.75, windGustMs: 4.6, windFromDeg: 294 },
    applied: { temperatureC: 23.3, pressureHPa: 877.2, windAverage: 1.75, launchAltitudeM: 1202 },
    before: { temperatureC: null, pressureHPa: null, windAverage: 0, launchAltitudeM: 0 },
  };
  const APPLIED: LaunchConditions = {
    ...DEFAULT_CONDITIONS, temperatureC: 23.3, pressureHPa: 877.2, windAverage: 1.75, launchAltitudeM: 1202,
  };
  it.each(['blur', 'ArrowUp', 'ArrowDown'])('S3c-b3 weather Undo restores altitude before focus and %s', action => {
    let stored = DEFAULT_CONDITIONS;
    function AppliedWeather() {
      const [value, setValue] = useState(DEFAULT_CONDITIONS);
      const [weather, setWeather] = useState<WeatherSnapshot | null>(null);
      const change = (next: LaunchConditions) => { stored = next; setValue(next); };
      return <>
        <button onClick={() => { change(applyProposal(value, SNAP.applied)); setWeather(SNAP); }}>Apply weather</button>
        <LaunchPanel value={value} onChange={change} onLaunch={() => {}} simulating={false} canLaunch
          weather={weather} onWeatherUndo={() => { change(undoApply(value, SNAP)); setWeather(null); }} onWeatherDismiss={() => setWeather(null)} />
      </>;
    }
    act(() => root.render(<PrefsProvider><AppliedWeather /></PrefsProvider>));
    act(() => host.querySelector<HTMLButtonElement>('button')!.click());
    expect(stored.launchAltitudeM).toBe(1202);
    const target = host.querySelector<HTMLInputElement>('[data-launch-field="launchAltitudeM"] input')!;
    const undo = [...host.querySelectorAll<HTMLButtonElement>('[data-weather="strip"] button')].find(b => b.textContent === 'Undo')!;
    // A keyboard activation emits click without pointer events.
    act(() => undo.focus());
    act(() => { undo.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })); });
    expect(document.activeElement).toBe(target);
    expect(stored.launchAltitudeM).toBe(0);
    expect(Number(target.value)).toBe(0);
    if (action !== 'blur') act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: action, bubbles: true })); });
    act(() => target.blur());
    const expected = action === 'ArrowUp' ? 50 : 0;
    expect(stored.launchAltitudeM).toBe(expected);
    expect(Number(target.value)).toBe(expected);
  });
  it.each(['Undo', 'Dismiss'])('S3c-b3 restores focus after %s removes the weather receipt', action => {
    function AppliedWeather() {
      const [weather, setWeather] = useState<WeatherSnapshot | null>(SNAP);
      return <LaunchPanel value={APPLIED} onChange={() => {}} onLaunch={() => {}} simulating={false} canLaunch
        weather={weather} onWeatherUndo={() => setWeather(null)} onWeatherDismiss={() => setWeather(null)} />;
    }
    act(() => root.render(<PrefsProvider><AppliedWeather /></PrefsProvider>));
    const target = [...host.querySelectorAll('label')].find(label => label.textContent?.startsWith('Site altitude'))!.control;
    const button = [...host.querySelectorAll<HTMLButtonElement>('[data-weather="strip"] button')].find(b => b.textContent === action)!;
    act(() => button.click());
    expect(host.querySelector('[data-weather="strip"]')).toBeNull();
    expect(document.activeElement).toBe(target);
  });
  let calls: string[];
  it.each(['clear', 'estimate', 'estimate callback'])('S3c-b3/S3c-g13 restores focus after weather %s removes its control', action => {
    function AppliedWeather() {
      const [value, setValue] = useState({ ...APPLIED, launchAltitudeM: action === 'clear' ? 1524 : APPLIED.launchAltitudeM });
      return <LaunchPanel value={value} onChange={setValue} onLaunch={() => {}} simulating={false} canLaunch weather={SNAP}
        onWeatherUndo={() => {}} onWeatherDismiss={() => {}}
        onWeatherSigma={action === 'estimate callback' ? sigma => setValue({ ...value, windStdDev: sigma }) : undefined} />;
    }
    act(() => root.render(<PrefsProvider><AppliedWeather /></PrefsProvider>));
    const target = host.querySelector<HTMLInputElement>(`[data-launch-field="${action === 'clear' ? 'launchAltitudeM' : 'windStdDev'}"] input`)!;
    const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.startsWith(action === 'clear' ? 'Clear both' : 'Estimate from forecast gust'))!;
    act(() => button.click());
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(target);
  });
  function renderWeather(value: LaunchConditions, weather: WeatherSnapshot | null, withButton = true) {
    calls = [];
    lastLaunch = null;
    act(() => {
      root.render(
        <PrefsProvider>
          <LaunchPanel value={value} onChange={(v) => { lastLaunch = v; }} onLaunch={() => {}} simulating={false}
            canLaunch weather={weather}
            onGetWeather={withButton ? () => { calls.push('get'); } : undefined}
            onWeatherUndo={() => { calls.push('undo'); }} onWeatherDismiss={() => { calls.push('dismiss'); }} />
        </PrefsProvider>,
      );
    });
  }
  const strip = () => host.querySelector('[data-weather="strip"]');
  it('Dec21:S7d-3 uses the retained wind for its marker, gust offer and compass', () => {
    const patch = { temperatureC: 25 };
    const later: WeatherSnapshot = { ...SNAP, applied: patch, validUnix: SNAP.validUnix + 3600,
      fetched: { ...SNAP.fetched, windSpeedMs: 8, windGustMs: 14, windFromDeg: 180 } };
    const earlier = { ...SNAP, endpoint: 'archive' as const, applied: { windAverage: APPLIED.windAverage } };
    renderWeather({ ...APPLIED, ...patch, launchAltitudeM: 1524 }, carryWeatherProvenance(earlier, later, APPLIED));
    expect(provenance('windAverage')).toBe('reanalysis');
    expect(host.querySelector('.gust-estimate button')?.textContent).toBe('Estimate from reanalysis gust');
    expect(host.querySelector('[data-direction="weather"]')?.getAttribute('transform')).toBe('rotate(294 50 50)');
    expect(host.querySelector('[data-weather="stale"]')?.textContent).toMatch(/Caution: These came from the forecast for /);
    const windOnly = carryWeatherProvenance(earlier, later, APPLIED);
    renderWeather({ ...APPLIED, temperatureC: null, pressureHPa: null, launchAltitudeM: 1524 }, windOnly);
    expect(host.querySelector('[data-weather-slot="stale"]')?.textContent).toBe('');
  });
  it('Dec21:S7d-g1 marks a legacy gust estimate after another wind is applied', () => {
    const earlier: WeatherSnapshot = { ...SNAP, endpoint: 'archive', sigmaEstimate: {
      applied: 0.95, before: 0.7, origin: { endpoint: 'archive', windSpeedMs: 1.75, windGustMs: 4.6 },
    } };
    const patch = { windAverage: 8 };
    const later: WeatherSnapshot = { ...SNAP, applied: patch, validUnix: SNAP.validUnix + 3600,
      fetched: { ...SNAP.fetched, windSpeedMs: 8, windGustMs: 14, windFromDeg: 180 } };
    const launch = { ...APPLIED, windStdDev: 0.95 };
    renderWeather({ ...launch, ...patch }, carryWeatherProvenance(earlier, later, launch));
    expect(provenance('windStdDev')).toBe('estimate from the reanalysis gust');
    expect(strip()?.textContent).toContain('Wind gusts σ from Gerlach, Nevada, US (ERA5 reanalysis');
  });
  it('N005 weather provenance quotes the four-decimal wind field', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ fieldPrecision: 4, units: { windspeed: 'm/s' } }));
    try {
      renderWeather({ ...APPLIED, windAverage: 2 }, {
        ...SNAP, fetched: { ...SNAP.fetched, windSpeedMs: 1.0625 },
        applied: { ...SNAP.applied, windAverage: 1.0625 },
      });
      expect(launchBox('Wind avg')!.closest('.field')!.textContent).toContain('edited — forecast said 1.0625 m/s');
      expect(lastLaunch).toBeNull();
    } finally { localStorage.clear(); }
  });
  it.each([0.1, 5.1, 33.3])('N014 prints clean fractional bearings: %s degrees', (aim) => {
    const value = { ...APPLIED, launchRodAngleDeg: 5, launchRodAimDeg: aim };
    const before = kernelSimOptions(value);
    renderWeather(value, { ...SNAP, fetched: { ...SNAP.fetched, windFromDeg: aim } });
    const compass = host.querySelector('[data-launch-compass]')!;
    const rodText = `Rod lean ${aim}° clockwise relative to wind`;
    expect(compass.querySelector('figcaption')!.textContent).toBe(rodText);
    expect(compass.querySelector('svg')!.getAttribute('aria-label')).toBe(rodText);
    expect(compass.querySelector('[data-direction="rod"]')!.getAttribute('transform')).toBe(`rotate(${aim} 50 50)`);
    expect(compass.querySelector('[data-direction="weather"]')!.getAttribute('transform')).toBe(`rotate(${aim} 50 50)`);
    expect(compass.querySelectorAll('figcaption')[1]!.textContent).toContain(`Weather wind from ${aim}°`);
    expect(compass.querySelectorAll('svg')[1]!.getAttribute('aria-label')).toContain(`Weather wind from ${aim}°`);
    expect(lastLaunch).toBeNull();
    expect(kernelSimOptions(value)).toEqual(before);
  });

  it('N014 formats a radian-derived aim in the selected angle unit', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ fieldPrecision: 4, units: { angle: 'rad' } }));
    const value = { ...APPLIED, launchRodAngleDeg: -5, launchRodAimDeg: 0.1 * 180 / Math.PI };
    renderWeather(value, { ...SNAP, fetched: { ...SNAP.fetched, windFromDeg: 359.9999999999 } });
    const compass = host.querySelector('[data-launch-compass]')!;
    const rodText = 'Rod lean 3.2416 rad clockwise relative to wind (negative Rod angle reverses the aim)';
    expect(compass.querySelector('figcaption')!.textContent).toBe(rodText);
    expect(compass.querySelector('svg')!.getAttribute('aria-label')).toBe(rodText);
    expect(compass.querySelector('[data-direction="weather"]')!.getAttribute('transform')).toBe('rotate(0 50 50)');
    expect(lastLaunch).toBeNull();
    localStorage.clear();
  });

  it.each([0, 90, 180, 270, 450])('N014 labels weather from %s degrees without changing launch inputs', (bearing) => {
    const value = { ...APPLIED, launchRodAngleDeg: 5, launchRodAimDeg: 90 };
    const before = kernelSimOptions(value);
    renderWeather(value, { ...SNAP, fetched: { ...SNAP.fetched, windFromDeg: bearing } });
    const compass = host.querySelector('[data-launch-compass]')!;
    expect(compass).not.toBeNull();
    expect(compass.querySelector('[data-direction="weather"]')!.getAttribute('transform'))
      .toBe(`rotate(${bearing % 360} 50 50)`);
    expect(compass.querySelector('[data-direction="rod"]')!.getAttribute('transform')).toBe('rotate(90 50 50)');
    expect(compass.textContent).toContain('Weather wind from');
    expect(compass.textContent).toContain('display only');
    expect(compass.textContent).toContain('relative to wind');
    expect(lastLaunch).toBeNull();
    expect(kernelSimOptions(value)).toEqual(before);
  });

  it('N014 reverses negative tilt and marks a vertical rod without inventing a north bearing', () => {
    renderWeather({ ...APPLIED, launchRodAngleDeg: -5, launchRodAimDeg: -90 }, null);
    let compass = host.querySelector('[data-launch-compass]')!;
    expect(compass.querySelector('[data-direction="rod"]')!.getAttribute('transform')).toBe('rotate(90 50 50)');
    expect(compass.querySelector('[data-direction="weather"]')).toBeNull();
    expect(compass.textContent).toContain('Weather wind bearing unavailable');
    expect(compass.textContent).toContain('negative Rod angle');
    renderWeather({ ...APPLIED, launchRodAngleDeg: 0 }, { ...SNAP, fetched: { ...SNAP.fetched, windFromDeg: null } });
    compass = host.querySelector('[data-launch-compass]')!;
    expect(compass.querySelector('[data-direction="rod"]')).toBeNull();
    expect(compass.textContent).toContain('Vertical rod: no lean direction');
    expect(lastLaunch).toBeNull();
  });
  const provenance = (field: string) => host.querySelector(`[data-provenance="${field}"]`)?.textContent ?? null;
  const btn = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

  it('shows hemispheres for an older saved coordinate label without rewriting the record', () => {
    const weather: WeatherSnapshot = {
      ...SNAP, place: { label: '26.380, 80.127', latitudeDeg: 26.380273, longitudeDeg: 80.126879, method: 'coordinates' },
    };
    renderWeather(APPLIED, weather);
    expect(strip()!.textContent).toContain('26.380° N, 80.127° E');
    expect(weather.place.label).toBe('26.380, 80.127');
    expect(lastLaunch).toBeNull();
  });

  it('offers ☁ Get weather… in the heading, greyed out offline with the reason', () => {
    renderWeather(DEFAULT_CONDITIONS, null);
    const b = host.querySelector<HTMLButtonElement>('.panel-head .weather-btn')!;
    expect(b.textContent).toBe('☁ Get weather…');
    // "weather", not "forecast": an older date fetches the ERA5 reanalysis.
    expect(b.title).toMatch(/^Fetch one hour’s weather/);
    act(() => b.click());
    expect(calls).toEqual(['get']);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(b.disabled).toBe(true);
    expect(b.title).toBe('Needs a connection — the weather comes from Open-Meteo. Everything else works offline.');
    act(() => { window.dispatchEvent(new Event('online')); });
    renderWeather(DEFAULT_CONDITIONS, null, false);
    expect(host.querySelector('.weather-btn')).toBeNull();
  });

  it('says where the numbers came from, credits Open-Meteo and GeoNames, and is not a caution', () => {
    renderWeather(APPLIED, SNAP);
    expect(strip()!.getAttribute('role')).toBeNull();
    // Both dates in one format — "Sep", never en-GB's "Sept" — and no year
    // on a forecast. (The fetch date is in the browser's zone: 18:00 UTC is
    // the 22nd from UTC−12 to UTC+5.)
    expect(strip()!.textContent).toMatch(/^Forecast for Gerlach, Nevada, US · 2:00 PM PDT, Sat 26 Sep · fetched Tue 22 Sep(?![\w])/);
    const links = [...strip()!.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['https://open-meteo.com/', 'https://creativecommons.org/licenses/by/4.0/', 'https://www.geonames.org/']);
    expect(strip()!.classList.contains('field-caution')).toBe(false);
    expect(host.querySelector('.field-caution')).toBeNull();
    expect(host.querySelector('[data-weather="stale"]')).toBeNull();
  });

  it('Dec21:S3d-b13 keeps stable text-only status nodes and announces the stale-weather tier', () => {
    renderWeather(DEFAULT_CONDITIONS, null);
    const status = host.querySelector('[data-weather="status"]')!;
    expect(status).not.toBeNull();
    const wrapper = status.parentElement!;
    const staleSlot = wrapper.querySelector('[data-weather-slot="stale"]')!;
    const staleStatus = staleSlot.querySelector('[role="status"]')!;
    const stable = () => {
      expect(host.querySelector('[data-weather="status"]')).toBe(status);
      expect(wrapper.querySelector('[data-weather-slot="stale"] > [role="status"]')).toBe(staleStatus);
      expect(wrapper.querySelectorAll('[data-weather-slot]')).toHaveLength(1);
      expect(staleSlot.tagName).toBe('DIV');
      for (const live of [status, staleStatus]) {
        expect(live.getAttribute('role')).toBe('status');
        expect(live.querySelector('button, a')).toBeNull();
      }
    };
    expect(status.tagName).toBe('SPAN');
    expect(staleStatus).not.toBeNull();
    expect(wrapper.textContent).toBe('');
    stable();
    renderWeather(APPLIED, SNAP);
    stable();
    expect(status.textContent).toContain('Forecast for Gerlach');
    expect(staleStatus.textContent).toBe('');
    renderWeather({ ...APPLIED, launchAltitudeM: 1524 }, SNAP);
    stable();
    expect(staleStatus.textContent).toMatch(/Caution: .*Site altitude is now 1,524 m \(5,000 ft\)\./);
    const stale = host.querySelector('[data-weather="stale"]')!;
    expect(stale.textContent).toMatch(/Caution: These came from.*Fetch again/);
    expect(wrapper.textContent?.match(/Caution:/g)).toHaveLength(1);
    expect(btn('Undo')!.compareDocumentPosition(stale) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(status.textContent).not.toMatch(/Undo|Dismiss|Fetch again|Clear both|Open-Meteo|GeoNames/);
    const retainedAir = carryWeatherProvenance(SNAP, { ...SNAP, applied: { windAverage: APPLIED.windAverage } }, APPLIED);
    renderWeather({ ...APPLIED, launchAltitudeM: 1524 }, retainedAir);
    expect(staleStatus.textContent).toContain('Caution: The launch still uses weather values for a previous altitude.');
    renderWeather(APPLIED, null);
    stable();
    expect(wrapper.textContent).toBe('');
    expect([...wrapper.childNodes].some((n) => n.nodeType === Node.TEXT_NODE)).toBe(false);
  });

  it('marks each field the weather set, and what the forecast said once it is edited', () => {
    renderWeather(APPLIED, SNAP);
    expect(provenance('temperatureC')).toBe('forecast');
    expect(provenance('launchAltitudeM')).toBe('terrain model');
    expect(provenance('windStdDev')).toBeNull();
    expect(provenance('latitudeDeg')).toBeNull();
    renderWeather({ ...APPLIED, temperatureC: 30 }, SNAP);
    expect(provenance('temperatureC')).toBe('edited — forecast said 23.3 °C (73.9 °F)');
    renderWeather(APPLIED, null);
    expect(provenance('temperatureC')).toBeNull();
  });

  it('says so when the Site altitude moves under the applied air, and offers both fixes', () => {
    renderWeather({ ...APPLIED, launchAltitudeM: 1524 }, SNAP);
    const stale = host.querySelector('[data-weather="stale"]')!;
    expect(stale.textContent).toMatch(/Caution: These came from the forecast for 1,202 m \(3,943\.6 ft\); Site altitude is now 1,524 m \(5,000 ft\)\./);
    // D7 §5, L12: the affected fields say it beside their own numbers; the wind does not.
    expect(provenance('temperatureC')).toBe('forecast for the previous altitude, 1,202 m (3,943.6 ft)');
    expect(provenance('pressureHPa')).toBe('forecast for the previous altitude, 1,202 m (3,943.6 ft)');
    expect(provenance('windAverage')).toBe('forecast');
    act(() => btn('Fetch again')!.click());
    expect(calls).toEqual(['get']);
    act(() => btn('Clear both — standard air for 1,524 m (5,000 ft)')!.click());
    expect(lastLaunch).toMatchObject({ temperatureC: null, pressureHPa: null, launchAltitudeM: 1524, windAverage: 1.75 });
  });

  it('routes Undo and Dismiss to App', () => {
    renderWeather(APPLIED, SNAP);
    act(() => btn('Undo')!.click());
    act(() => btn('Dismiss')!.click());
    expect(calls).toEqual(['undo', 'dismiss']);
  });

  // Fetch again is its own way into the dialog — App opens it on the applied
  // weather's date and hour, where ☁ Get weather opens on today.
  it('routes Fetch again to its own handler when App gives one', () => {
    const got: string[] = [];
    act(() => {
      root.render(
        <PrefsProvider>
          <LaunchPanel value={{ ...APPLIED, launchAltitudeM: 1524 }} onChange={() => {}} onLaunch={() => {}}
            simulating={false} canLaunch weather={SNAP}
            onGetWeather={() => { got.push('get'); }} onWeatherFetchAgain={() => { got.push('again'); }} />
        </PrefsProvider>,
      );
    });
    act(() => btn('Fetch again')!.click());
    act(() => host.querySelector<HTMLButtonElement>('.panel-head .weather-btn')!.click());
    expect(got).toEqual(['again', 'get']);
  });

  // The ERA5 archive is the weather as it was, not a forecast (spec §3.1;
  // review of 2026-09-23): nothing that names the source may say "forecast".
  it('calls an ERA5 answer a reanalysis — in the strip, the stale line, each field and the σ chip', () => {
    const ERA5: WeatherSnapshot = { ...SNAP, endpoint: 'archive', validUnix: Date.UTC(2025, 5, 14, 21) / 1000 };
    renderWeather(APPLIED, ERA5);
    // With its year, on both dates: an ERA5 date can be any day back to 1940.
    expect(strip()!.textContent).toMatch(/^ERA5 reanalysis for Gerlach, Nevada, US · 2:00 PM PDT, Sat 14 Jun 2025 · fetched Tue 22 Sep 2026(?![\w])/);
    expect(provenance('temperatureC')).toBe('reanalysis');
    expect(provenance('windAverage')).toBe('reanalysis');
    expect(provenance('launchAltitudeM')).toBe('terrain model');
    expect(host.querySelector('.gust-estimate button')!.textContent).toBe('Estimate from reanalysis gust');
    renderWeather({ ...APPLIED, temperatureC: 30, launchAltitudeM: 1524 }, ERA5);
    expect(provenance('temperatureC')).toBe('edited — reanalysis said 23.3 °C (73.9 °F)');
    expect(host.querySelector('[data-weather="stale"]')!.textContent)
      .toMatch(/Caution: These came from the reanalysis for 1,202 m \(3,943\.6 ft\);/);
    expect(host.querySelector('[data-weather="strip"]')!.textContent).not.toMatch(/forecast/i);
  });

  // Offline, the strip's Fetch again greys out with the same reason ☁ Get
  // weather gives: it opens the same dialog, whose every request would fail.
  it('greys out the stale line’s Fetch again offline, with the reason', () => {
    renderWeather({ ...APPLIED, launchAltitudeM: 1524 }, SNAP);
    const again = () => btn('Fetch again')! as HTMLButtonElement;
    expect(again().disabled).toBe(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    try {
      expect(again().disabled).toBe(true);
      expect(again().title).toBe('Needs a connection — the weather comes from Open-Meteo. Everything else works offline.');
      act(() => again().click());
      expect(calls).toEqual([]);
    } finally {
      act(() => { window.dispatchEvent(new Event('online')); });
    }
    expect(again().disabled).toBe(false);
  });

  // Step 4: the chip is a full-width row of the grid, right under the wind
  // pair. The grid is a fixed two columns, so σ must be a RIGHT cell (an odd
  // index) for the chip to start a clean row — a mechanism, not a warning.
  it('offers σ from the forecast gust in a full-width row right after σ, and writes it only on a click', () => {
    renderWeather(APPLIED, SNAP);
    const cells = [...host.querySelectorAll<HTMLElement>('.field-grid > *')].filter(c => c.style.position !== 'absolute');
    const sigma = cells.findIndex((c) => (c.querySelector('label')?.textContent ?? '').startsWith('Wind gusts σ'));
    expect(sigma % 2, 'σ is the right-hand cell').toBe(1);
    const chip = cells[sigma + 1]!;
    expect(chip.classList.contains('gust-estimate')).toBe(true);
    // 1.75 m/s gusting 4.6: (4.6 − 1.75) / 3 = 0.95.
    expect(lastLaunch).toBeNull();
    act(() => chip.querySelector<HTMLButtonElement>('button')!.click());
    expect(lastLaunch!.windStdDev).toBe(0.95);
    expect({ ...lastLaunch!, windStdDev: APPLIED.windStdDev }).toEqual(APPLIED);
  });

  // What the chip offers, what it writes and what the σ box then shows are one
  // number, and the average in its arithmetic is the Wind avg box's — in m/s
  // and in mph (review of 2026-09-23: the chip printed 0.9 and 1.8 over boxes
  // reading 0.95 and 1.75).
  it('offers the σ the box will show, and states the arithmetic in the boxes’ own digits', () => {
    const box = (label: string) => launchBox(label)!.value;
    const chip = () => host.querySelector('.gust-estimate')!.textContent!;
    for (const unit of ['m/s', 'mph']) {
      // A fresh root, so PrefsProvider reads the unit afresh.
      act(() => root.unmount());
      root = createRoot(host);
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { windspeed: unit } }));
      renderWeather(APPLIED, SNAP);
      const offered = /σ ≈ ([\d.]+) /.exec(chip())![1]!;
      act(() => host.querySelector<HTMLButtonElement>('.gust-estimate button')!.click());
      renderWeather(lastLaunch!, SNAP);
      // Estimate now focuses this input; blur to check its display formatting,
      // rather than the extra precision deliberately shown while editing.
      act(() => launchBox('Wind gusts σ')!.blur());
      expect(box('Wind gusts σ'), unit).toBe(offered);
      const sum = /\(([\d.]+) \S+ \[[^\]]*\] − ([\d.]+) \S+ \[[^\]]*\]\)\s+÷ 3 = ([\d.]+) /.exec(chip())!;
      expect(sum[2], unit).toBe(box('Wind avg'));
      expect(sum[3], unit).toBe(offered);
    }
    localStorage.removeItem('online-openrocket.prefs.v1');
  });

  it('keeps σ a right-hand cell with no forecast too, and shows no chip then', () => {
    renderWeather(DEFAULT_CONDITIONS, null);
    const cells = [...host.querySelectorAll<HTMLElement>('.field-grid > *')].filter(c => c.style.position !== 'absolute');
    const sigma = cells.findIndex((c) => (c.querySelector('label')?.textContent ?? '').startsWith('Wind gusts σ'));
    expect(sigma % 2).toBe(1);
    expect(host.querySelector('.gust-estimate')).toBeNull();
  });
});

/**
 * ROD AIM (weather build, step 2): the rod's lean measured from straight into
 * the wind. It moves the flight only through `rodDirection`, and only when the
 * rod is tilted and aimed away from the wind — every other case hands the
 * kernel the golden above, byte for byte.
 */
describe('the rod-aim field', () => {
  const aimInput = () => launchBox('Rod aim');

  it('normalises any angle into (−180°, 180°]', () => {
    expect(ROD_AIM_DEG_RANGE).toEqual([-180, 180]);
    expect(normalizeRodAimDeg(0)).toBe(0);
    expect(normalizeRodAimDeg(90)).toBe(90);
    expect(normalizeRodAimDeg(-90)).toBe(-90);
    expect(normalizeRodAimDeg(180)).toBe(180);
    expect(normalizeRodAimDeg(-180)).toBe(180);
    expect(normalizeRodAimDeg(540)).toBe(180);
    expect(normalizeRodAimDeg(270)).toBe(-90);
    expect(normalizeRodAimDeg(-450)).toBe(-90);
  });

  // Normalising passes through 360.1, which alone turns 0.1 into
  // 0.10000000000002274; the flight, the key and the .ork use the aim rounded
  // to 1e-9°, so it flies — and reopens as — the number typed.
  it('flies the aim as typed, not normalisation’s last-bit noise', () => {
    expect(normalizeRodAimDeg(0.1)).not.toBe(0.1);
    expect(canonicalRodAimDeg(0.1)).toBe(0.1);
    expect(canonicalRodAimDeg(33.3)).toBe(33.3);
    expect(canonicalRodAimDeg(-0.1)).toBe(-0.1);
    expect(canonicalRodAimDeg(-179.99999999999997)).toBe(180);
    expect(Object.is(canonicalRodAimDeg(-0), 0)).toBe(true);
    expect(Object.is(canonicalRodAimDeg(-1e-12), 0)).toBe(true);
    expect(canonicalRodAimDeg(NaN)).toBeNaN();
    expect(flownRodAimDeg({ launchRodAngleDeg: 5, launchRodAimDeg: 0.1 })).toBe(0.1);
    expect(kernelSimOptions({ ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg: 0.1 }).launchRodDirection)
      .toBe(Math.PI / 2 + (0.1 * Math.PI) / 180);
  });

  it('flies an aim only when the rod is tilted and the aim is off the wind', () => {
    for (const l of [
      DEFAULT_CONDITIONS,
      { ...DEFAULT_CONDITIONS, launchRodAimDeg: 0 },
      { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 0, launchRodAimDeg: 90 },
      { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg: NaN },
      { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg: 360 },
      { ...DEFAULT_CONDITIONS, launchRodAngleDeg: NaN, launchRodAimDeg: 90 },
    ]) {
      expect(flownRodAimDeg(l), JSON.stringify(l)).toBeNull();
      expect(kernelSimOptions(l), JSON.stringify(l)).not.toHaveProperty('launchRodDirection');
    }
  });

  it('hands the kernel the wind’s own direction plus the aim, in radians', () => {
    const at = (launchRodAimDeg: number) =>
      kernelSimOptions({ ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg }).launchRodDirection;
    expect(at(180)).toBe(Math.PI / 2 + Math.PI);
    expect(at(540)).toBe(Math.PI / 2 + Math.PI);
    expect(at(-180)).toBe(Math.PI / 2 + Math.PI);
    expect(at(90)).toBe(Math.PI / 2 + Math.PI / 2);
    expect(at(-90)).toBe(Math.PI / 2 - Math.PI / 2);
    // A negative rod angle is a real, different setting, still aimed.
    expect(kernelSimOptions({ ...DEFAULT_CONDITIONS, launchRodAngleDeg: -5, launchRodAimDeg: 90 }).launchRodDirection)
      .toBe(Math.PI);
  });

  it('shows 0 for a design saved before the field — not blank, "0.000" or NaN — and writes nothing', () => {
    renderConditions({});
    const input = aimInput();
    expect(input, 'the Rod aim input').toBeTruthy();
    expect(input!.value).toBe('0');
    expect(input!.getAttribute('aria-label')).toBeNull();
    expect(launchBox('Rod aim')).toBe(input);
    expect(lastLaunch).toBeNull();
    renderConditions({ launchRodAngleDeg: 5, launchRodAimDeg: 135 });
    expect(aimInput()!.value).toBe('135');
  });

  it('commits a typed aim in degrees, and refuses one outside ±180°', () => {
    renderConditions({ launchRodAngleDeg: 5 });
    const input = aimInput()!;
    const type = (text: string) => {
      act(() => input.focus());
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    type('-90');
    expect(lastLaunch!.launchRodAimDeg).toBe(-90);
    lastLaunch = null;
    type('200');
    expect(lastLaunch).toBeNull();
  });

  it('says what 0 means, which way is positive, and that a vertical rod ignores it', () => {
    renderConditions({});
    const described = aimInput()!.getAttribute('aria-describedby');
    expect(host.querySelector(`#${CSS.escape(described!)}`)?.textContent).toBe(ROD_AIM_HELP);
    expect(ROD_AIM_HELP).toMatch(/0° \(the default\) leans it into the wind/);
    expect(ROD_AIM_HELP).toMatch(/positive to your right as you face into the wind/);
    expect(ROD_AIM_HELP).toMatch(/only matters when Rod angle is not 0/);
    // Not shaped like the atmosphere helps, which other tests find by pattern.
    expect(ROD_AIM_HELP).not.toMatch(/falling 6\.5|STATION pressure|^Filled in from your Site altitude/);
  });

  /**
   * THE GRID ORDER (spec §0.4, decision D8). `.field-grid` is a fixed two
   * columns, so the order of its children IS the layout: Rod angle beside the
   * Rod aim it is read with, the wind pair, then Rod length beside Site
   * altitude, the air, Density altitude beside Time step, and the site's
   * coordinates last. σ must stay a RIGHT-hand cell so the gust chip's
   * full-width row under it starts clean (the weather tests pin the chip).
   */
  it('lays the panel out in the two-column order, with σ in the right-hand cell', () => {
    renderConditions({});
    const cells = [...host.querySelectorAll<HTMLElement>('.field-grid > *')].filter(c => c.style.position !== 'absolute');
    const order = ['Rod angle', 'Rod aim', 'Wind avg', 'Wind gusts σ', 'Rod length', 'Site altitude',
      'Temperature', 'Station pressure', 'Density altitude', 'Time step', 'Latitude', 'Longitude',
      'Geodetic calculations', 'Maximum flight time'];
    expect(cells.map((c) => {
      const text = c.querySelector('label')?.textContent ?? '';
      return order.find((o) => text.startsWith(o)) ?? text;
    })).toEqual(order);
    const sigma = cells.findIndex((c) => (c.querySelector('label')?.textContent ?? '').startsWith('Wind gusts σ'));
    expect(sigma % 2, 'σ is the right-hand cell').toBe(1);
  });
});

describe('guide allowance controls', () => {
  it('explains the actual length, tower fallback, and off behavior distinctly', () => {
    expect(rodLengthHelp(true)).toContain("Enter the rod's or rail's real length");
    expect(rodLengthHelp(true)).toContain('second-to-last station on their line');
    expect(rodLengthHelp(true)).toContain('shorter distance');
    expect(rodLengthHelp(false)).toContain('no launch lug or rail button');
    expect(rodLengthHelp(true, false)).toContain('entered length is flown as the guided length');
  });
  it.each(['launchlug', 'railbutton', 'protuberance'] as const)('recognises nested %s guides', (type) => {
    expect(hasLaunchGuides({ components: [{ type: 'stage', children: [{ type } as import('@online-openrocket/engine').ComponentNode] }] })).toBe(type !== 'protuberance');
  });
  it('shows accessible guide help and a default-on toggle only with guides', () => {
    let value: LaunchConditions = { ...DEFAULT_CONDITIONS };
    const mount = (hasLaunchGuide: boolean) => act(() => root.render(<PrefsProvider>
      <LaunchPanel value={value} hasLaunchGuide={hasLaunchGuide} onChange={v => { value = v; }}
        onLaunch={() => {}} simulating={false} canLaunch />
    </PrefsProvider>));
    mount(true);
    const label = [...host.querySelectorAll('label')].find(l => l.textContent?.includes('Allow for lug'))!;
    const toggle = label.querySelector('input')!;
    expect(toggle.checked).toBe(true);
    expect(host.textContent).toContain(rodLengthHelp(true));
    const rodInput = launchBox('Rod length')!;
    const description = document.getElementById(rodInput.getAttribute('aria-describedby')!);
    expect(description?.textContent).toBe(rodLengthHelp(true));
    act(() => toggle.click());
    expect(value.launchGuideAllowance).toBe(false);
    mount(true);
    expect(host.textContent).toContain(rodLengthHelp(true, false));
    expect(kernelSimOptions(value).guideAllowance).toBe(false);
    mount(false);
    expect(host.textContent).not.toContain('Allow for lug and rail-button positions');
    expect(host.textContent).toContain(rodLengthHelp(false));
    expect(host.textContent).not.toContain('Do not shorten');
  });
});


describe('OR #2731 model-selected pad displays', () => {
  const models = [['classic', false], ['classic', true], ['supersonic', false]] as const;
  it.each(models)('qualifies pressure thrust in the pad caution for %s (Kbf %s)', (aeroMode, effectiveKbf) => {
    const text = renderConditions({ launchAltitudeM: 1200, pressureHPa: 1013 },
      { aeroMode, effectiveKbf })?.textContent;
    const pressureModel = aeroMode === 'supersonic' || effectiveKbf;
    expect(text).toContain('more drag');
    expect(text?.includes('extra thrust')).toBe(pressureModel);
    if (pressureModel) expect(text).toContain('when the app applies nozzle pressure corrections');
    expect(DENSITY_ALTITUDE_HELP).toContain('Models that include motor pressure thrust use the actual pressure.');
  });

  it('keeps Classic placeholders and density altitude, while Kbf uses geopotential ISA', () => {
    for (const [model, pressure] of [
      [{ aeroMode: 'classic', effectiveKbf: false }, '264'],
      [{ aeroMode: 'classic', effectiveKbf: true }, '265'],
      [{ aeroMode: 'supersonic', effectiveKbf: false }, '265'],
      [{ aeroMode: 'hybrid', effectiveKbf: false }, '265'],
    ] as const) {
      renderConditions({ launchAltitudeM: 10000 }, model);
      expect(launchBox('Station pressure')!.placeholder).toBe(pressure);
    }
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { distance: 'ft' } }));
    act(() => root.unmount());
    root = createRoot(host);
    renderConditions({ launchAltitudeM: 1219.2, temperatureC: 35 }, { aeroMode: 'classic', effectiveKbf: false });
    expect(host.querySelector('[data-readout="density-altitude"] output')!.textContent).toBe('7122 (+3122 vs site)');
    renderConditions({ launchAltitudeM: 1219.2, temperatureC: 35 }, { aeroMode: 'classic', effectiveKbf: true });
    expect(host.querySelector('[data-readout="density-altitude"] output')!.textContent).toBe('7124 (+3124 vs site)');
  });
});
