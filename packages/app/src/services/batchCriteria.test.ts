import { describe, it, expect } from 'vitest';
import { timeStepCostFactor } from './launchConditions.js';
import { batchSolverFlights, mixedComboCount } from './batchSweep.js';
import { MOTOR_DB } from './motorDb.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { batchDelayProbeText, gradeBatchRun, type Criteria } from './batchCriteria.js';
import type { SimRun } from './simReport.js';

it('i1 uses a singular verb for one searching flight', () => {
  expect(batchDelayProbeText({ flights: 2, solverFlights: 1 })).toBe(' · 1 of 2 flights searches for a delay (probe count varies)');
  expect(batchDelayProbeText({ flights: 3, solverFlights: 2 })).toBe(' · 2 of 3 flights search for a delay (probe count varies)');
});

it('S7d-b3 counts simulated runs separately from failed attempts', () => {
  expect(batchSummary({ total: 3, candidates: 3, planned: 3, stopped: false, accepted: 2, errors: 1, downloadable: false }))
    .toBe('Finished — simulated 2 motors; 2 met your criteria. Tried 3 motors, and 1 could not be flown.');
});

it('r2 explicit Batch guidance criteria override only the matching Danger', () => {
  const criteria: Criteria = { minRodExit: 12, minThrustToWeight: 3, minApogee: null, maxApogee: null,
    autoDelay: false, includeOOP: false, manufacturers: [], classes: [], impulse: [] };
  const run = { rodExitVelocity: 13, thrustToWeightAtRod: 4, comments: 'Rod-exit speed 13 < guidance. | Thrust:weight 4:1 at rod exit < 5:1.',
    commentLevels: ['warning', 'warning'], commentChecks: ['minRodExitVelocity', 'minThrustToWeight'], simWarnings: [] } as unknown as SimRun;
  expect(gradeBatchRun(run, criteria)).toEqual([]);
  expect(gradeBatchRun(run, { ...criteria, minRodExit: null })).toContain('danger');
  expect(gradeBatchRun(run, { ...criteria, minThrustToWeight: null })).toContain('danger');
  expect(gradeBatchRun({ ...run, commentChecks: ['minRodExitVelocity', 'minThrustToWeight', null] }, criteria)).toContain('danger');
  expect(gradeBatchRun({ ...run, comments: run.comments + ' | Under-stable.', commentLevels: ['warning', 'warning', 'warning'],
    commentChecks: ['minRodExitVelocity', 'minThrustToWeight', null] }, criteria)).toContain('danger');
  expect(gradeBatchRun({ ...run, simWarnings: [{ key: 'NO_RECOVERY_DEVICE', priority: 'HIGH', message: 'No recovery' }] }, criteria)).toContain('danger');
  for (const event of ['IGNITION', 'BURNOUT']) {
    const candidate = { ...run, simWarnings: [{ key: 'EventAfterLanding', priority: 'HIGH' as const,
      message: `[Warning.EventAfterLanding] [FlightEvent.Type.${event}]` }] };
    expect(gradeBatchRun(candidate, criteria).includes('danger')).toBe(event === 'IGNITION');
  }
  expect(gradeBatchRun({ ...run, rodExitVelocity: 11 }, criteria)).toContain('danger');
});

it('Dec21:S7f-5 accepts arithmetic residue in both Batch rod-exit checks', () => {
  const criteria: Criteria = { minRodExit: 15, minThrustToWeight: null, minApogee: null, maxApogee: null,
    autoDelay: false, includeOOP: false, manufacturers: [], classes: [], impulse: [] };
  const run = { rodExitVelocity: 15 - 5e-13, comments: '', simWarnings: [] } as unknown as SimRun;
  expect.soft(gradeBatchRun(run, criteria)).toEqual([]);
  expect.soft(gradeBatchRun({ ...run, safetyLimits: { minRodExitVelocity: 20 },
    comments: 'Below guidance.', commentLevels: ['warning'], commentChecks: ['minRodExitVelocity'] }, criteria)).toEqual([]);
  expect(gradeBatchRun({ ...run, rodExitVelocity: 14.99999 }, criteria)).toEqual(['rod-exit velocity']);
});
import {
  BATCH_ESTIMATE_ABOVE_FLIGHTS, BATCH_FLIGHT_S, BATCH_MAX_FLIGHTS, batchButtonLabel, batchCandidates,
  batchConfirmWarning, batchDurationText, batchEstimate, batchFlightCount, batchMaxCandidates,
  batchProgressAnnouncement, batchRefusal, batchSummary, batchSweepSeconds,
} from './batchCriteria.js';

it('r2-1 distinguishes empty candidates, unticked modes and too few mixed candidates', () => {
  const base = { withoutOOP: null, solverFlights: 0, includeSingles: false };
  for (const modes of [[], [{ name: 'mixed 2+2', groups: 2 }]]) {
    expect(batchRefusal({ ...base, candidates: 0, modes })).toBeNull();
    expect(batchRefusal({ ...base, candidates: 0, modes, myMotors: true })).toContain('No fitting motors in My motors');
  }
  expect(batchRefusal({ ...base, candidates: 1, modes: [] })).toContain('Select a mixed configuration');
  const selected = { ...base, candidates: 1, modes: [{ name: 'mixed 2+2', groups: 2 }] };
  expect(batchRefusal(selected)).toContain('at least two candidate motors');
  expect(batchRefusal(selected)).not.toContain('Select a mixed configuration');
  expect(batchRefusal({ ...selected, includeSingles: true })).toBeNull();
  expect(batchRefusal({ ...selected, candidates: 2 })).toBeNull();
});

it('r2-7 batchSummary counts mixed-only rows as flights even when flights equal candidates', () => {
  expect(batchSummary({ total: 3, candidates: 3, planned: 3, includeSingles: false,
    stopped: false, accepted: 3, errors: 0, downloadable: true })).toContain('simulated 3 flights;');
});

it('136 counts mixed-only halves, pairs and ordered rings, including the cap and nothing-to-fly refusal', () => {
  for (const groups of [[2], [3], [{ groups: 2, ordered: true }], [{ groups: 3, ordered: true }]]) {
    expect(batchFlightCount(3, groups, false)).toBe(groups.reduce<number>((sum, g) => sum + mixedComboCount(3, g), 0));
    expect(batchFlightCount(3, groups, true) - batchFlightCount(3, groups, false)).toBe(3);
    const max = batchMaxCandidates(groups, false);
    expect(batchFlightCount(max, groups, false)).toBeLessThanOrEqual(BATCH_MAX_FLIGHTS);
    expect(batchFlightCount(max + 1, groups, false)).toBeGreaterThan(BATCH_MAX_FLIGHTS);
  }
  expect(batchRefusal({ candidates: 3, withoutOOP: null, modes: [], solverFlights: 0, includeSingles: false })).toContain('Nothing to fly');
  expect(batchRefusal({ candidates: 1, withoutOOP: null, modes: [{ name: 'mixed 2+2', groups: 2 }], solverFlights: 0, includeSingles: false })).toContain('Nothing to fly');
  expect(batchButtonLabel({ candidates: 2, totalFlights: 2, confirming: false, includeSingles: false })).toBe('Simulate 2 flights');
});

it.each([
  { name: 'mixed 2+2', groups: 2 }, { name: 'mixed 3+3', groups: 2 }, { name: 'mixed 4+2 / 2+2+2', groups: 3 },
])('152 uses reduced $name counts for limits, button text and delay-search estimates', shape => {
  const mode = { ...shape, ordered: true, skipMirrors: true };
  const count = batchFlightCount(3, [mode]);
  expect(count).toBe(mode.groups === 2 ? 6 : 10);
  expect(batchButtonLabel({ candidates: 3, totalFlights: count, confirming: false })).toBe(`Simulate ${count} flights`);
  const max = batchMaxCandidates([mode]);
  expect(batchFlightCount(max, [mode])).toBeLessThanOrEqual(BATCH_MAX_FLIGHTS);
  expect(batchFlightCount(max + 1, [mode])).toBeGreaterThan(BATCH_MAX_FLIGHTS);
  expect(batchRefusal({ candidates: max, modes: [mode], withoutOOP: null, solverFlights: 0 })).toBeNull();
  expect(batchRefusal({ candidates: max + 1, modes: [mode], withoutOOP: null, solverFlights: 0 })).toContain('more than one batch');
  const candidates = ['E15', 'E25', 'E35'].map(name => ({ ...labelMotor(name), type: 'reload' }));
  expect(batchSolverFlights({ candidates, groups: [mode], autoDelay: true, deploysOnCharge: false, othersAuto: false })).toBe(count);
});

it('137 applies only offered impulse classes; a stored invisible class cannot filter candidates', () => {
  const pool = MOTOR_DB.filter(m => m.diameter <= 24);
  const offered = pool[0]!.impulseClass[0]!.toUpperCase();
  const base = { manufacturers: [], classes: [], includeOOP: true };
  const mount = { diameterMm: 24, maxMotorLengthM: null };
  expect(batchCandidates({ ...base, impulse: [offered] }, mount, pool).candidates.every(m => m.impulseClass.startsWith(offered))).toBe(true);
  expect(batchCandidates({ ...base, impulse: ['Z'] }, mount, pool).candidates).toEqual(batchCandidates(base, mount, pool).candidates);
  expect(batchCandidates({ ...base, impulse: [offered] }, mount, pool).candidates.length).toBeLessThan(pool.length);
});

it('round 3 batch length fit uses the same tolerance as the motor browser', () => {
  const motor = MOTOR_DB.find(m => m.length > 0)!;
  const criteria = { manufacturers: [], classes: [], includeOOP: true };
  const mount = { diameterMm: motor.diameter, maxMotorLengthM: motor.length / 1000 - 5e-10 };
  expect(batchCandidates(criteria, mount, [motor]).candidates).toEqual([motor]);
  expect(batchCandidates(criteria, { ...mount, maxMotorLengthM: motor.length / 1000 - 2e-9 }, [motor]).candidates).toEqual([]);
});

it('Round 2 counts ordered ring arrangements in estimates and refusal limits', () => {
  const groups = [{ groups: 2, ordered: true }];
  expect(mixedComboCount(3, groups[0]!)).toBe(6);
  expect(batchFlightCount(3, groups)).toBe(9);
  const max = batchMaxCandidates(groups);
  expect(batchFlightCount(max, groups)).toBeLessThanOrEqual(BATCH_MAX_FLIGHTS);
  expect(batchFlightCount(max + 1, groups)).toBeGreaterThan(BATCH_MAX_FLIGHTS);
  expect(batchRefusal({ candidates: max + 1, withoutOOP: null,
    modes: [{ name: 'mixed 2+2', ...groups[0]! }], solverFlights: 0 })).toContain(`${(max + 1) ** 2}`.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
});

describe('batchButtonLabel — the button must name what it will fly', () => {
  it('counts motors while a motor is a flight', () => {
    expect(batchButtonLabel({ candidates: 226, totalFlights: 226, confirming: false }))
      .toBe('Simulate 226 motors');
    expect(batchButtonLabel({ candidates: 1, totalFlights: 1, confirming: false }))
      .toBe('Simulate 1 motor');
  });

  it('counts FLIGHTS once a combination mode makes the two differ', () => {
    // The owner's reported sweep: 226 candidates, "mixed 4+2 / 2+2+2" ticked.
    const total = 226 + mixedComboCount(226, 3);
    expect(total).toBe(1_949_476);
    expect(batchButtonLabel({ candidates: 226, totalFlights: total, confirming: false }))
      .toBe('Simulate 1,949,476 flights');
  });

  it('becomes the second ask once armed', () => {
    expect(batchButtonLabel({ candidates: 113, totalFlights: 6441, confirming: true }))
      .toBe('Yes — fly 6,441 flights');
  });

  it('states how long the sweep will take as well as how many flights, when it is given an estimate', () => {
    expect(batchButtonLabel({ candidates: 232, totalFlights: 232, confirming: false, estimate: 'about 8 min' }))
      .toBe('Simulate 232 motors · about 8 min');
    expect(batchButtonLabel({ candidates: 113, totalFlights: 6441, confirming: false, estimate: 'about 3 h 30 min' }))
      .toBe('Simulate 6,441 flights · about 3 h 30 min');
    expect(batchButtonLabel({ candidates: 113, totalFlights: 6441, confirming: true, estimate: 'about 3 h 30 min' }))
      .toBe('Yes — fly 6,441 flights · about 3 h 30 min');
  });
});

/**
 * THE SCALE OF A SWEEP, said before it starts (board Tier 1 row 7). The count
 * was fixed in v0.105, but nothing said how LONG a sweep was, and nothing
 * stopped one: 226 candidates with "mixed 4+2 / 2+2+2" was 1,949,476 flights —
 * weeks — behind a button and one confirmation. The pace is measured (see
 * BATCH_FLIGHT_S), not guessed.
 */
describe('the estimate', () => {
  it('is the measured pace times the flights, a flight that searches for its delay at the solver’s pace', () => {
    expect(batchSweepSeconds({ flights: 100, solverFlights: 100 })).toBeCloseTo(100 * BATCH_FLIGHT_S.optimalDelay, 9);
    expect(batchSweepSeconds({ flights: 100, solverFlights: 0 })).toBeCloseTo(100 * BATCH_FLIGHT_S.fixedDelay, 9);
    // "Optimal delay per motor" unticked, some flights still search
    // (batchSolverFlights): each is priced as one, the rest at a fixed delay.
    expect(batchSweepSeconds({ flights: 100, solverFlights: 40 }))
      .toBeCloseTo(40 * BATCH_FLIGHT_S.optimalDelay + 60 * BATCH_FLIGHT_S.fixedDelay, 9);
    // The solver flies each candidate several times: it is most of the cost.
    expect(BATCH_FLIGHT_S.optimalDelay).toBeGreaterThan(2 * BATCH_FLIGHT_S.fixedDelay);
  });

  it('scales by the time-step caution’s own factor when the step is finer than the default, and never shrinks for a coarser one', () => {
    const at = (timeStepS: number | null) => batchSweepSeconds({ flights: 100, solverFlights: 100, timeStepS });
    expect(at(0.01)).toBeCloseTo(at(null) * timeStepCostFactor(0.01), 9);
    expect(at(0.01)).toBeGreaterThan(3 * at(null));
    expect(at(0.05)).toBeCloseTo(at(null), 9);
    expect(at(0.1)).toBeCloseTo(at(null), 9);
  });

  it('reads as a rounded duration, never more precise than it can be', () => {
    expect(batchDurationText(30)).toBe('under a minute');
    expect(batchDurationText(61)).toBe('about 1 min');
    expect(batchDurationText(8 * 60 + 20)).toBe('about 8 min');
    expect(batchDurationText(59.6 * 60)).toBe('about 1 h');
    expect(batchDurationText(4 * 3600 + 43 * 60)).toBe('about 4 h 45 min');
    expect(batchDurationText(2 * 3600 + 5 * 60)).toBe('about 2 h');
    expect(batchDurationText(11.1 * 3600)).toBe('about 11 h');
    expect(batchDurationText(45.1 * 86400)).toBe('about 45 days');
  });

  it(`is offered above ${BATCH_ESTIMATE_ABOVE_FLIGHTS} flights only`, () => {
    expect(batchEstimate({ flights: BATCH_ESTIMATE_ABOVE_FLIGHTS, solverFlights: BATCH_ESTIMATE_ABOVE_FLIGHTS }))
      .toBeNull();
    // The owner's 226-motor sweep: minutes of watching, now said up front.
    expect(batchEstimate({ flights: 226, solverFlights: 226 }))
      .toBe(batchDurationText(226 * BATCH_FLIGHT_S.optimalDelay));
    expect(batchEstimate({ flights: 226, solverFlights: 226 })).toBe('about 8 min');
  });
});

describe('the cap', () => {
  it('counts flights as the sweep does: every candidate, plus each ticked split’s combinations', () => {
    expect(batchFlightCount(113, [])).toBe(113);
    expect(batchFlightCount(113, [2])).toBe(113 + mixedComboCount(113, 2));
    expect(batchFlightCount(226, [3])).toBe(1_949_476);
    expect(batchFlightCount(20, [2, 3])).toBe(20 + mixedComboCount(20, 2) + mixedComboCount(20, 3));
  });

  it('knows how many candidates fit under it with the splits that are ticked', () => {
    for (const groups of [[], [2], [3], [2, 3]]) {
      const n = batchMaxCandidates(groups);
      expect(batchFlightCount(n, groups), `${groups}`).toBeLessThanOrEqual(BATCH_MAX_FLIGHTS);
      expect(batchFlightCount(n + 1, groups), `${groups}`).toBeGreaterThan(BATCH_MAX_FLIGHTS);
    }
    expect(batchMaxCandidates([3])).toBe(65);
    expect(batchMaxCandidates([2])).toBe(315);
  });

  const HALVES_2 = { name: 'mixed 2+2', groups: 2 };
  const HALVES_3 = { name: 'mixed 3+3', groups: 2 };
  const PAIRS = { name: 'mixed 4+2 / 2+2+2', groups: 3 };
  type Mode = typeof PAIRS;
  /** The flights a sweep searches when every one does — "optimal delay per motor", the default. */
  const allSearch = (candidates: number, modes: Mode[]) => batchFlightCount(candidates, modes.map((m) => m.groups));

  it.each([['AeroTech', 37820], ['Cesaroni', 24804]] as const)(
    'allows the requested 29 mm six-ring %s sweep to reach confirmation', (maker, expected) => {
      const { candidates } = batchCandidates(
        { manufacturers: [maker], classes: [29], includeOOP: false },
        { diameterMm: 29, maxMotorLengthM: null }, MOTOR_DB,
      );
      const flights = batchFlightCount(candidates.length, [3]);
      expect(flights).toBe(expected);
      expect(batchRefusal({ candidates: candidates.length, withoutOOP: null,
        modes: [PAIRS], solverFlights: flights })).toBeNull();
    },
  );

  it('refuses nothing at the cap, and past it says why and how to narrow the sweep', () => {
    const refuse = (candidates: number, modes: Mode[]) =>
      batchRefusal({ candidates, withoutOOP: null, modes, solverFlights: allSearch(candidates, modes) });
    const atCap = batchMaxCandidates([2]);
    expect(refuse(atCap, [HALVES_3])).toBeNull();
    expect(refuse(atCap + 1, [HALVES_3])).not.toBeNull();
    expect(refuse(226, [PAIRS])).toBe('1,949,476 flights is more than one batch will fly: the most is 50,000, '
      + 'about 28 h at the measured pace. The app keeps every result in memory for export. Untick mixed 4+2 / 2+2+2, or bring the candidates down to 65 or fewer '
      + 'with the maker, diameter and class chips.');
    // The time at the cap is this sweep's own pace: unticked, with no flight
    // searching, 50,000 flights is 30,000 s, said to the quarter hour.
    expect(batchRefusal({ candidates: 226, withoutOOP: null, modes: [PAIRS], solverFlights: 0 }))
      .toContain('the most is 50,000, about 8 h 15 min at the measured pace.');
  });

  /**
   * EVERY WAY IT NAMES WORKS ON ITS OWN (review of the cap, 2026-10-01). It
   * offered unticking "include OOP" whenever out-of-production motors were in,
   * and either combination box when both were ticked — each checked against
   * nothing — so it told a user to do things that left the sweep refused.
   */
  it('names only the ways that bring the sweep under the cap on their own', () => {
    const refuse = (candidates: number, withoutOOP: number | null, modes: Mode[]) =>
      batchRefusal({ candidates, withoutOOP, modes, solverFlights: allSearch(candidates, modes) });
    // Neither 57,970 flights with OOP nor 54,615 without fits under 50,000.
    expect(refuse(340, 330, [HALVES_2]))
      .toBe('57,970 flights is more than one batch will fly: the most is 50,000, about 28 h at the measured pace. '
        + 'The app keeps every result in memory for export. Untick mixed 2+2, or bring the candidates down to '
        + '315 or fewer with the maker, diameter and class chips.');
    expect(refuse(320, 315, [HALVES_2]))
      .toContain('Untick mixed 2+2, or bring the candidates down to 315 or fewer with the maker, diameter and class '
        + 'chips, or by unticking include OOP.');
    expect(refuse(113, null, [HALVES_3, PAIRS]))
      .toContain('Untick mixed 4+2 / 2+2+2, or bring the candidates down to 65 or fewer');
    expect(refuse(340, null, [HALVES_3, PAIRS]))
      .toContain('Untick both mixed 3+3 and mixed 4+2 / 2+2+2, or bring the candidates down to 65 or fewer');
  });
});

describe('batchConfirmWarning', () => {
  it('names the count, how long it takes and how to shrink it', () => {
    const w = batchConfirmWarning(6441, 'about 3 h 30 min');
    expect(w).toContain('6,441 flights is a very long run — about 3 h 30 min');
    expect(w).toContain('untick a combination mode');
  });
});

describe('batchProgressAnnouncement — coarse on purpose', () => {
  it('announces the start', () => {
    expect(batchProgressAnnouncement(0, 226)).toBe('Simulating 226 flights.');
  });

  it('announces each tenth of the sweep and nothing in between', () => {
    // 226 flights → a step of 23, so ten announcements, not 226. A polite
    // region fed once per sub-second flight never drains its queue.
    const spoken = Array.from({ length: 226 }, (_, i) => batchProgressAnnouncement(i, 226))
      .filter((s) => s !== null);
    expect(spoken.length).toBe(10);
    expect(batchProgressAnnouncement(23, 226)).toBe('10 percent — 23 of 226 flights.');
    expect(batchProgressAnnouncement(24, 226)).toBeNull();
  });

  it('never divides by zero on an empty sweep', () => {
    expect(batchProgressAnnouncement(0, 0)).toBeNull();
  });
});


it('honors explicit Batch waivers against both of the flight’s recorded minimums', () => {
  const run = {
    rodExitVelocity: 17, thrustToWeightAtRod: 6,
    safetyLimits: { minRodExitVelocity: 19, minThrustToWeight: 7 },
    comments: 'Rod-exit speed 17 m/s is below your minimum. | Thrust:weight 6:1 at rod exit is below your minimum.',
    commentLevels: ['warning', 'warning'],
    commentChecks: ['minRodExitVelocity', 'minThrustToWeight'],
  } as SimRun;
  const base: Criteria = {
    minRodExit: null, minThrustToWeight: null, minApogee: null, maxApogee: null,
    autoDelay: false, includeOOP: false, manufacturers: [], classes: [], impulse: [],
  };
  expect(gradeBatchRun(run, base)).toEqual(['danger']);
  expect(gradeBatchRun(run, { ...base, minRodExit: 17 })).toEqual(['danger']);
  expect(gradeBatchRun(run, { ...base, minThrustToWeight: 6 })).toEqual(['danger']);
  expect(gradeBatchRun(run, { ...base, minRodExit: 17, minThrustToWeight: 6 })).toEqual([]);
});
