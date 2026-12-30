import { describe, expect, it } from 'vitest';
import type { FlightResult } from '@online-openrocket/engine';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { railNeeded, railNeededCell, railNeededHeader, railNeededLine, railProfileFromFlight, type RailProfile } from './railNeeded.js';

const launch = { ...DEFAULT_CONDITIONS, launchRodLengthM: 1 };
const flight = (): FlightResult => ({
  effectiveLaunchRodLength: 0.8,
  launchGuideReason: 'buttons',
  events: [{ type: 'LAUNCHROD', time: 0.03 }],
  series: {
    time: [0, 0.01, 0.02, 0.03, 0.04], altitude: [0, 0.1, 0.3, 0.8, 1.5],
    velocity: [0, 10, 20, 25, 40], thrust: [0, 20, 20, 20, 20],
  },
} as FlightResult);
const extract = (f = flight()) => railProfileFromFlight(f, launch);

describe('rail travel from the existing flight', () => {
  it('Dec21:S7b-4 preserves observed crossings when the run stops on the guide', () => {
    const f = flight();
    f.events = [{ type: 'SIMULATION_END', time: 0.04 }];
    f.effectiveLaunchRodLength = 2;
    const profile = railProfileFromFlight(f, { ...launch, launchRodLengthM: 2 });
    expect(railNeeded(profile, 15)?.status).toBe('reached');
    expect(railNeeded(profile, 45)?.status).toBe('undetermined');
    expect(railNeededLine(profile, 45, 'm', 'm/s')).toContain('run stopped early');
    expect(railNeededCell(profile, 45, 'm')).toBe('Cannot be determined: run stopped early on the guide');
  });
  it('Dec21:S7b-4 reports observed burnout even when the run stops on the guide', () => {
    const f = flight();
    f.events = [{ type: 'BURNOUT', time: 0.03 }, { type: 'SIMULATION_END', time: 0.04 }];
    f.series.thrust[4] = 0;
    f.effectiveLaunchRodLength = 2;
    const profile = railProfileFromFlight(f, { ...launch, launchRodLengthM: 2 });
    expect(profile).toMatchObject({ stoppedEarly: true, thrustEnded: true });
    expect(railNeeded(profile, 15)?.status).toBe('reached');
    expect(railNeededLine(profile, 45, 'm', 'm/s')).toContain('thrust ended');
    expect(railNeededCell(profile, 45, 'm')).toBe('Cannot reach: thrust ended');
    expect(railNeededCell(profile, 45, 'm', 'travel')).toBe('Cannot reach: thrust ended');
  });
  it('S7b-2 waits for evidence from every possibly firing mount after a cap on the guide', () => {
    const f = flight();
    f.events = [{ type: 'BURNOUT', time: 0.03, motorMountId: 'first' }, { type: 'SIMULATION_END', time: 0.04 }];
    f.series.thrust[4] = 0;
    f.effectiveLaunchRodLength = 2;
    const guided = { ...launch, launchRodLengthM: 2 };
    for (const expectedMounts of [['first', 'later'], null]) {
      const profile = railProfileFromFlight(f, guided, expectedMounts);
      expect(railNeeded(profile, 15)?.status).toBe('reached');
      expect(railNeeded(profile, 45)?.status).toBe('undetermined');
    }
    expect(railNeeded(railProfileFromFlight(f, guided, ['first']), 45)?.status).toBe('thrust-ended');
    f.events.unshift({ type: 'BURNOUT', time: 0.02, motorMountId: 'later' });
    expect(railNeeded(railProfileFromFlight(f, guided, ['first', 'later']), 45)?.status).toBe('thrust-ended');
  });
  it('inverts the first upward crossing exactly, including an endpoint', () => {
    const crossing = railNeeded(extract(), 15);
    expect(crossing?.status).toBe('reached');
    if (crossing?.status === 'reached') {
      expect(crossing.travelM).toBeCloseTo(0.2, 12);
      expect(crossing.railM).toBeCloseTo(0.4, 12);
    }
    expect(railNeeded(extract(), 20)?.status).toBe('reached');
    const f = flight();
    f.series.velocity = [0, 20, 10, 20, 40];
    const first = railNeeded(extract(f), 15);
    if (first?.status !== 'reached') throw new Error('No crossing');
    expect(first.travelM).toBeCloseTo(0.075, 12);
  });

  it('W2-t keeps the first crossing through a 5 mm guide-travel dip', () => {
    const f = flight();
    f.series.altitude = [0, 0.6, 0.595, 0.8, 1.5];
    f.series.velocity = [0, 15, 14.9, 25, 40];
    const crossing = railNeeded(extract(f), 15);
    if (crossing?.status !== 'reached') throw new Error('No crossing');
    expect(crossing.travelM).toBeCloseTo(0.6, 12);
    expect(crossing.railM).toBeCloseTo(0.8, 12);
  });

  it.each([0.005, 0.05, 0.2])('W2-t keeps required travel and rail monotonic across a %s m dip', (dip) => {
    const f = flight();
    f.series.altitude = [0, 0.6, 0.6 - dip, 0.8, 1.5];
    f.series.velocity = [0, 10, 10, 20, 40];
    const profile = JSON.parse(JSON.stringify(extract(f))) as RailProfile;
    let previousTravelM = 0;
    let previousRailM = 0;
    for (let threshold = 0; threshold <= 20; threshold += 0.125) {
      const crossing = railNeeded(profile, threshold);
      if (crossing?.status !== 'reached') throw new Error(`No crossing at ${threshold} m/s`);
      expect(crossing.travelM, `${threshold} m/s`).toBeGreaterThanOrEqual(previousTravelM);
      expect(crossing.railM, `${threshold} m/s`).toBeGreaterThanOrEqual(previousRailM);
      previousTravelM = crossing.travelM;
      previousRailM = crossing.railM;
    }
    expect(railNeeded(profile, 25)?.status).toBe('not-reached');
  });

  it('W2-t clips the rebound at the previous travel peak and interpolates its start speed', () => {
    const f = flight();
    f.series.altitude = [0, 0.6, 0.4, 0.8, 1.5];
    f.series.velocity = [0, 10, 10, 20, 40];
    const profile = extract(f);
    for (const threshold of [10, 11, 12.5, 15]) {
      const crossing = railNeeded(profile, threshold);
      if (crossing?.status !== 'reached') throw new Error(`No crossing at ${threshold} m/s`);
      expect(crossing.travelM).toBeCloseTo(0.6, 12);
      expect(crossing.railM).toBeCloseTo(0.8, 12);
    }
    const crossing = railNeeded(profile, 17.5);
    if (crossing?.status !== 'reached') throw new Error('No crossing at 17.5 m/s');
    expect(crossing.travelM).toBeCloseTo(0.7, 12);
  });

  it('W2-t reaches a threshold crossed during a dip upon reaching new travel', () => {
    const f = flight();
    f.series.altitude = [0, 0.6, 0.595, 0.8, 1.5];
    f.series.velocity = [0, 10, 16, 25, 40];
    const crossing = railNeeded(extract(f), 15);
    if (crossing?.status !== 'reached') throw new Error('No crossing');
    expect(crossing.travelM).toBeCloseTo(0.6, 12);
    expect(crossing.railM).toBeCloseTo(0.8, 12);
  });

  it.each([[0.595, 16], [0.595, 20], [0.6, 16]])(
    'W2-t preserves first passage from %s m when a guide step ends at %s m/s', (startM, endSpeed) => {
    const f = flight();
    f.series.altitude = [0, 0.6, startM, 0.8, 1.5];
    f.series.velocity = [0, 10, 20, endSpeed, 40];
    const profile = JSON.parse(JSON.stringify(extract(f))) as RailProfile;
    for (const threshold of [15, 18]) {
      const crossing = railNeeded(profile, threshold);
      if (crossing?.status !== 'reached') throw new Error(`No crossing at ${threshold} m/s`);
      expect(crossing.travelM).toBeCloseTo(0.6, 12);
      expect(crossing.railM).toBeCloseTo(0.8, 12);
    }
    let previousTravelM = 0;
    let previousRailM = 0;
    for (let threshold = 0; threshold < 20; threshold += 0.125) {
      const crossing = railNeeded(profile, threshold);
      if (crossing?.status !== 'reached') throw new Error(`No crossing at ${threshold} m/s`);
      expect(crossing.travelM, `${threshold} m/s`).toBeGreaterThanOrEqual(previousTravelM);
      expect(crossing.railM, `${threshold} m/s`).toBeGreaterThanOrEqual(previousRailM);
      previousTravelM = crossing.travelM;
      previousRailM = crossing.railM;
    }
    expect(railNeeded(profile, 20.125)).toEqual({ status: 'not-reached', railM: 1 });
    expect(profile.firstPassage).toBe(true);
    const invalidEndSpeed: RailProfile = { ...profile, segments: [[0, 20, 0, 0.6], [20, -1, 0.6, 0.8]] };
    expect(railNeeded(invalidEndSpeed, 15)).toBeUndefined();
    const invalidStartSpeed: RailProfile = { ...profile, segments: [[-1, 20, 0, 0.8]] };
    expect(railNeeded(invalidStartSpeed, 15)).toBeUndefined();
  });

  it('W2-t says "on a first pass" when the target speed comes only on travel already covered', () => {
    const f = flight();
    f.events = [{ type: 'LAUNCHROD', time: 0.05 }];
    f.series = { ...f.series, time: [0, 0.01, 0.02, 0.03, 0.04, 0.05], altitude: [0, 0.6, 0.55, 0.575, 0.6, 0.8],
      velocity: [0, 10, 10, 20, 10, 12], thrust: [0, 20, 20, 20, 20, 20] };
    const profile = extract(f);
    expect(railNeeded(profile, 15)?.status).toBe('not-reached');
    expect(railNeededLine(profile, 15, 'm', 'm/s')).toContain('Did not reach 15 m/s (49 ft/s) on a first pass within');
  });

  it('W2-t trusts a first-passage rebound start after a skipped interval', () => {
    const f = flight();
    f.events = [{ type: 'LAUNCHROD', time: 0.04 }];
    f.series.altitude = [0, 0.5, 0.6, 0.55, 0.8];
    f.series.velocity = [0, 10, 8, 16, 25];
    const profile = extract(f);
    const crossing = railNeeded(profile, 15);
    if (crossing?.status !== 'reached') throw new Error('No crossing');
    expect(crossing.travelM).toBeCloseTo(0.6, 12);
    expect(crossing.railM).toBeCloseTo(0.8, 12);
    expect(profile?.segments.map(([, , startM, endM]) => [startM, endM])).toEqual([[0, 0.5], [0.6, 0.8]]);
    expect(profile?.firstPassage).toBe(true);
  });

  it('W2-t clips both rebounds to new travel, skipping steps entirely below the earlier peak', () => {
    const f = flight();
    f.events = [{ type: 'LAUNCHROD', time: 0.06 }];
    f.series.time = [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07];
    f.series.altitude = [0, 0.4, 0.3, 0.35, 0.55, 0.5, 0.8, 1.5];
    f.series.velocity = [0, 8, 8, 9, 14, 14, 26, 40];
    f.series.thrust = [0, 20, 20, 20, 20, 20, 20, 20];
    const profile = extract(f);
    expect(profile?.segments.map(([, , startM, endM]) => [startM, endM])).toEqual([
      [0, 0.4], [0.4, 0.55], [0.55, 0.8],
    ]);
    const crossing = railNeeded(profile, 15);
    if (crossing?.status !== 'reached') throw new Error('No crossing');
    expect(crossing.travelM).toBeCloseTo(0.55, 12);
  });

  it('W2-t counts a travel peak on a step skipped for falling speed', () => {
    const f = flight();
    f.events = [{ type: 'LAUNCHROD', time: 0.04 }];
    f.series.altitude = [0, 0.5, 0.6, 0.55, 0.8];
    f.series.velocity = [0, 10, 8, 7, 20];
    const profile = extract(f);
    const crossing = railNeeded(profile, 11);
    if (crossing?.status !== 'reached') throw new Error('No crossing');
    expect(crossing.travelM).toBeCloseTo(0.55 + (4 / 13) * 0.25, 12);
    expect(profile?.segments[1]?.[2]).toBeCloseTo(0.6, 12);
  });

  it('W2-t also finds a crossing after a speed dip on steadily increasing travel', () => {
    const f = flight();
    f.series.velocity = [0, 12, 8, 20, 40];
    const profile = extract(f);
    const crossing = railNeeded(profile, 15);
    if (crossing?.status !== 'reached') throw new Error('No crossing');
    expect(crossing.travelM).toBeCloseTo(0.3 + (7 / 12) * 0.5, 12);
  });

  it('uses pad-relative lateral distance for a tilted guide', () => {
    const f = flight();
    f.series['Pl'] = [0, 0.1, 0.3, 0.8, 1.5];
    const r = railNeeded(extract(f), 15);
    expect(r?.status).toBe('reached');
    if (r?.status === 'reached') expect(r.travelM).toBeCloseTo(Math.SQRT2 * 0.2, 12);
  });

  it('never uses the speed after guide clearance', () => {
    const f = flight();
    f.events = [{ type: 'LAUNCHROD', time: 0.01 }];
    expect(railNeeded(extract(f), 15)).toEqual({ status: 'not-reached', railM: 1 });
    expect(railNeeded(extract(), 30)).toEqual({ status: 'not-reached', railM: 1 });
  });

  it('clips the clearance step to the actual effective guide length', () => {
    const f = flight();
    f.effectiveLaunchRodLength = 0.2;
    f.events = [{ type: 'LAUNCHROD', time: 0.02 }];
    expect(railNeeded(extract(f), 18)).toEqual({ status: 'not-reached', railM: 1 });
  });

  it('S7b-12 r3 keeps a clipped step after a sample just short of the guide end', () => {
    const f = flight();
    f.series.altitude = [0, 0.4, 0.8 - 5e-13, 0.85, 1.5];
    const profile = extract(f);
    expect(profile?.segments).toHaveLength(3);
    const crossing = railNeeded(profile, 15);
    if (crossing?.status !== 'reached') throw new Error('No crossing');
    expect(crossing.travelM).toBeCloseTo(0.6, 12);
    expect(crossing.railM).toBeCloseTo(0.8, 12);
  });

  it('S7b-12 r3 uses the flown end when subtracting the offset would round it down', () => {
    const f = flight();
    f.effectiveLaunchRodLength = 0.2;
    f.series.altitude = [0, 0.1, 1 - (1 - 0.2), 0.25, 1.5];
    const profile = extract(f);
    expect(profile?.segments).toHaveLength(3);
    const crossing = railNeeded(profile, 15);
    if (crossing?.status !== 'reached') throw new Error('No crossing');
    expect(crossing.travelM).toBeCloseTo(0.15, 12);
    expect(crossing.railM).toBeCloseTo(0.95, 12);
  });

  it('excludes downward and post-apogee crossings', () => {
    const f = flight();
    f.series.altitude = [0, -0.1, -0.3, -0.8, -1.5];
    expect(railNeeded(extract(f), 15)?.status).toBe('not-reached');
    f.series.altitude = flight().series.altitude;
    f.events.unshift({ type: 'APOGEE', time: 0.01 });
    expect(railNeeded(extract(f), 15)?.status).toBe('not-reached');
  });

  it('distinguishes final thrust ending while guided from a short rail or first cluster burnout', () => {
    const f = flight();
    f.events = [{ type: 'BURNOUT', time: 0.02 }];
    f.series.thrust = [0, 20, 0, 0, 0];
    f.series.velocity = [0, 10, 12, 11, 10];
    expect(railNeeded(extract(f), 15)?.status).toBe('thrust-ended');
    f.series.thrust[3] = 20;
    expect(railNeeded(extract(f), 15)?.status).toBe('not-reached');
    f.series.thrust[3] = 0;
    f.events.push({ type: 'BURNOUT', time: 0.05 });
    expect(railNeeded(extract(f), 15)?.status).toBe('not-reached');
  });

  it('reports cannot reach when burnout follows apogee while still confined to a 4 m guide', () => {
    const f = flight();
    f.effectiveLaunchRodLength = 4;
    f.events = [{ type: 'APOGEE', time: 1.01 }, { type: 'BURNOUT', time: 1.6 }];
    const time = Array.from({ length: 171 }, (_, i) => i / 100);
    // Synthetic telemetry: a weak motor never clears the guide or reaches
    // 15 m/s, but continues thrusting after the 1.01 s apogee until 1.60 s.
    f.series = { ...f.series, time,
      altitude: time.map((t) => 2 * (1.01 ** 2 - (t - 1.01) ** 2)),
      velocity: time.map((t) => Math.abs(4 * (1.01 - t))),
      thrust: time.map((t) => t < 1.6 ? 0.1 : 0),
    };
    const profile = railProfileFromFlight(f, { ...launch, launchRodLengthM: 4.2 });
    expect(railNeeded(profile, 15)).toEqual({ status: 'thrust-ended', railM: 4.2 });
    expect(railNeededLine(profile, 15, 'm', 'm/s')).toContain(
      'Cannot reach 15 m/s (49 ft/s): thrust ended before reaching that speed on a first pass while still guided.');
    expect(railNeededLine(profile, 15, 'm', 'm/s')).toContain('The simulated limit was 4 m (157.48 in) of travel');
    expect(railNeededLine(profile, 15, 'm', 'm/s')).toContain('(4.2 m [165.354 in] of rail if the tail sits at the bottom of the rail)');
  });

  it('keeps a delayed cluster ignition indeterminate without a later burnout or positive thrust sample', () => {
    const f = flight();
    f.events = [
      { type: 'IGNITION', time: 0 },
      { type: 'BURNOUT', time: 0.02 },
      { type: 'IGNITION', time: 0.03 },
    ];
    f.series.altitude = [0, 0.1, 0.2, 0.3, 0.4];
    f.series.velocity = [0, 10, 12, 11, 10];
    f.series.thrust = [0, 20, 0, 0, 0];
    expect(railNeeded(extract(f), 15)).toEqual({ status: 'not-reached', railM: 1 });
    // The later IGNITION is the only evidence that the first burnout is not final.
    f.events.pop();
    expect(railNeeded(extract(f), 15)).toEqual({ status: 'thrust-ended', railM: 1 });
  });

  it('fails closed for failed flights, missing data, gaps, and unknown offsets', () => {
    const f = flight();
    f.events.push({ type: 'SIM_ABORT', time: 1 });
    expect(extract(f)).toBeUndefined();
    f.events = [];
    f.series.velocity[1] = NaN;
    expect(extract(f)).toBeUndefined();
    const gap = flight(); gap.series.time[1] = 0.1;
    expect(extract(gap)).toBeUndefined();
    const old = flight(); delete old.effectiveLaunchRodLength;
    expect(extract(old)).toBeUndefined();
    expect(railNeeded(undefined, 15)).toBeUndefined();
    const branchFailure = flight();
    branchFailure.branches = [{ events: [{ type: 'SIM_ABORT', time: 1 }] }] as FlightResult['branches'];
    expect(extract(branchFailure)).toBeUndefined();
    const zero = flight(); zero.effectiveLaunchRodLength = 0;
    expect(railNeeded(extract(zero), 15)).toEqual({ status: 'undetermined', railM: 1 });
    expect(extract(zero)?.firstPassage).toBe(true);
  });

  it.each([false, 'true', 1, null, undefined])('W2-t rejects a malformed first-passage marker: %s', (marker) => {
    const firstPassage = marker as RailProfile['firstPassage'];
    const marked = { ...extract()!, firstPassage };
    expect(railNeeded(marked, 15)).toBeUndefined();
    const zero = flight(); zero.effectiveLaunchRodLength = 0;
    expect(railNeeded({ ...extract(zero)!, firstPassage }, 15)).toBeUndefined();
  });

  it.each<[string, Partial<RailProfile>]>([
    ['Dec21:S7b-9 string thrust-ended flag', { thrustEnded: 'false' as never }],
    ['Dec21:S7b-b11 string allowance at zero offset',
      { allowance: 'false' as never, guideKind: 'buttons', offsetM: 0 }],
    ['negative rail length', { railM: -4 }],
    ['negative offset', { offsetM: -0.5 }],
    ['offset beyond the rail', { offsetM: 4.5 }],
    ['r3 nonzero offset with allowance off', { allowance: false }],
    ['r3 flown guide inconsistent with the offset', { guideM: 3 }],
    ['negative travel', { segments: [[0, 20, -1, 2]] }],
    ['reversed travel', { segments: [[0, 20, 2, 1]] }],
    ['reversed negative travel', { segments: [[0, 20, -1, -2]] }],
    ['reversed speeds after the first crossing', { segments: [[0, 20, 0, 2], [30, 10, 2, 3]] }],
    ['travel beyond the rail after accounting for the offset', { segments: [[0, 20, 0, 3.75]] }],
    ['r2 segment after the guide end', { segments: [[10, 20, 2, 3.5], [0, 20, 0, 1]] }],
    ['r2 segment after the guide end within round-off tolerance',
      { segments: [[10, 20, 2, 3.5], [20, 21, 3.5, 3.5 + 5e-13]] }],
    ['r2 segments out of travel order before the guide end', { segments: [[10, 20, 2, 3], [0, 20, 0, 1]] }],
    ['overlapping v0.228 segments', { guideM: 3.5, segments: [[0, 20, 0, 2], [10, 25, 1.9, 3]] }],
    ['retreat after guide clearance', { segments: [[0, 20, 0, 3.5], [10, 25, 3, 3.4]] }],
    ['retreat to negative travel', { segments: [[0, 20, 0, 2], [10, 25, -1, 3]] }],
    ['travel with unknown offset', { offsetM: null }],
  ])('S7b-12 leaves corrupt saved rail data unavailable: %s', (_case, patch) => {
    const profile: RailProfile = {
      segments: [[0, 20, 0, 2]], railM: 4, offsetM: 0.5, allowance: true, thrustEnded: false, ...patch,
    };
    expect(railNeeded(profile, 15)).toBeUndefined();
    expect(railNeeded(profile, 0)).toBeUndefined();
    expect(railNeededLine(profile, 15, 'm', 'm/s')).toBeNull();
    expect(railNeededCell(profile, 15, 'm')).toBe('');
    expect(railNeededCell(profile, 15, 'm', 'travel')).toBe('');
  });

  it.each(['buttons', 'mixed-buttons'] as const)('qualifies the measuring button by rail line for %s', (guideKind) => {
    const profile = { ...extract()!, guideKind };
    for (const candidate of [profile, { ...profile, thrustEnded: true }, { ...profile, segments: [], offsetM: null }]) {
      for (const threshold of [15, 30]) {
        expect(railNeededLine(candidate, threshold, 'm', 'm/s')).toContain(
          'second rail button up from the tail on the line the rail runs through');
      }
    }
  });

  it('adds the design offset only with allowance on and says which in the report', () => {
    const on = extract();
    expect(railNeededLine(on, 15, 'ft', 'm/s')).toBe(
      'Reaches 15 m/s (49 ft/s) after 0.656 ft (200 mm) of travel, measured from the bottom edge of the second rail button up from the tail on the line the rail runs through (the upper button on a two-button rocket) '
      + '(1.312 ft [400 mm] of rail if the tail sits at the bottom of the rail). At the pad, measure the usable rail from that button edge to the end of the rail.');
    const f = flight(); f.effectiveLaunchRodLength = 1;
    const off = railProfileFromFlight(f, { ...launch, launchGuideAllowance: false });
    expect(railNeeded(off, 15)).toEqual({ status: 'reached', travelM: 0.2, railM: 0.2 });
    expect(railNeededLine(off, 15, 'ft', 'm/s')).toContain('Guide-position allowance is off.');
    expect(railNeededLine(on, 30, 'ft', 'm/s')).toContain('within 2.625 ft (800 mm) of travel');
    expect(railNeededLine(on, 30, 'ft', 'm/s')).toContain('3.281 ft [1000 mm] of rail if the tail sits at the bottom of the rail');
  });

  it.each(['buttons', 'lug', 'mixed-buttons', 'mixed-lug', 'none', 'off', 'single-button'] as const)(
    'retains %s and words every outcome by the flown guide kind', (guideKind) => {
      const f = flight(); f.launchGuideReason = guideKind;
      f.effectiveLaunchRodLength = guideKind === 'single-button' ? 0 : guideKind === 'none' || guideKind === 'off' ? 1 : 0.8;
      const profile = extract(f)!;
      expect(profile.guideKind).toBe(guideKind);
      const point = guideKind.includes('buttons') ? 'bottom edge of the second rail button up from the tail on the line the rail runs through (the upper button on a two-button rocket)'
        : guideKind.includes('lug') ? 'bottom of the lowest launch lug' : 'travel of the rocket itself';
      const lines = guideKind === 'single-button' ? [railNeededLine(profile, 15, 'm', 'm/s')!]
        : [railNeededLine(profile, 15, 'm', 'm/s')!, railNeededLine(profile, 30, 'm', 'm/s')!,
          railNeededLine({ ...profile, thrustEnded: true }, 30, 'm', 'm/s')!];
      for (const line of lines) {
        if (guideKind !== 'single-button') expect(line).toContain(point);
        if (guideKind.startsWith('mixed-')) expect(line).toContain(`the app used the shorter travel (${guideKind.slice(6) === 'lug' ? 'lug' : 'buttons'})`);
        if (guideKind === 'single-button') {
          expect(line).not.toContain('The rail figure');
        } else if (guideKind === 'none' || guideKind === 'off') {
          expect(line).toContain('The rail figure equals the travel of the rocket itself.');
        } else {
          expect(line).toContain(guideKind.includes('lug') ? 'from that lug edge to the end of the rod' : 'from that button edge to the end of the rail');
        }
      }
      if (guideKind === 'single-button') {
        expect(lines[0]).toContain('cannot hold the rocket straight');
        expect(lines[0]).toContain('No required travel or rail length can be determined');
      } else {
        const launcher = guideKind.includes('lug') ? 'rod' : 'rail';
        const required = guideKind === 'none' || guideKind === 'off' ? '0.2 m [7.874 in]' : '0.4 m [15.748 in]';
        expect(lines[0]).toMatch(/^Reaches/);
        expect(lines[0]).toContain(`(${required} of ${launcher} if the tail sits at the bottom of the ${launcher})`);
        expect(lines[1]).toMatch(/^Did not reach/);
        expect(lines[1]).toContain(`a longer ${launcher} has not been simulated`);
        expect(lines[2]).toMatch(/^Cannot reach/);
        expect(lines[2]).toContain(`The simulated limit was ${guideKind === 'none' || guideKind === 'off' ? '1 m (39.37 in)' : '0.8 m (31.496 in)'} of travel`);
        expect(lines[2]).toContain(`(1 m [39.37 in] of ${launcher} if the tail sits at the bottom of the ${launcher})`);
      }
    });

  it.each([
    ['buttons', 'the bottom edge of the second rail button up from the tail on the line the rail runs through (the upper button on a two-button rocket)', 'rail', 'button'],
    ['lug', 'the bottom of the lowest launch lug', 'rod', 'lug'],
    ['mixed-buttons', 'the bottom edge of the second rail button up from the tail on the line the rail runs through (the upper button on a two-button rocket)', 'rail', 'button'],
    ['mixed-lug', 'the bottom of the lowest launch lug', 'rod', 'lug'],
  ] as const)('names the guide point when %s travel clamps to zero', (guideKind, point, launcher, edge) => {
    const f = flight();
    f.launchGuideReason = guideKind;
    f.effectiveLaunchRodLength = 0;
    const profile = railProfileFromFlight(f, { ...launch, launchRodLengthM: 0.4 })!;
    expect(profile.offsetM).toBeNull();
    expect(railNeeded(profile, 15)).toEqual({ status: 'undetermined', railM: 0.4 });
    expect(railNeededLine(profile, 15, 'm', 'm/s')).toBe(
      `Did not reach 15 m/s (49 ft/s): the simulation provided no guided travel (measured from ${point}) on the entered 0.4 m (15.748 in) ${launcher}. `
      + `No required travel or ${launcher} length can be determined. `
      + `At the pad, measure the usable ${launcher} from that ${edge} edge to the end of the ${launcher}.`
      + (guideKind.startsWith('mixed-') ? ` With both lugs and buttons fitted, the app used the shorter travel (${guideKind === 'mixed-lug' ? 'lug' : 'buttons'}).` : ''));
  });

  it.each(['off', 'none'] as const)('omits the rail figure for %s with a zero-length rail', (guideKind) => {
    const f = flight();
    f.launchGuideReason = guideKind;
    f.effectiveLaunchRodLength = 0;
    const profile = railProfileFromFlight(f, {
      ...launch, launchRodLengthM: 0, launchGuideAllowance: guideKind !== 'off',
    })!;
    expect(profile.offsetM).toBeNull();
    for (const [threshold, speed] of [[0, '0 m/s (0 ft/s)'], [15, '15 m/s (49 ft/s)']] as const) {
      expect(railNeeded(profile, threshold)).toEqual({ status: 'undetermined', railM: 0 });
      expect(railNeededLine(profile, threshold, 'm', 'm/s')).toBe(
        `Did not reach ${speed}: the simulation provided no guided travel on the entered 0 m (0 in) rail. `
        + 'No required travel or rail length can be determined. '
        + (guideKind === 'off' ? 'Guide-position allowance is off.' : 'No launch guide is fitted.'));
    }
  });

  it('does not invent a guide kind for an older saved profile', () => {
    const profile = extract()!; delete profile.guideKind;
    expect(railNeededLine(profile, 15, 'm', 'm/s')).toContain('re-launch to identify the measuring point');
    expect(railNeededLine(profile, 15, 'm', 'm/s')).not.toContain('upper rail button');
    expect(railNeededLine(undefined, 15, 'm', 'm/s')).toBeNull();
  });

  it.each(['single-button', 'buttons', 'lug', 'mixed-buttons', 'mixed-lug'] as const)(
    'cannot determine either length without guided travel for %s', (guideKind) => {
      const f = flight();
      f.launchGuideReason = guideKind;
      f.effectiveLaunchRodLength = 0;
      const profile = extract(f)!;
      for (const threshold of [0, 15]) {
        expect(railNeeded(profile, threshold)).toEqual({ status: 'undetermined', railM: 1 });
        for (const measure of ['travel', 'rail'] as const) {
          expect(railNeededCell(profile, threshold, 'ft', measure)).toBe('Cannot be determined: no guided travel');
        }
      }
    });

  it('formats both lengths, limits, statuses and units without extrapolating', () => {
    const profile = extract()!;
    expect(railNeededCell(profile, 15, 'ft', 'travel')).toBe('0.7');
    expect(railNeededCell(profile, 15, 'ft')).toBe('1.3');
    expect(railNeededCell(profile, 15, 'm', 'travel')).toBe('0.2');
    expect(railNeededCell(profile, 15, 'm')).toBe('0.4');
    expect(railNeededCell(profile, 30, 'm', 'travel')).toBe('Not reached within 0.8 m (31.496 in)');
    expect(railNeededCell(profile, 30, 'm')).toBe('Not reached within 1 m (39.37 in)');
    for (const measure of ['travel', 'rail'] as const) {
      expect(railNeededCell({ ...profile, thrustEnded: true }, 30, 'm', measure)).toBe('Cannot reach: thrust ended');
      expect(railNeededCell(undefined, 15, 'm', measure)).toBe('');
      expect(railNeededHeader(15, 'ft/s', 'ft', measure)).toBe(`${measure === 'travel' ? 'Travel' : 'Rail'} for 49.2 ft/s (ft)`);
    }
    expect(railNeededLine(profile, 15, 'm', 'ft/s')).toContain('Reaches 49 ft/s (15 m/s) after 0.2 m (7.874 in)');
  });
});

describe('older saved rail profiles (W2H r3, Claude)', () => {
  it('W2-t retains v0.228 search semantics when a saved profile may hide an earlier travel peak', () => {
    const saved = '{"segments":[[0,10,0,0.5],[20,30,0.5,0.8]],"railM":1,"guideM":0.8,'
      + '"offsetM":0.19999999999999996,"allowance":true,"thrustEnded":false}';
    const profile = JSON.parse(saved) as RailProfile;
    expect(railNeeded(profile, 15)).toEqual({ status: 'not-reached', railM: 1 });
    expect(railNeeded(profile, 0)).toEqual({ status: 'reached', travelM: 0, railM: profile.offsetM });
    for (const [threshold, travelM] of [[5, 0.25], [10, 0.5], [20, 0.5], [25, 0.65], [30, 0.8]] as const) {
      const crossing = railNeeded(profile, threshold);
      if (crossing?.status !== 'reached') throw new Error(`No crossing at ${threshold} m/s`);
      expect(crossing.travelM).toBeCloseTo(travelM, 12);
      expect(crossing.railM).toBeCloseTo(travelM + profile.offsetM!, 12);
    }
    expect(railNeeded(profile, 31)).toEqual({ status: 'not-reached', railM: 1 });
    expect(railNeeded({ ...profile, thrustEnded: true }, 15)).toEqual({ status: 'thrust-ended', railM: 1 });
    expect(railNeeded({ ...profile, segments: [[20, 16, 0.6, 0.8]] }, 15)).toBeUndefined();
  });

  it('keeps a valid older result whose reconstructed guide end rounds short of its clipped endpoint', () => {
    // 1 m rail, 0.2 m guide: older runs saved only offsetM = 1 - 0.2, and
    // 1 - (1 - 0.2) rounds to 0.19999999999999996 < 0.2.
    const profile: RailProfile = {
      segments: [[0, 10, 0, 0.1], [10, 20, 0.1, 0.19999999999999998], [20, 20.001, 0.19999999999999998, 0.2]],
      railM: 1, offsetM: 1 - 0.2, allowance: true, thrustEnded: false,
    };
    expect(1 - profile.offsetM!).toBeLessThan(0.19999999999999998);
    const r = railNeeded(profile, 15);
    expect(r?.status).toBe('reached');
    if (r?.status !== 'reached') throw new Error('not reached');
    expect(r.travelM).toBeCloseTo(0.15, 12);
    expect(r.railM).toBeCloseTo(0.95, 12);
  });

  it('rejects a nonzero offset whose allowance is not recorded as on', () => {
    const base = { segments: [[0, 20, 0, 2]] as RailProfile['segments'], railM: 4, offsetM: 0.5, thrustEnded: false };
    expect(railNeeded({ ...base, allowance: null as unknown as boolean }, 15)).toBeUndefined();
    expect(railNeeded({ ...base } as unknown as RailProfile, 15)).toBeUndefined();
    expect(railNeeded({ ...base, allowance: true }, 15)?.status).toBe('reached');
  });

  it('rejects an older profile whose reconstructed guide end is zero', () => {
    expect(railNeeded({ segments: [], railM: 4, offsetM: 4, allowance: true, thrustEnded: false }, 15)).toBeUndefined();
    expect(railNeeded({ segments: [], railM: 0, offsetM: 0, allowance: false, thrustEnded: false }, 0)).toBeUndefined();
  });
});
