import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pickSampleFile } from '../src/services/thrustcurve.ts';
import { curveImpulse, flownFile, LARGE_CHANGE, MANY_MOTORS, publicationReview, reviewSummary } from './catalogue-limits.mjs';

const read = name => readFileSync(new URL(`../src/data/${name}.json`, import.meta.url));
const shippedRows = JSON.parse(read('motors')).motors, shippedCurves = JSON.parse(read('motorCurves')).curves;
const bytes = value => Buffer.from(JSON.stringify(value));
const motor = (n, over = {}) => ({ motorId: `m${n}`, manufacturerAbbrev: 'AeroTech', designation: `J${n}W`, diameter: 38, length: 300,
  totImpulseNs: 1000, propWeightG: 500, totalWeightG: 900, avgThrustN: 500, burnTimeS: 2, delays: '6,10', ...over });
const curve = (newtons, id = 'a', over = {}) => ({ simfileId: id, source: 'cert', format: 'RASP', digests: [`d-${id}-${newtons}`],
  masses: { totalWeightG: 900, propWeightG: 500 }, samples: [[0, newtons], [1, newtons], [2, newtons]], ...over });
/** The verdict for a change from one catalogue to another. */
function verdict(before, after, oldCurves = {}, newCurves = oldCurves) {
  return publicationReview({ previousMotorsBytes: bytes({ motors: before }), motorsBytes: bytes({ motors: after }),
    previousCurvesBytes: bytes({ curves: oldCurves }), curvesBytes: bytes({ curves: newCurves }) });
}
const lines = answer => Object.values(answer.groups).flat();
const many = (count, over) => Array.from({ length: count }, (_, i) => motor(i, over));

describe('the curve that flies is the one the app picks', () => {
  const app = (files, row) => pickSampleFile(files.map(file => ({ ...file, bundledMasses: file.masses ?? undefined,
    samples: file.samples.map(([time, thrust]) => ({ time, thrust })) })), row)?.simfileId;
  const compare = (files, row, what) => expect(flownFile(files, row)?.simfileId, `${row.designation} ${row.motorId} ${what}`).toBe(app(files, row));

  it('for every shipped motor, and with changed rows and files wherever there is a choice', () => {
    let choices = 0;
    for (const row of shippedRows) {
      const files = shippedCurves[row.motorId] ?? [];
      compare(files, row, 'as shipped');
      if (files.length < 2) continue;
      choices++;
      for (const [key, factors] of Object.entries({ burnTimeS: [0.7, 0.84, 0.9, 1.1, 1.19, 1.3], totImpulseNs: [0.95, 0.98, 1.02, 1.05], totalWeightG: [0.9, 1.1], propWeightG: [0.8, 1.05] })) {
        for (const factor of factors) compare(files, { ...row, [key]: row[key] * factor }, `${key} x ${factor}`);
        compare(files, { ...row, [key]: null }, `${key} null`);
      }
      for (const [i] of files.entries()) for (const change of [{ source: 'cert' }, { source: 'user' }, { format: 'RASP' }, { format: 'RockSim' }, { masses: null }]) {
        compare(files.map((file, k) => (k === i ? { ...file, ...change } : file)), row, `${JSON.stringify(change)} on file ${i}`);
      }
      compare([...files].reverse(), row, 'other order');
    }
    expect(choices).toBeGreaterThan(300);
  }, 60_000);
});

describe('who approves a catalogue publication', () => {
  it('has the limits that the owner set on 29 December 2026', () => {
    expect([LARGE_CHANGE, MANY_MOTORS]).toEqual([0.05, 10]);
  });

  it('lets an unchanged catalogue, new motors, nozzles, other text and rounding noise through', () => {
    expect(verdict([motor(1)], [motor(1)])).toEqual({ review: false, reasons: [], groups: { gone: [], large: [], small: [], renamed: [], shown: [], added: [] } });
    expect(verdict([motor(1)], [motor(1), motor(2)])).toMatchObject({ review: false, groups: { added: ['AeroTech J2W'] } });
    expect(lines(verdict(many(30), many(30, { availability: 'OOP', updatedOn: '2026-12-29', maxThrustN: 5 })))).toEqual([]);
    expect(lines(verdict([motor(1, { propWeightG: 13.000000000000002 })], [motor(1, { propWeightG: 13 })]))).toEqual([]);
    const nozzles = verdict(many(30), many(30, { nozzle: { exitDiameterM: 0.02 } }));
    expect(nozzles.review).toBe(false);
    expect(nozzles.groups.shown).toHaveLength(30);
  });

  it('asks when a motor disappears', () => {
    expect(verdict([motor(1), motor(2)], [motor(1)])).toMatchObject({ review: true, groups: { gone: ['AeroTech J2W'] } });
  });

  it.each(['totImpulseNs', 'propWeightG', 'totalWeightG'])('asks above 5% in %s, in both directions, and not at 5%', (key) => {
    const base = motor(1)[key];
    for (const factor of [1.05, 0.95, 1.001]) expect(verdict([motor(1)], [motor(1, { [key]: base * factor })]).review, String(factor)).toBe(false);
    for (const factor of [1.051, 0.949, 10]) expect(verdict([motor(1)], [motor(1, { [key]: base * factor })]).review, String(factor)).toBe(true);
    for (const value of [undefined, null, 0, 'x']) expect(verdict([motor(1)], [motor(1, { [key]: value })]).review, String(value)).toBe(true);
    // One that was missing and is there now is a small change.
    expect(verdict([motor(1, { [key]: null })], [motor(1)]).review).toBe(false);
  });

  it.each([['burnTimeS', 3], ['avgThrustN', 600], ['diameter', 54], ['length', 400], ['delays', 'P'], ['delayAdjustable', true]])(
    'counts motors with another %s: 10 go out, 11 ask', (key, value) => {
      const change = count => many(20).map((row, i) => (i < count ? { ...row, [key]: value } : row));
      expect(verdict(many(20), change(10))).toMatchObject({ review: false, groups: { small: { length: 10 } } });
      const answer = verdict(many(20), change(11));
      expect(answer.review).toBe(true);
      expect(answer.reasons.join()).toContain('11 motors would change in a figure that affects a flight');
    });

  it.each([
    ['designation', 'designation', 'J1W', 'j1w'],
    ['commonName', 'common name', 'White Lightning', 'White  Lightning'],
    ['manufacturerAbbrev', 'manufacturer abbreviation', 'AeroTech', 'AT'],
    ['propInfo', 'propellant description', '', 'White Lightning'],
    ['propInfo', 'propellant description', 'White Lightning', null],
  ])('lists a change of %s (%s) from %j to %j in the summary', (key, name, old, next) => {
    const answer = verdict([motor(1, { [key]: old })], [motor(1, { [key]: next })]);
    expect(answer.review).toBe(false);
    expect(answer.groups.renamed).toHaveLength(1);
    const summary = reviewSummary(answer);
    expect(summary).toContain('#### Changes to motor names or propellant descriptions: 1');
    expect(summary).toContain(`${name} "${old || 'none'}" -> "${next || 'none'}"`);
    expect(answer.groups.small).toEqual([]);
    expect(answer.groups.shown).toEqual([]);
  });

  it('an empty value that is stored another way is no change', () => {
    const answer = verdict([motor(1, { propInfo: '', commonName: null })], [motor(1, { propInfo: null, commonName: undefined })]);
    expect(answer.groups.renamed).toEqual([]);
  });

  it('counts motors with renamed fields once each: 10 go out, 11 ask', () => {
    const renamed = { designation: 'New', commonName: 'Also new', manufacturerAbbrev: 'AT', propInfo: 'White Lightning' };
    const ten = verdict(many(10), many(10, renamed));
    expect(ten.review).toBe(false);
    expect(ten.groups.renamed).toHaveLength(10);
    expect(ten.groups.renamed[0]).toContain('designation "J0W" -> "New"; common name "none" -> "Also new"');
    const eleven = verdict(many(11), many(11, renamed));
    expect(eleven.review).toBe(true);
    expect(eleven.groups.renamed).toHaveLength(11);
    expect(eleven.reasons).toEqual([expect.stringContaining('11 motors would change in designation, common name, manufacturer abbreviation or propellant description')]);
  });

  it('keeps six renames and six small impulse changes below their separate limits', () => {
    const before = many(12);
    const after = before.map((row, i) => i < 6 ? { ...row, commonName: 'New' } : { ...row, totImpulseNs: 1010 });
    const answer = verdict(before, after);
    expect(answer.review).toBe(false);
    expect(answer.groups.renamed).toHaveLength(6);
    expect(answer.groups.small).toHaveLength(6);
  });

  it('lists a motor with a rename and a large impulse change in both groups', () => {
    const answer = verdict([motor(1)], [motor(1, { designation: 'New', totImpulseNs: 1100 })]);
    expect(answer.review).toBe(true);
    expect(answer.reasons).toEqual([expect.stringContaining('1 motor would change in impulse')]);
    expect(answer.groups.renamed).toEqual(['AeroTech New: designation "J1W" -> "New"']);
    expect(answer.groups.large).toEqual(['AeroTech New: impulse 1000 Ns -> 1100 Ns']);
  });

  it('sanitizes both names and the motor label before printing the rename', () => {
    const answer = verdict([motor(1, { designation: '<b>old</b>' })], [motor(1, { designation: 'New\n# heading @owner' })]);
    const summary = reviewSummary(answer);
    expect(summary).toContain('- AeroTech New?? heading ?owner: designation "?b?old?/b?" -> "New?? heading ?owner"');
    expect(summary).not.toMatch(/<b>|\n# heading|@owner/);
  });

  it('includes every rename in the summary even beyond the usual line limit', () => {
    const answer = verdict(many(31), many(31, { commonName: 'New' }));
    const summary = reviewSummary(answer);
    expect(summary).toContain('#### Changes to motor names or propellant descriptions: 31');
    expect(summary).toContain('- AeroTech J30W: common name "none" -> "New"');
    expect(summary).not.toContain('and 1 more');
  });

  it('ignores availability on its own even when more than ten motors change', () => {
    const answer = verdict(many(11), many(11, { availability: 'OOP' }));
    expect(answer.review).toBe(false);
    expect(lines(answer)).toEqual([]);
  });

  it('asks when the curve that flies moves by more than 5% in impulse or weight, or is lost', () => {
    const one = [motor(1)], from = { m1: [curve(500)] };
    const small = verdict(one, one, from, { m1: [curve(520)] });
    expect(small.review).toBe(false);
    expect(small.groups.small[0]).toContain('the selected file has (impulse / propellant / weight) 1000 Ns / 500 g / 900 g -> 1040 Ns / 500 g / 900 g');
    for (const files of [[curve(530)], [], [curve(500, 'a', { masses: { totalWeightG: 960, propWeightG: 500 } })]]) expect(verdict(one, one, from, { m1: files }).review).toBe(true);
    // Without header weights the row's fly, and the row can state others.
    const light = [motor(1, { totalWeightG: 700 })];
    expect(verdict(light, light, from, { m1: [curve(500, 'a', { masses: null })] }).review).toBe(true);
    const near = [motor(1, { totalWeightG: 910 })];
    expect(verdict(near, near, from, { m1: [curve(500, 'a', { masses: null })] }).review).toBe(false);
    // Another shape with the same impulse is counted and named.
    const peaky = { m1: [curve(500, 'a', { samples: [[0, 1000], [0.5, 500], [1, 250], [2, 500]] })] };
    const same = { m1: [{ ...peaky.m1[0], samples: [[0, curveImpulse(peaky.m1[0]) / 2], [2, curveImpulse(peaky.m1[0]) / 2]] }] };
    expect(verdict(one, one, peaky, same)).toMatchObject({ review: false, groups: { small: [expect.stringContaining('another shape of the thrust curve, peak 1000 N ->')] } });
    // The app adds a ramp from zero to a curve that starts later.
    const late = start => ({ m1: [curve(500, 'a', { samples: [[start, 1000], [start + 1, 1000]] })] });
    expect(curveImpulse(late(0.3).m1[0])).toBeCloseTo(1150, 6);
    expect(verdict(one, one, late(0.1), late(0.3)).review).toBe(true);
    // A first curve, the order of the files and a file that never flies.
    expect(verdict(one, one, {}, from)).toMatchObject({ review: false, groups: { small: [expect.stringContaining('first thrust curve')] } });
    const two = { m1: [curve(500), curve(800, 'b', { source: 'user', digests: [] })] };
    expect(lines(verdict(one, one, two, { m1: [...two.m1].reverse() }))).toEqual([]);
    expect(lines(verdict(one, one, from, two))).toEqual([]);
  });

  it('leaves out files that the app would not fly', () => {
    const one = [motor(1)], good = curve(500), broken = [curve(900, 'b', { samples: [[0, 900]] }), curve(900, 'c', { samples: [[0, 900], [1, null], [2, 900]] })];
    expect(flownFile([...broken, good], one[0])).toBe(good);
    expect(flownFile(broken, one[0])).toBeNull();
  });

  it('asks when a small change of the row makes the app fly another file', () => {
    // AeroTech J125W: +4% listed impulse, and the selected file has 1115 g instead of 1288 g.
    const row = shippedRows.find(m => m.manufacturerAbbrev === 'AeroTech' && m.commonName === 'J125');
    const files = shippedCurves[row.motorId], next = { ...row, totImpulseNs: row.totImpulseNs * 1.04 };
    expect(flownFile(files, next).simfileId).not.toBe(flownFile(files, row).simfileId);
    const answer = verdict([row], [next], { [row.motorId]: files });
    expect(answer.review).toBe(true);
    expect(answer.groups.large[0]).toContain('the selected file has');
  });

  it('asks when a saved design names a removed curve and would now fly another by more than 5%', () => {
    const one = [motor(1)], other = curve(800, 'b', { source: 'user' });
    const answer = verdict(one, one, { m1: [curve(500), other] }, { m1: [curve(500)] });
    expect(answer.review).toBe(true);
    expect(answer.groups.large[0]).toContain('a saved design that names a removed curve flies 1600 Ns');
  });

  it('asks when the live version could not be read, or there is none', () => {
    const doc = { motorsBytes: bytes({ motors: [] }), curvesBytes: bytes({ curves: {} }) };
    for (const previous of [{}, { previousCurvesBytes: doc.curvesBytes }]) {
      const answer = publicationReview({ ...doc, ...previous });
      expect(answer.review).toBe(true);
      expect(reviewSummary(answer)).toContain('nothing could be compared');
    }
  });

  it('asks when the earlier curves are unreadable and lists renames from the available motor rows', () => {
    const answer = publicationReview({ previousMotorsBytes: bytes({ motors: [motor(1)] }),
      motorsBytes: bytes({ motors: [motor(1, { designation: 'New' })] }), curvesBytes: bytes({ curves: { m1: [curve(500)] } }) });
    expect(answer.review).toBe(true);
    expect(answer.reasons).toEqual(['The earlier curves could not be read, so they could not be compared.']);
    expect(answer.groups.renamed).toEqual(['AeroTech New: designation "J1W" -> "New"']);
    expect(answer.groups.small).toEqual([]);
  });

  it('names the motors with old and new values, the largest change first, and keeps upstream text harmless', () => {
    const before = [...many(59), motor(99, { designation: 'K1\n# <b>[x](y)' })];
    const after = [...many(59, { totImpulseNs: 1060 }), { ...before[59], totImpulseNs: 10_000 }];
    const answer = verdict(before, after), text = reviewSummary(answer);
    expect(text).toContain('### Your approval is needed');
    expect(answer.groups.large[0]).toBe('AeroTech K1?? ?b??x?(y): impulse 1000 Ns -> 10000 Ns');
    expect(text).toContain(answer.groups.large[0]);
    expect(text).toContain('- and 30 more');
    expect(text).not.toMatch(/<b>|\]\(/);
    expect(reviewSummary(verdict(before, before))).toContain('### This goes out by itself');
    // Every reason has its own group, so a long one hides no other.
    const both = reviewSummary(verdict([...many(40), motor(50)], [motor(50, { totalWeightG: 1800 })]));
    expect(both).toContain('Motors that disappear: 40');
    expect(both).toContain('AeroTech J50W: total weight 900 g -> 1800 g');
    expect(reviewSummary(verdict([motor(1)], [motor(1, { delays: 'x'.repeat(500) })])).length).toBeLessThan(400);
  });
});
