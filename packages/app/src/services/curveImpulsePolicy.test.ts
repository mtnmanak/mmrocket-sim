import { expect, it } from 'vitest';
import { CONFIRMED_TOTALS, HELD_TOTALS } from './curveImpulsePolicy.mjs';
import { exToMotorSpec, parseEng } from './exMotors.js';
import { MOTOR_DB } from './motorDb.js';
import {
  applyCatalogueCurveChoice, bundledOnlyFetchSpec, catalogueCurveScale, impulseNote, isImpulseNote, type RepairedMotorSpec,
} from './thrustcurve.js';

it.each([-1, 1])('uses the inclusive 1 percent boundary in direction %s', direction => {
  const at = (pct: number) => catalogueCurveScale('unreviewed', 100, 100 + pct * direction);
  expect(at(0.99)).toBeUndefined();
  expect(at(1)).toBeUndefined();
  expect(at(1.01)).toBeDefined();
});

it.each([-1, 1])('uses the inclusive 10 percent boundary in direction %s', direction => {
  const at = (pct: number) => catalogueCurveScale('unreviewed', 100, 100 + pct * direction);
  expect(at(9.99)).toBeDefined();
  expect(at(10)).toBeDefined();
  expect(at(10.01)).toBeUndefined();
});

it('holds the reviewed total and scales a changed total in the ordinary band', () => {
  const [id, held] = Object.entries(HELD_TOTALS)[0]!;
  const listed = held!.listedNs;
  const file = listed * 0.93;
  expect(catalogueCurveScale(id, listed, file)).toBeUndefined();
  expect(catalogueCurveScale(id, listed * 0.99, file)).toBeDefined();
  const note = impulseNote({ motorId: id, designation: held!.motor, totImpulseNs: listed },
    [{ time: 0, thrust: 0 }, { time: 1, thrust: file * 2 }])!;
  expect(isImpulseNote(note)).toBe(true);
  expect(note).toContain("The sources disagree on this motor's total impulse, so the app flies the file as it is.");
  expect(note).toContain('Expect apogee to read low.');
  expect(note).not.toContain('certified for');
});

it('requires confirmation against the present total beyond 10 percent', () => {
  const [id, confirmed] = Object.entries(CONFIRMED_TOTALS)[0]!;
  const listed = confirmed!.listedNs;
  const file = listed * 0.8;
  expect(catalogueCurveScale(id, listed, file)).toEqual({ fileNs: file, listedNs: listed, factor: listed / file });
  expect(catalogueCurveScale(id, listed + 1, file)).toBeUndefined();
});

it.each([undefined, 0, -1, NaN, Infinity])('flies as filed without a usable listed total (%s)', listed => {
  expect(catalogueCurveScale('unreviewed', listed, 93)).toBeUndefined();
});

it.each([0, -1, NaN, Infinity])('flies as filed without a usable file integral (%s)', file => {
  expect(catalogueCurveScale('unreviewed', 100, file)).toBeUndefined();
});

const file: RepairedMotorSpec = { designation: 'Fixture', diameter: 0.018, length: 0.07, cgX: 0.035, ejectionDelay: 5,
  times: [0, 1, 2], thrusts: [0, 93, 0], masses: [0.025, 0.02, 0.015] };

it.each([-1, 1])('keeps a different loading in direction %s only inside the propellant band', direction => {
  const impulse = 100 + direction * 6;
  for (const multiple of [0.5, 1, 1.5]) {
    expect(catalogueCurveScale('unreviewed', 100, impulse, 100, 100 + direction * 6 * multiple)).toBeUndefined();
  }
  for (const multiple of [-1, 0.49, 1.51]) {
    expect(catalogueCurveScale('unreviewed', 100, impulse, 100, 100 + direction * 6 * multiple)).toBeDefined();
  }
  expect(catalogueCurveScale('unreviewed', 100, 100 + direction * 3, 100, 100 + direction * 3)).toBeDefined();
  const [id, confirmed] = Object.entries(CONFIRMED_TOTALS)[0]!;
  const listed = confirmed!.listedNs;
  expect(catalogueCurveScale(id, listed, listed * (1 + direction * 0.06), 100, 100 + direction * 6)).toBeDefined();
});

it('retains the source curve if scaling would exceed the kernel thrust limit', () => {
  const nearLimit = { ...file, thrusts: [0, 9_900_000, 0] };
  const spec = applyCatalogueCurveChoice(nearLimit, 'fixture', 10_300_000);
  expect(spec.thrusts).toBe(nearLimit.thrusts);
  expect(spec.curveScale).toBeUndefined();
});

it('multiplies the thrust samples by the listed total divided by the file integral', () => {
  const scaled = applyCatalogueCurveChoice(file, 'fixture', 100);
  expect(scaled.curveScale).toEqual({ fileNs: 93, listedNs: 100, factor: 100 / 93 });
  expect(scaled.thrusts).toEqual(file.thrusts.map(value => value * (100 / 93)));
});

it.each(['times', 'masses'] as const)('keeps %s bit for bit', key => {
  expect(applyCatalogueCurveChoice(file, 'fixture', 100)[key]).toBe(file[key]);
});

it('reverses exactly by keeping the source samples and applies a scale at most once', () => {
  const scaled = applyCatalogueCurveChoice(file, 'fixture', 100);
  expect(applyCatalogueCurveChoice(scaled, 'fixture', 101)).toBe(scaled);
  const asFiled = applyCatalogueCurveChoice(scaled, 'fixture', 100, true);
  expect(asFiled.curveAsFiled).toBe(true);
  expect(asFiled.curveScale).toBeUndefined();
  expect(asFiled.thrusts).toBe(file.thrusts);
  expect(applyCatalogueCurveChoice(asFiled, 'fixture', 100)).toEqual(scaled);
});

it('leaves EX IDs and test-only specs alone', () => {
  expect(applyCatalogueCurveChoice(file, 'ex:fixture', 100)).toBe(file);
  expect(applyCatalogueCurveChoice(file, 'fixture', undefined)).toBe(file);
});

it.each(['eng', 'rse', 'archive'] as const)('leaves %s source thrust unchanged even with catalogue metadata', source => {
  const [definition] = parseEng('Fixture 18 70 5 0.01 0.025 Test\n0 0\n1 93\n2 0');
  const spec = exToMotorSpec({ ...definition!, source: source === 'eng' ? 'eng' : 'rse',
    ...(source === 'archive' ? { origin: 'design-file' as const } : {}) }, 5);
  expect(applyCatalogueCurveChoice(spec, 'catalogue-fixture', 100)).toBe(spec);
});

// Literals on purpose: an id or total mistyped in CONFIRMED_TOTALS has to fail here. thrustcurve.org changed the two
// propellant weights on 1 January 2027; the curves are the ones the app ships.
it.each([
  ['5f4294d20002310000000080', 'H123W', 223.6, 122],
  ['5f4294d20002310000000126', 'J570W', 973.1, 524],
] as const)('scales the shipped curve of %s (%s) to %s N·s with the new propellant weight', async (motorId, designation, totImpulseNs, propWeightG) => {
  const row = MOTOR_DB.find(m => m.motorId === motorId)!;
  expect(row.designation).toBe(designation);
  const spec: RepairedMotorSpec = await bundledOnlyFetchSpec({ ...row, totImpulseNs, propWeightG }, 10);
  const fileNs = spec.curveScale?.fileNs ?? NaN;
  expect(spec.curveScale).toEqual({ fileNs, listedNs: totImpulseNs, factor: totImpulseNs / fileNs });
  // The file is more than 3 % off and carries more propellant by about as much: unconfirmed, that is another loading.
  const filePropellantG = (spec.masses[0]! - spec.masses.at(-1)!) * 1000;
  expect(fileNs / totImpulseNs).toBeGreaterThan(1.03);
  expect(catalogueCurveScale('unreviewed', totImpulseNs, fileNs, propWeightG, filePropellantG)).toBeUndefined();
  expect(catalogueCurveScale(motorId, totImpulseNs, fileNs, propWeightG, filePropellantG)).toBeDefined();
});
