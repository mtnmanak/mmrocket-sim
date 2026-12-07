import { describe, expect, it } from 'vitest';
import { normalizeFlightAdvisories } from './flightAdvisories.js';

describe('optional flight advice preferences (N007/N010)', () => {
  it('drops oversized finite advice independently of a usable setting', () => {
    expect(normalizeFlightAdvisories({ maxAirspeedMs: 1e308, maxMach: 1e308,
      armingAltitudeM: 1e308, armingCautionBandM: 1e308 })).toBeUndefined();
    expect(normalizeFlightAdvisories({ maxAirspeedMs: 100, armingAltitudeM: 1e308 }))
      .toEqual({ maxAirspeedMs: 100 });
  });

  it('keeps valid SI limits, including zero AGL and a zero band', () => {
    expect(normalizeFlightAdvisories({ maxAirspeedMs: 100, maxMach: 0.8,
      armingAltitudeM: 0, armingCautionBandM: 0 })).toEqual({ maxAirspeedMs: 100,
      maxMach: 0.8, armingAltitudeM: 0, armingCautionBandM: 0 });
  });
  it.each([null, [], 5, '100', undefined])('drops malformed shapes %j', value => {
    expect(normalizeFlightAdvisories(value)).toBeUndefined();
  });
  it('drops invalid fields independently and leaves old stores off', () => {
    expect(normalizeFlightAdvisories({ maxAirspeedMs: '100', maxMach: Infinity,
      armingAltitudeM: -1, armingCautionBandM: NaN })).toBeUndefined();
    expect(normalizeFlightAdvisories({ maxAirspeedMs: 0, maxMach: 1,
      armingAltitudeM: 100, armingCautionBandM: -2, extra: 5 })).toEqual({ maxMach: 1, armingAltitudeM: 100 });
  });
});

describe('recorded flight limits (review of the W3C merge)', () => {
  it('keeps a finite threshold a saved flight recorded above the new editing caps', () => {
    const recorded = { armingAltitudeM: 2_000_000, armingCautionBandM: 100, maxMach: 150 };
    // Editable preferences drop it, so a corrupt value cannot arm a new threshold…
    expect(normalizeFlightAdvisories(recorded)).toEqual({ armingCautionBandM: 100 });
    // …but a flight record keeps what the flight was judged against.
    expect(normalizeFlightAdvisories(recorded, { recorded: true })).toEqual(recorded);
    expect(normalizeFlightAdvisories({ armingAltitudeM: Infinity, maxMach: 0 }, { recorded: true })).toBeUndefined();
  });
});
