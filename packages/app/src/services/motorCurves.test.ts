import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { HELD_PREFERRED_CURVE_FILES, PREFERRED_CURVE_FILES, isPreferredFlightCurve, makeCurveFlightRules } from './curveCuration.mjs';
import { MOTOR_DB, findDbMotor } from './motorDb.js';
import {
  bundledSimFiles, curveFiles, fetchMotorSpec, headerMasses, pickSampleFile, type TcMotor, type TcSimFile,
} from './thrustcurve.js';

const corrected = { motorId: 'curation-fixture', simfileId: 'corrected-curve' };
const withheld = { motorId: 'curation-fixture', simfileId: 'withheld-curve' };

async function syntheticPicker() {
  vi.resetModules();
  vi.doMock(import('./curveCuration.mjs'), async importOriginal => {
    const curation = await importOriginal();
    return { ...curation, ...curation.makeCurveFlightRules([corrected, withheld], [], [withheld]) };
  });
  onTestFinished(() => {
    vi.doUnmock('./curveCuration.mjs');
    vi.resetModules();
  });
  return import('./thrustcurve.js');
}

/**
 * The shipped thrust-curve bundle (src/data/motorCurves.json) and the file
 * choice it goes through.
 *
 * Both exist because of the same day (2026-09-05). For two months the only
 * motors that flew offline were three thrust curves written by hand, and the
 * importer preferred them over the real database. Removing them meant the real
 * curves had to ship instead — and measuring the real curves turned up a second
 * fault in how one is chosen from thrustcurve.org's several files per motor.
 */

const ramp = (burn: number, peak: number, n = 8) => Array.from({ length: n }, (_, i) => {
  const t = (burn * i) / (n - 1);
  // A spike then a sustain, roughly the shape of a black-powder curve.
  const f = i === 0 ? 0 : i === n - 1 ? 0 : i === 1 ? peak : peak * 0.35;
  return { time: t, thrust: f };
});

/** The real Estes A8 catalogue figures (motors.json, 2026-09-05). */
const ESTES_A8: TcMotor = {
  motorId: '5f4294d2000231000000000b', manufacturerAbbrev: 'Estes', designation: 'A8',
  commonName: 'A8', impulseClass: 'A', diameter: 18, length: 70,
  avgThrustN: 3.18, maxThrustN: 9.73, totImpulseNs: 2.5, burnTimeS: 0.73,
  totalWeightG: 16.3, propWeightG: 3.3, delays: '0,3,5', availability: 'regular',
};

describe('pickSampleFile — agreement with the catalogue beats point count', () => {
  // The exact shape of the Estes A8 case: thrustcurve.org files the A8-0
  // BOOSTER's curve (0.534 s, no delay) under the same motor record as the
  // A8-3/5 (0.73 s), and the booster file has two more points.
  const booster: TcSimFile = { source: 'cert', format: 'RASP', samples: ramp(0.534, 9.55, 25) };
  const flight: TcSimFile = { source: 'cert', format: 'RASP', samples: ramp(0.73, 9.73, 23) };

  it('picks the file whose burn matches the catalogue, not the longer one', () => {
    expect(pickSampleFile([booster, flight], ESTES_A8)).toBe(flight);
    // Order in the response must not matter.
    expect(pickSampleFile([flight, booster], ESTES_A8)).toBe(flight);
  });

  it('with no catalogue figure to agree with, the old rule stands (richer file wins)', () => {
    expect(pickSampleFile([booster, flight])).toBe(booster);
  });

  it('a certified file beats a user upload of the same loading', () => {
    const user: TcSimFile = { source: 'user', format: 'RASP', samples: ramp(0.73, 11.6, 30) };
    expect(pickSampleFile([user, flight], ESTES_A8)).toBe(flight);
  });

  it('but a user upload that agrees beats a certified file of another loading', () => {
    const user: TcSimFile = { source: 'user', format: 'RockSim', samples: ramp(0.73, 9.7, 24) };
    expect(pickSampleFile([booster, user], ESTES_A8)).toBe(user);
  });

  it('a sound file still beats an out-of-order one whatever else is true', () => {
    const scrambled: TcSimFile = {
      source: 'cert', format: 'RASP',
      samples: [{ time: 0, thrust: 0 }, { time: 0.4, thrust: 9 }, { time: 0.3, thrust: 5 }, { time: 0.73, thrust: 0 }],
    };
    const userSound: TcSimFile = { source: 'user', format: 'RASP', samples: ramp(0.73, 9.7, 12) };
    expect(pickSampleFile([scrambled, userSound], ESTES_A8)).toBe(userSound);
  });
});

describe('the shipped curve bundle', () => {
  it('carries a curve for the great majority of the catalogue', async () => {
    let withCurve = 0;
    for (const m of MOTOR_DB) {
      if ((await bundledSimFiles(m.motorId)).length > 0) withCurve++;
    }
    // 1075 of 1155 on 2026-09-05. The 80 without are motors thrustcurve.org
    // publishes no simulator file for at all (largely out-of-production
    // Gorilla loads and the new Jambol line); they could not fly online either.
    expect(withCurve / MOTOR_DB.length).toBeGreaterThan(0.9);
    expect(MOTOR_DB.length - withCurve).toBeLessThan(120);
  });

  it('returns [] for a motor it does not know, and never throws', async () => {
    expect(await bundledSimFiles('no-such-motor')).toEqual([]);
  });

  it('changes the bundled usual pick exactly where a usable approved correction outranks the old pick', async () => {
    const changed = new Set<string>();
    const expectedChanges = new Set<string>();
    for (const motor of MOTOR_DB) {
      const files = await bundledSimFiles(motor.motorId);
      const oldPick = pickSampleFile(files, motor, { preferCurated: false });
      if (!oldPick) continue;
      const preferredIds = new Set(PREFERRED_CURVE_FILES
        .filter(f => f.motorId === motor.motorId && !HELD_PREFERRED_CURVE_FILES.some(held =>
          held.motorId === f.motorId && held.simfileId === f.simfileId)).map(f => f.simfileId));
      const preferred = pickSampleFile(files.filter(f => preferredIds.has(f.simfileId ?? '')), motor, { preferCurated: false });
      const { flown } = await curveFiles(motor, { bundleOnly: true });
      expect(flown.simfileId, `${motor.manufacturerAbbrev} ${motor.designation}`).toBe((preferred ?? oldPick).simfileId);
      if (flown.simfileId !== oldPick.simfileId) changed.add(motor.motorId);
      if (preferred && preferred.simfileId !== oldPick.simfileId) expectedChanges.add(motor.motorId);
    }
    expect(changed).toEqual(expectedChanges);
    console.info(`Curated preference changed ${changed.size} shipped motor picks`);
  });

  it.each([
    ['Contrail K234-BG', '5f4294d2000231000000012e', '6ab557e084e29c0002a6603b'],
    ['Cesaroni 2486K510-P', '5f4294d20002310000000143', '5f4294d20002e90000000123'],
  ])('keeps the production flight hold for %s', (name, motorId, simfileId) => {
    expect(HELD_PREFERRED_CURVE_FILES).toEqual(expect.arrayContaining([
      expect.objectContaining({ motorId, simfileId, reason: expect.stringContaining(name) }),
    ]));
    const motor = { ...ESTES_A8, motorId };
    const correction = { simfileId, source: 'user', samples: ramp(0.73, 9.73) };
    const usual = { source: 'cert', samples: ramp(0.73, 9.73) };
    expect(isPreferredFlightCurve(motorId, simfileId)).toBe(false);
    expect(pickSampleFile([correction, usual], motor)).toBe(usual);
  });

  it.for(HELD_PREFERRED_CURVE_FILES)('checks the shipped held motor $motorId when available', async ({ motorId, simfileId }, { skip }) => {
    const motor = MOTOR_DB.find(m => m.motorId === motorId);
    const files = await bundledSimFiles(motorId);
    if (!motor || !pickSampleFile(files.filter(f => f.simfileId === simfileId), motor, { preferCurated: false })) {
      console.info(`Skipping shipped hold check for ${motorId}: the motor row or its usable held file is missing.`);
      skip();
      return;
    }
    const read = await curveFiles(motor, { bundleOnly: true });
    expect(isPreferredFlightCurve(motorId, simfileId)).toBe(false);
    expect(read.usual).toBe(pickSampleFile(read.files, motor, { preferCurated: false }));
  });

  it('falls back to the old ranking when the curated file has unusable samples', async () => {
    const picker = await syntheticPicker();
    const { motorId, simfileId } = corrected;
    const motor = { ...ESTES_A8, motorId };
    const preferred = { simfileId, samples: ramp(0.73, 9.73) };
    const fallback = { source: 'cert', samples: ramp(0.73, 9.73) };
    expect(picker.pickSampleFile([preferred, fallback], motor)).toBe(preferred);
    expect(picker.pickSampleFile([{ ...preferred, samples: preferred.samples.slice(0, 1) }, fallback], motor)).toBe(fallback);
  });

  it('excludes a quarantined file from the usual pick and from a digest pin', async () => {
    const picker = await syntheticPicker();
    const rules = await import('./curveCuration.mjs');
    const { motorId, simfileId } = withheld;
    const digest = 'b'.repeat(32);
    const motor = { ...ESTES_A8, motorId };
    const file = { simfileId, source: 'cert', samples: ramp(0.73, 9.73), digests: [digest] };
    const other = { source: 'user', samples: ramp(0.73, 9.73) };
    expect(makeCurveFlightRules([withheld], [], []).isPreferredFlightCurve(motorId, simfileId)).toBe(true);
    expect(rules.isPreferredFlightCurve(motorId, simfileId)).toBe(false);
    expect(picker.pickSampleFile([file, other], motor)).toBe(other);
    expect(picker.pickDigestFile([file, other], digest, motor)).toBeNull();
  });

  it('expands to the same shape a live download has, masses included', async () => {
    const files = await bundledSimFiles(ESTES_A8.motorId);
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) {
      expect(typeof f.format).toBe('string');
      expect(f.samples!.every((s) => Number.isFinite(s.time) && Number.isFinite(s.thrust))).toBe(true);
    }
    // At least one A8 file states its own masses, and headerMasses honours the
    // bundled pair exactly as it would the raw header they were read from.
    const withMasses = files.find((f) => f.bundledMasses);
    expect(withMasses).toBeDefined();
    expect(headerMasses(withMasses!)).toEqual(withMasses!.bundledMasses);
  });

  it('flies the Estes C6 with no network, at the certified impulse', async () => {
    const c6 = findDbMotor('C6', 18, undefined, 'Estes')!;
    expect(c6.manufacturerAbbrev).toBe('Estes');
    // No fetch is stubbed and none is reachable from a unit test: this only
    // resolves if the bundle answered.
    const spec = await fetchMotorSpec(c6, 5);
    let impulse = 0;
    for (let i = 1; i < spec.times.length; i++) {
      impulse += ((spec.thrusts[i]! + spec.thrusts[i - 1]!) / 2) * (spec.times[i]! - spec.times[i - 1]!);
    }
    // Certified 8.82 Ns. The hand-written curve this replaced integrated to 10.40.
    expect(impulse).toBeCloseTo(8.8, 1);
    expect(impulse).toBeLessThan(9.2);
    expect(spec.ejectionDelay).toBe(5);
  });

  it('flies the Estes A8 on the flight loading, not the booster', async () => {
    const a8 = findDbMotor('A8', 18, undefined, 'Estes')!;
    const spec = await fetchMotorSpec(a8, 3);
    // 0.73 s is the A8-3/5; the A8-0 booster file ends at 0.534 s and, before
    // pickSampleFile learned to check the catalogue, won on point count.
    expect(spec.times[spec.times.length - 1]).toBeCloseTo(0.73, 2);
  });
});
