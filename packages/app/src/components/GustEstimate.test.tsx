// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { GustEstimate } from './GustEstimate.js';
import { DEFAULT_CONDITIONS, type LaunchConditions } from './LaunchPanel.js';
import { LaunchField } from './LaunchPanel.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The gust-to-σ chip (weather build, step 4): offered, labelled, and never
 * written without a click. The worked pair is mean 5 m/s, gust 11 m/s →
 * σ 2 m/s, intensity 40 % (convective).
 */

let host: HTMLDivElement;
let root: Root;
let changes: LaunchConditions[];

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  changes = [];
  localStorage.clear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

const FIVE: LaunchConditions = { ...DEFAULT_CONDITIONS, windAverage: 5, windStdDev: 0 };

function render(value: LaunchConditions, forecastWind: { meanMs: number; gustMs: number } | null = { meanMs: 5, gustMs: 11 },
  estimatedSigmaMs?: number) {
  act(() => {
    root.render(
      <PrefsProvider>
        <GustEstimate value={value} onChange={(v) => { changes.push(v); }} forecastWind={forecastWind} estimatedSigmaMs={estimatedSigmaMs} />
      </PrefsProvider>,
    );
  });
}
const chip = () => host.querySelector('.gust-estimate');
const button = () => host.querySelector<HTMLButtonElement>('.gust-estimate button');
const text = () => chip()?.textContent ?? '';

it('keeps the same status through moving away from the forecast and back', () => {
  render(FIVE);
  const status = host.querySelector('[role="status"]');
  render({ ...FIVE, windAverage: 7 });
  expect(host.querySelector('[role="status"]')).toBe(status);
  expect(status?.textContent).toBe('');
  expect((status as HTMLElement).style.position).toBe('absolute');
  render(FIVE);
  expect(host.querySelector('[role="status"]')).toBe(status);
  expect(status?.textContent).toContain('thermals or showers');
});

describe('the gust-to-σ chip', () => {
  it('S3c-10 still offers Estimate when measured sigma happens to equal the forecast estimate', () => {
    render({ ...FIVE, windStdDev: 1 }, { meanMs: 5, gustMs: 8 });
    expect(button()).not.toBeNull();
    expect(text()).not.toContain('Wind gusts σ is an estimate');
  });

  it('N005 quotes four-decimal wind and sigma fields in the gust arithmetic without changing them', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
      fieldPrecision: 4, units: { windspeed: 'm/s' },
    }));
    const value = { ...FIVE, windAverage: 1.0625, windStdDev: 1.0625 };
    act(() => root.render(<PrefsProvider>
      <LaunchField label="Wind avg" field="windAverage" value={value} onChange={v => changes.push(v)} stepStored={1} />
      <LaunchField label="Wind gusts σ" field="windStdDev" value={value} onChange={v => changes.push(v)} stepStored={1} />
      <GustEstimate value={value} onChange={v => changes.push(v)} forecastWind={{ meanMs: 1.0625, gustMs: 8.25 }}
        estimatedSigmaMs={1.0625} />
    </PrefsProvider>));
    expect([...host.querySelectorAll('input')].map(x => x.value)).toEqual(['1.0625', '1.0625']);
    expect(text()).toContain('(8.25 m/s [27.067 ft/s] − 1.0625 m/s [3.486 ft/s])');
    expect(text()).toContain('= 2.3958 m/s (7.86 ft/s), capped at 1.0625 m/s (3.486 ft/s)');
    expect(changes).toEqual([]);
  });
  it('writes nothing by rendering', () => {
    render(FIVE);
    expect(chip()).toBeTruthy();
    expect(changes).toHaveLength(0);
  });

  it('is absent with no forecast, and with a gust that is not above the mean', () => {
    render(FIVE, null);
    expect(chip()).toBeNull();
    render(FIVE, { meanMs: 5, gustMs: 5 });
    expect(chip()).toBeNull();
    render(FIVE, { meanMs: 5, gustMs: 5.1 });
    expect(chip()).toBeNull();
  });

  it('offers σ, and one click writes it — and nothing else', () => {
    render({ ...FIVE, windStdDev: 0.7 });
    expect(text()).toMatch(/^Estimate from forecast gustσ ≈ 2 m\/s \(6\.562 ft\/s\) from an 11 m\/s \(36\.089 ft\/s\) gust\./);
    expect(button()!.title).toBe('Works out σ from the forecast’s gust and average wind. Nothing changes until you click.');
    const description = document.getElementById(button()!.getAttribute('aria-describedby')!)!;
    expect(description.textContent).toContain('σ ≈ 2 m/s');
    expect(description.contains(button())).toBe(false);
    act(() => button()!.click());
    expect(changes).toHaveLength(1);
    expect(changes[0]!.windStdDev).toBe(2);
    const { windStdDev: _a, ...rest } = changes[0]!;
    const { windStdDev: _b, ...before } = { ...FIVE, windStdDev: 0.7 };
    expect(rest).toEqual(before);
  });

  it('once applied, says it is an estimate, how it was worked out, and warns on a convective gust', () => {
    render({ ...FIVE, windStdDev: 2 }, undefined, 2);
    expect(button()).toBeNull();
    expect(text()).toMatch(/^Wind gusts σ is an estimate from the forecast: \(11 m\/s \[36\.089 ft\/s\] − 5 m\/s \[16\.404 ft\/s\]\)\s+÷ 3 = 2 m\/s \(6\.562 ft\/s\), taking 11 m\/s \(36\.089 ft\/s\) as the hour’s strongest 3-second gust\./);
    expect(text()).toContain('Good to about ±25 %.');
    expect(text()).toContain('(σ is 40 % of it)');
    expect(chip()!.classList.contains('gust-estimate-warn')).toBe(true);
    expect(chip()!.getAttribute('data-caution')).toBe('gust-convective');
    expect(chip()!.classList.contains('field-caution')).toBe(false);
  });

  it('offers again once σ is edited away from the estimate', () => {
    render({ ...FIVE, windStdDev: 1.7 }, undefined, 2);
    expect(button()).toBeTruthy();
    expect(text()).not.toMatch(/estimate from the forecast/);
  });

  it('says so when Wind avg moves after applying — and never rescales σ', () => {
    render({ ...FIVE, windAverage: 3, windStdDev: 2 }, undefined, 2);
    expect(button()).toBeNull();
    expect(text()).toBe('⚠ Caution: Wind gusts σ, 2 m/s (6.562 ft/s), was estimated against the forecast’s 5 m/s (16.404 ft/s) average; Wind avg now reads 3 m/s (9.843 ft/s).');
    expect(chip()!.classList.contains('message-caution')).toBe(true);
    expect(chip()!.classList.contains('gust-estimate-muted')).toBe(true);
    expect(changes).toHaveLength(0);
    // Edited away from BOTH: nothing to say.
    render({ ...FIVE, windAverage: 3, windStdDev: 1 }, undefined, 2);
    expect(chip()).toBeNull();
  });

  it('reads in mph, and still stores σ in m/s exactly', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { windspeed: 'mph' } }));
    render(FIVE);
    // The digits the mph boxes show (NumField: three decimals), not 0.1 mph.
    expect(text()).toContain('σ ≈ 4.474 mph (2 m/s) from a 24.606 mph (11 m/s) gust.');
    act(() => button()!.click());
    expect(changes[0]!.windStdDev).toBe(2);
    render({ ...FIVE, windStdDev: 2 }, undefined, changes[0]!.windStdDev);
    expect(text()).toMatch(/\(24\.606 mph \[11 m\/s\] − 11\.185 mph \[5 m\/s\]\)\s+÷ 3 = 4\.474 mph \(2 m\/s\)/);
  });

  // Review of 2026-09-23: the chip printed σ and the average to 0.1 m/s while
  // the boxes above it read the 0.01 m/s values — "0.9" over a σ box reading
  // 0.95, the number the chip had just written. Every speed now prints with
  // the boxes' own digits.
  it('prints σ and the average with the digits their boxes show', () => {
    const GERLACH = { meanMs: 1.75, gustMs: 4.6 };
    render({ ...FIVE, windAverage: 1.75 }, GERLACH);
    expect(text()).toContain('σ ≈ 0.95 m/s (3.117 ft/s) from a 4.6 m/s (15.092 ft/s) gust.');
    act(() => button()!.click());
    const written = changes[0]!.windStdDev;
    expect(written).toBe(0.95);
    render({ ...FIVE, windAverage: 1.75, windStdDev: written }, GERLACH, written);
    expect(text()).toMatch(/\(4\.6 m\/s \[15\.092 ft\/s\] − 1\.75 m\/s \[5\.741 ft\/s\]\)\s+÷ 3 = 0\.95 m\/s \(3\.117 ft\/s\), taking 4\.6 m\/s \(15\.092 ft\/s\)/);
    expect(text()).not.toMatch(/\b0\.9 m\/s|\b1\.8 m\/s/);
  });

  it('says when σ was capped at the average, and gives no convective warning at exactly 30 %', () => {
    render({ ...FIVE, windAverage: 1 }, { meanMs: 1, gustMs: 6 });
    expect(text(), 'Dec21:S3c-b10').toContain('the uncapped estimate is 167 % of it');
    expect(text()).toContain('Capped at the average wind, the most desktop OpenRocket’s panel allows.');
    // Applied and capped: the arithmetic still adds up — the quotient, THEN the cap.
    render({ ...FIVE, windAverage: 1, windStdDev: 1 }, { meanMs: 1, gustMs: 6 }, 1);
    expect(text()).toContain('the uncapped estimate is 167 % of it');
    expect(text()).toMatch(/\(6 m\/s \[19\.685 ft\/s\] − 1 m\/s \[3\.281 ft\/s\]\)\s+÷ 3 = 1\.667 m\/s \(5\.468 ft\/s\), capped at 1 m\/s \(3\.281 ft\/s\), taking 6 m\/s \(19\.685 ft\/s\) as the hour’s strongest 3-second gust\./);
    expect(text()).toContain('Capped at the average wind, the most desktop OpenRocket’s panel allows.');
    // Not capped (raw exactly the mean): the plain equation.
    render({ ...FIVE, windAverage: 1, windStdDev: 1 }, { meanMs: 1, gustMs: 4 }, 1);
    expect(text()).toMatch(/\(4 m\/s \[13\.123 ft\/s\] − 1 m\/s \[3\.281 ft\/s\]\)\s+÷ 3 = 1 m\/s \(3\.281 ft\/s\), taking/);
    expect(text()).not.toMatch(/capped/i);
    render(FIVE, { meanMs: 5, gustMs: 9.5 });
    expect(text()).toContain('σ ≈ 1.5 m/s');
    expect(text()).not.toMatch(/far above the average/);
    expect(chip()!.classList.contains('gust-estimate-warn')).toBe(false);
  });

  // The warning is for σ strictly ABOVE 30 % of the average; 30.2 % rounds to
  // 30, and "σ is 30 % of it" under a rule that says "above 30 %" reads as a
  // contradiction (review of 2026-09-23).
  it('never words a warned share as the 30 % it is above', () => {
    render(FIVE, { meanMs: 5, gustMs: 9.53 });
    expect(chip()!.classList.contains('gust-estimate-warn')).toBe(true);
    expect(text()).toContain('(σ is just over 30 % of it)');
    render(FIVE, { meanMs: 5, gustMs: 9.6 });
    expect(text()).toContain('(σ is 31 % of it)');
  });
});
