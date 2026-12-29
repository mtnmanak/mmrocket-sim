import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { curveImpulse, LARGE_CHANGE, MANY_MOTORS, publicationReview, reviewSummary } from './catalogue-limits.mjs';

const bytes = value => Buffer.from(JSON.stringify(value));
const flat = (newtons, seconds = 2) => [[0, 0], [0, newtons], [seconds, newtons]];
const motor = (n, over = {}) => ({ motorId: `m${n}`, manufacturerAbbrev: 'AeroTech', designation: `J${n}W`, diameter: 38, length: 300,
  totImpulseNs: 1000, propWeightG: 500, totalWeightG: 900, avgThrustN: 500, maxThrustN: 700, burnTimeS: 2, delays: '6,10', ...over });
const curve = (newtons, id = 'a') => ({ simfileId: id, source: 'cert', samples: flat(newtons) });
/** The verdict for a change from one catalogue to another. */
function verdict(before, after, oldCurves = {}, newCurves = oldCurves) {
  return publicationReview({ previousMotorsBytes: bytes({ motors: before }), motorsBytes: bytes({ motors: after }),
    previousCurvesBytes: bytes({ curves: oldCurves }), curvesBytes: bytes({ curves: newCurves }) });
}
const many = (count, over) => Array.from({ length: count }, (_, i) => motor(i, over));

describe('who approves a catalogue publication', () => {
  it('has the limits that the owner set on 29 December 2026', () => {
    expect([LARGE_CHANGE, MANY_MOTORS]).toEqual([0.05, 10]);
  });

  it('lets an unchanged catalogue, new motors and other text through', () => {
    expect(verdict([motor(1)], [motor(1)])).toEqual({ review: false, reasons: [], changes: [] });
    expect(verdict([motor(1)], [motor(1), motor(2)])).toMatchObject({ review: false, changes: ['AeroTech J2W is new'] });
    expect(verdict(many(30), many(30, { delays: '4,8', availability: 'OOP', updatedOn: '2026-12-29' }))).toMatchObject({ review: false, changes: [] });
  });

  it('asks when a motor disappears', () => {
    const answer = verdict([motor(1), motor(2)], [motor(1)]);
    expect(answer.review).toBe(true);
    expect(answer.changes[0]).toBe('AeroTech J2W is no longer in the catalogue');
  });

  it.each(['totImpulseNs', 'propWeightG', 'totalWeightG'])('asks above 5% in %s, in both directions, and not at 5%', (key) => {
    const base = motor(1)[key];
    for (const factor of [1.05, 0.95, 1.001]) expect(verdict([motor(1)], [motor(1, { [key]: base * factor })]).review, String(factor)).toBe(false);
    for (const factor of [1.051, 0.949, 10]) expect(verdict([motor(1)], [motor(1, { [key]: base * factor })]).review, String(factor)).toBe(true);
    // The figure is gone, null, zero or not a number.
    for (const value of [undefined, null, 0, 'x']) expect(verdict([motor(1)], [motor(1, { [key]: value })]).review, String(value)).toBe(true);
    // One that was missing and is there now is a small change.
    expect(verdict([motor(1, { [key]: null })], [motor(1)]).review).toBe(false);
  });

  it.each([['burnTimeS', 3], ['avgThrustN', 600], ['maxThrustN', 900], ['diameter', 54], ['length', 400],
    ['nozzle', { exitDiameterM: 0.02 }], ['nozzle', { throatDiameterM: 0.01 }]])('counts motors with another %s: 10 go out, 11 ask', (key, value) => {
    const change = count => many(20).map((row, i) => (i < count ? { ...row, [key]: value } : row));
    expect(verdict(many(20), change(10)).review).toBe(false);
    const answer = verdict(many(20), change(11));
    expect(answer.review).toBe(true);
    expect(answer.reasons.join()).toContain('11 motors would change in a figure that affects a flight');
  });

  it('asks when a curve that comes or goes could change the flown impulse or weight by more than 5%', () => {
    const one = [motor(1)], from = { m1: [curve(500)] }, two = { m1: [curve(500), curve(600, 'b')] };
    expect(verdict(one, one, from, { m1: [curve(520)] })).toMatchObject({ review: false, changes: [expect.stringContaining('thrust curves 1000 Ns -> 1040 Ns')] });
    expect(verdict(one, one, from, { m1: [curve(530)] }).review).toBe(true);
    expect(verdict(one, one, from, {}).review).toBe(true);
    expect(verdict(one, one, from, { m1: [curve(500), curve(800, 'b')] }).review).toBe(true);
    // One of two goes, and the app may have flown it.
    for (const left of two.m1) expect(verdict(one, one, two, { m1: [left] }).review).toBe(true);
    // The weight in the file's header flies too.
    const heavy = grams => ({ m1: [{ ...curve(500), masses: { totalWeightG: grams, propWeightG: 500 } }] });
    expect(verdict(one, one, heavy(900), heavy(930)).review).toBe(false);
    expect(verdict(one, one, heavy(900), heavy(950)).review).toBe(true);
    expect(verdict(one, one, heavy(23.9), heavy(23.900000000000002)).changes).toEqual([]);
    // A mark that changes which of two different files is preferred.
    expect(verdict(one, one, two, { m1: [two.m1[0], { ...two.m1[1], preferred: true }] }).review).toBe(true);
    // A first curve for a motor that had none is a small change; the order of the files is none.
    expect(verdict(one, one, {}, from).review).toBe(false);
    expect(verdict(one, one, two, { m1: [...two.m1].reverse() })).toEqual({ review: false, reasons: [], changes: [] });
  });

  it('asks when the live version could not be read', () => {
    const doc = { motorsBytes: bytes({ motors: [] }), curvesBytes: bytes({ curves: {} }) };
    for (const previous of [{}, { previousMotorsBytes: doc.motorsBytes }, { previousCurvesBytes: doc.curvesBytes }]) {
      expect(publicationReview({ ...doc, ...previous }).review).toBe(true);
    }
  });

  it('names the motors with old and new values, the largest first, and keeps upstream text harmless', () => {
    const before = [motor(1), motor(2, { designation: 'K1\n# <b>[x](y)' }), motor(3)];
    const answer = verdict(before, [motor(1, { burnTimeS: 2.1 }), { ...before[1], totImpulseNs: 2792.84 }, motor(3)]);
    const text = reviewSummary(answer);
    expect(text).toContain('### Your approval is needed');
    expect(answer.changes[0]).toBe('AeroTech K1?? ?b??x?(y): impulse 1000 Ns -> 2792.84 Ns');
    expect(answer.changes[1]).toBe('AeroTech J1W: burn time 2 s -> 2.1 s');
    expect(text).not.toMatch(/<b>|\]\(/);
    expect(reviewSummary(verdict(before, before))).toContain('### This goes out by itself');
    const long = reviewSummary(verdict(many(60), many(60, { burnTimeS: 3 })));
    expect(long).toContain('- and 20 more.');
  });

  it('reads the shape of the shipped catalogue', () => {
    const read = name => readFileSync(new URL(`../src/data/${name}.json`, import.meta.url));
    const motorsBytes = read('motors'), curvesBytes = read('motorCurves');
    const args = { motorsBytes, curvesBytes, previousMotorsBytes: motorsBytes, previousCurvesBytes: curvesBytes };
    expect(publicationReview(args)).toEqual({ review: false, reasons: [], changes: [] });
    // Every curve has an impulse and the weights of its header under these names, so a comparison is never one of zero with zero.
    const { curves } = JSON.parse(curvesBytes);
    for (const [id, files] of Object.entries(curves)) for (const file of files) {
      expect(curveImpulse(file), id).toBeGreaterThan(0);
      expect(Object.keys(file.masses), id).toEqual(['totalWeightG', 'propWeightG']);
    }
    const doc = JSON.parse(motorsBytes);
    doc.motors[0].totImpulseNs *= 1.2;
    expect(publicationReview({ ...args, motorsBytes: bytes(doc) }).review).toBe(true);
  });
});
