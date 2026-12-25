import { expect, it, vi } from 'vitest';
import { INITIAL_UNITS } from '../prefs/units.js';
import { scanWindAngleReserve, scanWindAngleReserveAsync, validWindAngleReserve, windReserveHelp, windReserveLimits, windReserveText, type WindReserveRocket } from './windAngleReserve.js';

const DEG = Math.PI / 180;
const calmSample = { angleRad: 0, speedMs: 20, mach: 0.12, cgM: 0.2, diameterM: 0.05 };

function diagnostic(margin: (degrees: number) => number | null) {
  const aeroDiagnostics = vi.fn<WindReserveRocket['aeroDiagnostics']>((_mach, angle = 0) => {
    const cal = margin(angle / DEG);
    return { cp: [1, 0, 0, 1], cpByTheta: [], stallMargin: 0,
      worstCP: cal === null ? [null, 0, 0, null] : [0.2 + 0.05 * cal, 0, 0, 1] };
  });
  return { aeroDiagnostics };
}

it('brackets the first crossing using the forward roll plane, at the same Mach even in calm air', () => {
  const rocket = diagnostic(a => 1 - a / 9.4);
  const reserve = scanWindAngleReserve(rocket, calmSample);
  expect(reserve.exitAngleRad).toBe(0);
  expect(reserve.marginCal).toBeCloseTo(1, 8);
  expect(reserve.zeroStatus).toBe('crossing');
  expect(Math.abs(reserve.zeroAngleRad! / DEG - 9.4)).toBeLessThanOrEqual(0.05);
  expect(rocket.aeroDiagnostics.mock.calls.slice(0, 5).map(([, angle]) => angle)).toEqual([0, 2.5, 5, 7.5, 10].map(d => d * DEG));
  expect(reserve.zeroCrosswindMs).toBeCloseTo(20 * Math.tan(9.4 * DEG), 1);
  expect(rocket.aeroDiagnostics.mock.calls.every(([mach]) => mach === calmSample.mach)).toBe(true);
});

it('caps the diagnostics at 28° and qualifies both the flown margin and missing crossing', () => {
  const rocket = diagnostic(() => 1);
  const reserve = scanWindAngleReserve(rocket, { ...calmSample, angleRad: 34 * DEG });
  expect(rocket.aeroDiagnostics.mock.calls.every(([, a]) => a! <= 28 * DEG)).toBe(true);
  expect(reserve).toMatchObject({ marginCal: null, zeroAngleRad: null, zeroCrosswindMs: null, zeroStatus: 'beyond' });
  expect(windReserveText(reserve, INITIAL_UNITS)).toMatch(/34.0°.*margin beyond the model’s range.*no zero margin found through 28.0°/);
  expect(windReserveLimits({ ...INITIAL_UNITS, angle: 'rad' })).toContain('Trusted to 0.349 rad, indicative to about 0.489 rad');
  expect(windReserveHelp(false)).toMatch(/Trusted to 20°.*indicative to about 28°.*Dahlquist.*±0.15 caliber/);
});

it('includes the allowance only for Rogers Kbf', () => {
  expect(windReserveHelp(true)).toMatch(/Allow 0.3 caliber under Rogers Kbf.*0.14 caliber/);
  expect(windReserveHelp(false)).not.toMatch(/Rogers Kbf|0.3 caliber/);
});

it('Dec21:S7a-g4 uses radians for all three references to the trusted limit in the help', () => {
  const help = windReserveHelp(false, undefined, { ...INITIAL_UNITS, angle: 'rad' });
  expect(help.match(/0\.349 rad/g)).toHaveLength(3);
  expect(help).toContain('0.489 rad');
  expect(help).not.toContain('°');
});

it('keeps the report available if the diagnostics query fails', () => {
  const rocket = diagnostic(() => 1);
  rocket.aeroDiagnostics.mockImplementationOnce(() => { throw new Error('Unavailable'); });
  expect(scanWindAngleReserve(rocket, calmSample).zeroStatus).toBe('unavailable');
});

it('keeps the exact negative exit sample between positive whole-degree samples', () => {
  const rocket = diagnostic(a => Math.abs(a - 12.4) - 0.05);
  const reserve = scanWindAngleReserve(rocket, { ...calmSample, angleRad: 12.4 * DEG });
  expect(reserve.marginCal).toBeCloseTo(-0.05);
  expect(reserve.zeroStatus).toBe('crossing');
  expect(Math.abs(reserve.zeroAngleRad! / DEG - 12.35)).toBeLessThanOrEqual(0.05);
  expect(rocket.aeroDiagnostics.mock.calls.filter(([, a]) => a === 12.4 * DEG)).toHaveLength(1);
});

it('checks the ordered grid and exact exit once when all sampled margins stay positive', () => {
  const rocket = diagnostic(() => 1);
  const exit = 6.2 * DEG;
  const reserve = scanWindAngleReserve(rocket, { ...calmSample, angleRad: exit });
  expect(reserve.zeroStatus).toBe('beyond');
  expect(rocket.aeroDiagnostics.mock.calls.map(([, aoa]) => aoa)).toEqual(
    [0, 2.5, 5, 6.2, 7.5, 10, 12.5, 15, 17.5, 20, 22.5, 25, 26.5, 28].map(d => d * DEG),
  );
});

it('finds the first crossing near 11° in a dip that recovers before 15°', () => {
  const rocket = diagnostic(a => a >= 11 && a <= 14 ? -1 : 1);
  const reserve = scanWindAngleReserve(rocket, { ...calmSample, angleRad: 28 * DEG });
  expect(reserve.marginCal).toBeCloseTo(1);
  expect(reserve.zeroStatus).toBe('crossing');
  expect(Math.abs(reserve.zeroAngleRad! / DEG - 11)).toBeLessThanOrEqual(0.05);
});

it('finds the 12° crossing with no CP above 20°', () => {
  const rocket = diagnostic(a => a > 20 ? null : 12 - a);
  const reserve = scanWindAngleReserve(rocket, { ...calmSample, angleRad: 28 * DEG });
  expect(reserve.marginCal).toBeNull();
  expect(reserve.zeroStatus).toBe('crossing');
  expect(Math.abs(reserve.zeroAngleRad! / DEG - 12)).toBeLessThanOrEqual(0.05);
});

it('keeps the bracket at a null bisection midpoint, without reporting the pole near 23.74° as a zero', () => {
  const rocket = diagnostic(a => Math.abs(a - 23.75) < 1e-8 ? null : (a - 23.75) * (a - 26.25));
  const reserve = scanWindAngleReserve(rocket, { ...calmSample, angleRad: 18 * DEG });
  expect(reserve).toMatchObject({ zeroStatus: 'bracketed', zeroBracketRad: [22.5 * DEG, 25 * DEG],
    zeroAngleRad: null, zeroCrosswindMs: null });
  expect(windReserveText(reserve, INITIAL_UNITS)).toContain('zero between 22.5° and 25.0°');
  expect(rocket.aeroDiagnostics.mock.lastCall?.[1]).toBeCloseTo(23.75 * DEG, 12);
  expect(validWindAngleReserve(reserve)).toBe(true);
  expect(validWindAngleReserve({ ...reserve, zeroBracketRad: [25 * DEG, 22.5 * DEG] })).toBe(false);
});

it('reports the last usable angle when the upper limit has no CP', () => {
  const missing = scanWindAngleReserve(diagnostic(a => a > 20 ? null : 1), { ...calmSample, angleRad: 19 * DEG });
  expect(missing.zeroStatus).toBe('beyond');
  expect(windReserveText(missing, INITIAL_UNITS)).toContain('no zero margin found through 20.0° (some angles had no value)');
  const noValue = scanWindAngleReserve(diagnostic(() => null), calmSample);
  expect(noValue.zeroStatus).toBe('unavailable');
  expect(noValue.lastSampleAngleRad).toBeUndefined();
});

it('does not bracket across a gap in the ordered samples', () => {
  const rocket = diagnostic(a => Math.abs(a - 23) < 1e-8 ? null : 24.4 - a);
  const reserve = scanWindAngleReserve(rocket, { ...calmSample, angleRad: 23 * DEG });
  expect(reserve).toMatchObject({ marginCal: null, zeroStatus: 'cp-gap', zeroBracketRad: [22.5 * DEG, 25 * DEG],
    zeroAngleRad: null, zeroCrosswindMs: null });
  expect(windReserveText(reserve, { ...INITIAL_UNITS, angle: 'rad' })).toContain(
    'zero margin not determined between 0.393 rad and 0.436 rad (no centre of pressure there)',
  );
  expect(rocket.aeroDiagnostics.mock.lastCall?.[1]).toBe(25 * DEG);
  expect(validWindAngleReserve(reserve)).toBe(true);
});

it.each([-0.5, 0])('reports the first finite non-positive sample (%s cal), even with a later positive margin', margin => {
  const rocket = diagnostic(a => a === 0 ? null : a < 5 ? margin : 0.3);
  const reserve = scanWindAngleReserve(rocket, { ...calmSample, angleRad: 10 * DEG });
  expect(reserve).toMatchObject({ zeroStatus: 'already-nonpositive', zeroAngleRad: null, zeroCrosswindMs: null });
  expect(reserve.marginCal).toBeCloseTo(0.3);
  expect(windReserveText(reserve, INITIAL_UNITS)).toContain('margin already non-positive at 2.5°');
  expect(rocket.aeroDiagnostics.mock.calls.map(([, angle]) => angle)).toEqual([0, 2.5 * DEG, 10 * DEG]);
});

it('uses a sampled exact zero after a positive margin without bisecting', () => {
  const rocket = diagnostic(a => a === 2.5 ? null : a === 5 ? 0 : 1);
  const reserve = scanWindAngleReserve(rocket, calmSample);
  expect(reserve).toMatchObject({ zeroStatus: 'crossing', zeroAngleRad: 5 * DEG });
  expect(reserve.zeroCrosswindMs).toBeCloseTo(20 * Math.tan(5 * DEG), 12);
  expect(rocket.aeroDiagnostics.mock.calls.map(([, angle]) => angle)).toEqual([0, 2.5 * DEG, 5 * DEG]);
  expect(scanWindAngleReserve(diagnostic(() => 0), calmSample).zeroStatus).toBe('already-nonpositive');
});

it('skips non-finite margins and names an entirely unavailable scan', () => {
  const reserve = scanWindAngleReserve(diagnostic(a => a === 0 ? Infinity : NaN), calmSample);
  expect(reserve).toMatchObject({ zeroStatus: 'unavailable', marginCal: null, zeroAngleRad: null });
  expect(windReserveText(reserve, INITIAL_UNITS)).toContain('zero-margin angle unavailable');
});

it('yields once between each pair of diagnostics calls, with the same result as the sync scan', async () => {
  const rocket = diagnostic(a => 1 - a / 9.4);
  const counts: number[] = [];
  const reserve = await scanWindAngleReserveAsync(rocket, calmSample, {
    signal: new AbortController().signal, isCurrent: () => true,
    yieldToUi: async () => { counts.push(rocket.aeroDiagnostics.mock.calls.length); },
  });
  expect(counts).toEqual(rocket.aeroDiagnostics.mock.calls.slice(1).map((_, i) => i + 1));
  expect(reserve).toEqual(scanWindAngleReserve(diagnostic(a => 1 - a / 9.4), calmSample));
});

it.each(['abort', 'stale'] as const)('stops an in-progress scan before the next call when %s', async how => {
  const rocket = diagnostic(() => 1);
  const controller = new AbortController();
  let current = true;
  const reserve = await scanWindAngleReserveAsync(rocket, calmSample, {
    signal: controller.signal, isCurrent: () => current,
    yieldToUi: async () => {
      if (how === 'abort') controller.abort();
      else current = false;
    },
  });
  expect(reserve).toBeUndefined();
  expect(rocket.aeroDiagnostics).toHaveBeenCalledTimes(1);
});
it('Dec21:S7a-10 rejects a stored finite margin beyond the model range', () => {
  const reserve = scanWindAngleReserve(diagnostic(() => 1), { ...calmSample, angleRad: 30 * DEG });
  expect(validWindAngleReserve(reserve)).toBe(true);
  expect(validWindAngleReserve({ ...reserve, marginCal: 1 })).toBe(false);
  expect(validWindAngleReserve({ ...reserve, exitAngleRad: 28 * DEG, marginCal: 1 })).toBe(true);
});

it.each(['supersonic', 'auto-supersonic'] as const)('Dec21:BX-5 gives %s its own tunnel comparison', aeroModel => {
  const help = windReserveHelp(false, { aeroModel });
  expect(help).toMatch(/Supersonic.*0\.10 to 0\.18 caliber.*more margin.*Alpha II.*Mach 0\.05/);
  expect(help).not.toMatch(/Allow 0\.3 caliber|±0\.15 caliber/);
});
