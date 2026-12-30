import { describe, expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import {
  angleGap, betweenFinAnglesAmong, betweenFinAnglesOn, finAnglesAmong, finAnglesOn,
  finSnapAngles, frameContaining, IN_LINE_TOLERANCE, nearestAngle, railInterferenceFindings, railInterferenceWarnings, reducePi,
  wakeShadowWarnings, WAKE_REACH_HEIGHTS,
} from './mountAngle.js';
import { defaultParams } from './schema.js';
import { absoluteStations, offsetForStart, startFromPosition } from './position.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { formatWarningText, staticWarningTier } from '../services/simWarnings.js';

const D = (deg: number) => (deg * Math.PI) / 180;
const asDeg = (rad: number) => Math.round(((reducePi(rad) * 180) / Math.PI) * 1e6) / 1e6;

const body = (kids: Record<string, unknown>[]): ComponentNode => ({
  type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.027, thickness: 0.001,
  children: kids,
} as unknown as ComponentNode);

const tree = (kids: Record<string, unknown>[]): RocketTree => ({
  name: 'T', components: [{ type: 'stage', id: 's1', children: [body(kids)] }],
} as unknown as RocketTree);

it.each(['freeformfinset', 'trapezoidfinset'])('snaps non-exact aligned %s angles to compact zero degrees', type => {
  const t = tree([{ type, id: 'f', finCount: 3, rootChord: 0.05, height: 0.04, rotation: D(30), crossSection: 'airfoil' },
    { type: 'railbutton', id: 'r', angleOffset: D(150) }]);
  expect(railInterferenceWarnings(t).join(' ')).toContain('(0° apart)');
  expect(railInterferenceWarnings(t).join(' ')).not.toContain('rad');
});

const FINS3 = { type: 'trapezoidfinset', id: 'f1', finCount: 3, rootChord: 0.05, height: 0.04 };

it('formats every rail interference angle in preferred radians', () => {
  const t = tree([{ ...FINS3, rotation: D(90) },
    { type: 'railbutton', id: 'r1', angleOffset: D(90) },
    { type: 'railbutton', id: 'r2', angleOffset: D(30) },
    { type: 'launchlug', id: 'lug', outerRadius: 0.003, angleOffset: D(95) }]);
  const messages = railInterferenceWarnings(t, { ...INITIAL_UNITS, angle: 'rad' }).join(' ');
  expect.soft(messages).toContain('at 1.571 rad');
  expect.soft(messages).toContain('(0 rad apart)');
  expect.soft(messages).toContain('(0.087 rad apart)');
  expect.soft(messages).toContain('(1.571 rad and 0.524 rad)');
  expect.soft(messages).not.toContain('°');
});

describe('zero-size parts have no clock-angle obstruction', () => {
  it.each(['rounded', 'airfoil'].flatMap(section => ['snap', 'rail', 'wake'].map(check => [section, check] as const)))(
    'resolves both automatic transition ends for seated %s fins in %s checks', (crossSection, check) => {
    const fin: ComponentNode = { type: 'freeformfinset', id: 'fin', crossSection, finCount: 1,
      points: [[0, 0], [0.05, 0], [0.1, 0]], position: { method: 'top', offset: 0.1 } };
    const tail: ComponentNode = { type: 'transition', length: 0.2, shape: 'conical', children: [fin,
      { type: 'fairing', id: 'cam-auto', height: 0.02, width: 0.02, length: 0.04,
        position: { method: 'top', offset: 0 } }] };
    // The seated outline reaches 20 mm, so it can foul a button on the narrow tube.
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', length: 0.3, outerRadius: 0.03 }, tail,
      { type: 'bodytube', length: 0.1, outerRadius: 0.01,
        children: [{ type: 'railbutton', id: 'rail', angleOffset: 0 }] },
    ] }] };
    if (check === 'snap') expect(finAnglesAmong(frameContaining(t, 'rail')!)).toHaveLength(1);
    if (check === 'rail') expect(railInterferenceFindings(t).some(f => f.parts.some(p => p.id === 'fin'))).toBe(true);
    if (check === 'wake') expect(wakeShadowWarnings(t)).toHaveLength(1);
  });
  it.each(['rounded', 'airfoil'])('keeps the seated %s fin on a boat tail in snap, rail and wake checks', crossSection => {
    const fin: ComponentNode = { type: 'freeformfinset', id: 'fin', crossSection, finCount: 1,
      points: [[0, 0], [0.05, 0], [0.1, 0]], position: { method: 'top', offset: 0.1 } };
    const host: ComponentNode = { type: 'transition', id: 'tail', length: 0.2,
      foreRadius: 0.03, aftRadius: 0.01, shape: 'conical', children: [fin,
        { type: 'fairing', id: 'cam', height: 0.02, width: 0.02, length: 0.04,
          position: { method: 'top', offset: 0 } }] };
    const t: RocketTree = { components: [{ type: 'stage', children: [host,
      { type: 'bodytube', length: 0.1, outerRadius: 0.01,
        children: [{ type: 'railbutton', id: 'rail', angleOffset: 0 }] },
    ] }] };
    expect(finAnglesAmong(frameContaining(t, 'rail')!)).toHaveLength(1);
    expect(railInterferenceWarnings(t).join(' ')).toContain('fin');
    expect(wakeShadowWarnings(t)).toHaveLength(1);
  });
  it('safely ignores malformed freeform rows in snap and warning paths', () => {
    const fin = { type: 'freeformfinset', id: 'bad', points: [[0, 0], null, [0.05, 0]] } as ComponentNode;
    expect(finAnglesAmong([fin])).toEqual([]);
    expect(railInterferenceWarnings(tree([fin, { type: 'railbutton', id: 'rail' }]))).toEqual([]);
    expect(wakeShadowWarnings(tree([fin]))).toEqual([]);
  });
  it.each([0, undefined])('excludes a tube fin with inherited or explicit zero wall %s', thickness => {
    const t = tree([{ type: 'tubefinset', id: 'tf', thickness }, { type: 'railbutton', id: 'rail', angleOffset: 0 }]);
    t.components[0]!.children![0]!['thickness'] = 0;
    expect(finAnglesAmong(frameContaining(t, 'rail')!)).toEqual([]);
    expect(railInterferenceWarnings(t)).toEqual([]);
  });
  it('excludes automatic tube fins on a zero-radius body', () => {
    const t = tree([{ type: 'tubefinset', id: 'tf' }, { type: 'railbutton', id: 'rail' }]);
    t.components[0]!.children![0]!['outerRadius'] = 0;
    expect(finAnglesAmong(frameContaining(t, 'rail')!)).toEqual([]);
  });
  it.each([
    { type: 'railbutton', outerDiameter: 0 }, { type: 'railbutton', totalHeight: 0 },
    { type: 'launchlug', length: 0 }, { type: 'fairing', length: 0 },
    { type: 'protuberance', length: 0 },
  ])('ignores collapsed $type in both rail and wake checks', part => {
    const t = tree([{ height: 0.1, width: 0.02, outerRadius: 0.003, ...part,
      id: 'gone', name: 'Collapsed', angleOffset: 0 }, { ...FINS3, position: { method: 'top', offset: 0.2 } },
      { type: 'railbutton', id: 'rail', angleOffset: 0 }]);
    expect(railInterferenceFindings(t).flatMap(f => f.parts.map(p => p.id))).not.toContain('gone');
    expect(wakeShadowWarnings(t)).toEqual([]);
  });
  it('checks zero-count bumps as one bump, like flight inputs and drawings', () => {
    const parts = [{ type: 'protuberance', id: 'bump', length: 0.05, height: 0.1,
      width: 0.02, count: 0, angleOffset: 0 },
      { ...FINS3, position: { method: 'top', offset: 0.2 } },
      { type: 'railbutton', id: 'rail', angleOffset: 0 }];
    const t = tree(parts);
    const one = tree(parts.map(p => p.id === 'bump' ? { ...p, count: 1 } : p));
    expect(railInterferenceFindings(t)).toEqual(railInterferenceFindings(one));
    expect(wakeShadowWarnings(t)).toEqual(wakeShadowWarnings(one));
  });
  it.each(['rounded', 'airfoil'])('ignores zero-area %s freeform fins', crossSection => {
    expect(finAnglesAmong([{ type: 'freeformfinset', crossSection, points: [[0, 0], [0.05, 0], [0.1, 0]] }])).toEqual([]);
    expect(finAnglesAmong([{ ...FINS3, rootChord: 0, tipChord: 0 } as ComponentNode])).toEqual([]);
  });
  it.each(['square', 'rounded', 'airfoil'])('%s freeform fins with a real outline keep their snap targets', (crossSection) => {
    const fin = { type: 'freeformfinset', id: 'fin', crossSection,
      points: [[0, 0], [0.02, 0.03], [0.06, 0]], finCount: 3 } as ComponentNode;
    expect(finAnglesAmong([fin])).toHaveLength(3);
    expect(railInterferenceWarnings(tree([fin, { type: 'railbutton', id: 'rail', angleOffset: 0 }]))).toHaveLength(1);
  });
  it.each([
    { type: 'tubefinset', outerRadius: 0 },
    { type: 'tubefinset', length: 0 }, { type: 'tubefinset', thickness: 0 },
    { ...FINS3, thickness: 0 },
    ...['rounded', 'airfoil'].map(crossSection => ({ type: 'freeformfinset', crossSection, thickness: 0,
      points: [[0, 0], [0.02, 0.03], [0.06, 0]] })),
    { ...FINS3, height: 0 },
    { type: 'ellipticalfinset', height: 0 },
    { type: 'ellipticalfinset', rootChord: 0 },
    ...['square', 'rounded', 'airfoil'].map(crossSection => ({ type: 'freeformfinset', crossSection, points: [] })),
  ])('omits zero-size $type snap targets and rail/wake warnings', (fin) => {
    expect(finAnglesAmong([fin as ComponentNode])).toEqual([]);
    expect(betweenFinAnglesAmong([fin as ComponentNode])).toEqual([]);
    const t = tree([{ ...fin, id: 'fin', position: { method: 'top', offset: 0.15 } },
      { type: 'railbutton', angleOffset: 0, id: 'rail' },
      { type: 'fairing', id: 'cam', height: 0.02, width: 0.02, length: 0.04,
        position: { method: 'top', offset: 0 } }]);
    expect(railInterferenceWarnings(t).filter(w => w.includes('fin'))).toEqual([]);
    expect(wakeShadowWarnings(t)).toEqual([]);
  });
  it.each([
    { type: 'fairing', height: 0 }, { type: 'fairing', width: 0 },
    { type: 'protuberance', height: 0 }, { type: 'protuberance', width: 0 },
    { type: 'launchlug', outerRadius: 0 },
  ])('omits zero-size $type from rail warnings', (part) => {
    expect(railInterferenceWarnings(tree([{ ...part, id: 'part', angleOffset: 0 },
      { type: 'railbutton', id: 'rail', angleOffset: 0 }]))).toEqual([]);
  });
});

it('bounds wake warnings and explicitly reports an incomplete check', () => {
  const kids = Array.from({ length: 101 }, (_, i) => ({ type: 'fairing', id: `cam${i}`, name: `Cam ${i}`,
    length: 0.02, height: 0.1, width: 0.02, position: { method: 'top', offset: 0 } }));
  const fins = Array.from({ length: 101 }, (_, i) => ({ ...FINS3, id: `fin${i}`, name: `Fin ${i}`,
    finCount: 1, position: { method: 'top', offset: 0.1 } }));
  const warnings = wakeShadowWarnings(tree([...kids, ...fins]));
  expect(warnings.length).toBeLessThanOrEqual(1001);
  expect(warnings.join(' ').length).toBeLessThan(1024 * 1024);
  expect(warnings.at(-1)).toMatch(/not all.*wake|wake.*incomplete/i);
  expect(staticWarningTier(warnings.at(-1)!)).toBe('caution');
});

describe('where the fins are', () => {
  it('places N fins evenly from the set rotation — the kernel formula', () => {
    expect(finAnglesOn(body([FINS3])).map(asDeg).sort((a, b) => a - b))
      .toEqual([-120, 0, 120]);
    expect(finAnglesOn(body([{ ...FINS3, finCount: 4, rotation: D(45) }])).map(asDeg).sort((a, b) => a - b))
      .toEqual([-135, -45, 45, 135]);
  });

  it('puts "between" exactly midway, which for 3 fins is 60 degrees off each', () => {
    const between = betweenFinAnglesOn(body([FINS3])).map(asDeg).sort((a, b) => a - b);
    expect(between).toEqual([-180, -60, 60]);
    // Every midpoint is the same distance from its two neighbours.
    for (const b of betweenFinAnglesOn(body([FINS3]))) {
      const gaps = finAnglesOn(body([FINS3])).map((f) => angleGap(f, b)).sort((x, y) => x - y);
      expect(gaps[0]).toBeCloseTo(gaps[1]!, 12);
    }
  });

  it('has no answer when the parent carries no fins', () => {
    expect(finAnglesOn(body([{ type: 'railbutton', id: 'r1' }]))).toHaveLength(0);
    expect(nearestAngle([], 0)).toBeNull();
  });

  it('snaps to the NEAREST target, not the first one', () => {
    const fins = finAnglesOn(body([FINS3]));
    expect(asDeg(nearestAngle(fins, D(100))!)).toBe(120);
    expect(asDeg(nearestAngle(fins, D(-100))!)).toBe(-120);
    // From 179 the fin at 120 is 59 away and the one at -120 is 61 — near the
    // boundary, but 120 wins. The point is that it does NOT pick 0 (179 away).
    expect(asDeg(nearestAngle(fins, D(179))!)).toBe(120);
    expect(asDeg(nearestAngle(betweenFinAnglesOn(body([FINS3])), D(50))!)).toBe(60);

    // The real wrap case: a 4-fin set has a fin at 180, and from -175 the
    // short way round is 5 degrees. Comparing raw numbers instead of the
    // reduced difference would make that look like 355 and pick -90.
    const four = finAnglesOn(body([{ ...FINS3, finCount: 4 }]));
    expect(Math.abs(asDeg(nearestAngle(four, D(-175))!))).toBe(180);
  });

  it('reads a tube fin set as 6 fins, its own default', () => {
    expect(finAnglesOn(body([{ type: 'tubefinset', id: 't1' }]))).toHaveLength(6);
  });
});

describe('rail interference', () => {
  const warn = (kids: Record<string, unknown>[]) => railInterferenceWarnings(tree(kids));

  it.each(['podset', 'parallelstage'].flatMap(type => ['coaxial', 'free'].map(radiusMethod => ({ type, radiusMethod }))))(
    'ignores the rail-line clock angle of a centerline $radiusMethod $type', ({ type, radiusMethod }) => {
    const assembly = { type, id: 'assembly', radiusMethod, radiusOffset: radiusMethod === 'coaxial' ? 0.01 : 0,
      children: [{ type: 'bodytube', length: 0.2, outerRadius: 0.02 }] };
    const button = { type: 'railbutton', id: 'rail', angleOffset: 0 };
    expect(warn([button, assembly])).toEqual([]);
    expect(warn([button, { ...assembly, radiusMethod: 'free', radiusOffset: 0.05 }])).toHaveLength(1);
  });

  it('treats cancelling relative offsets as centerline placement', () => {
    const t = tree([
      { type: 'railbutton', id: 'rail', angleOffset: 0 },
      { type: 'podset', id: 'pod', radiusMethod: 'relative', radiusOffset: -0.05,
        children: [{ type: 'bodytube', length: 0.2, outerRadius: 0.02 }] },
    ]);
    t.components[0]!.children![0]!['outerRadius'] = 0.03;
    expect(railInterferenceFindings(t)).toEqual([]);
  });

  it('checks coaxial pod fins in the parent rail frame', () => {
    const button = { type: 'railbutton', id: 'rail', angleOffset: 0 };
    const can = { type: 'bodytube', length: 0.2, outerRadius: 0.027, children: [FINS3] };
    const pod = { type: 'podset', id: 'pod', radiusMethod: 'coaxial', instanceCount: 1, children: [can] };
    const findings = railInterferenceFindings(tree([button, pod]));
    expect(findings.map(f => f.parts.map(p => p.id))).toEqual([['rail', FINS3.id]]);
    expect(warn([button, { ...pod, angleOffset: D(60) }])).toEqual([]);
    expect(warn([button, { ...pod, angleOffset: D(60), instanceCount: 2 }])).toHaveLength(1);
    expect(warn([button, { ...pod, children: [{ ...can, outerRadius: 0.01 }] }])).toHaveLength(1);
    expect(warn([button, { ...pod, children: [{ ...can, outerRadius: 0.01,
      children: [{ ...FINS3, height: 0.01 }] }] }])).toEqual([]);
  });

  it.each(['rounded', 'airfoil'])('uses the mounted outline of a %s freeform fin on a taper', crossSection => {
    const button = { type: 'railbutton', id: 'rail', angleOffset: 0 };
    const warningsAtTipHeight = (height: number) => warn([button, {
      type: 'podset', id: 'pod', radiusMethod: 'coaxial', instanceCount: 1, children: [{
        type: 'transition', length: 0.2, shape: 'conical', foreRadius: 0.01, aftRadius: 0.04,
        children: [{ type: 'freeformfinset', id: 'fin', finCount: 1, crossSection,
          position: { method: 'top', offset: 0.03 }, points: [[0, 0], [0.015, height], [0.03, 0]] }],
      }],
    }]);
    // The leading root radius is 14.5 mm. A 6 mm tip falls short of the 27 mm rail line.
    expect(warningsAtTipHeight(0.006)).toEqual([]);
    expect(warningsAtTipHeight(0.014)).toHaveLength(1);
  });

  it.each(['trapezoidfinset', 'ellipticalfinset', 'freeformfinset'].flatMap(type =>
    ['rounded', 'airfoil'].map(crossSection => ({ type, crossSection }))))(
    'checks the outline reach of a $crossSection $type on a cylindrical can', ({ type, crossSection }) => {
    const button = { type: 'railbutton', id: 'rail', angleOffset: 0 };
    const warningsAtTipHeight = (height: number) => warn([button, {
      type: 'podset', id: 'pod', radiusMethod: 'free', radiusOffset: 0, children: [{
        type: 'bodytube', length: 0.2, outerRadius: 0.01, children: [{
          ...FINS3, type, crossSection, height: type === 'freeformfinset' ? 0.04 : height,
          points: [[0, 0], [0.025, height], [0.05, 0]],
        }],
      }],
    }]);
    expect(warningsAtTipHeight(0.016)).toEqual([]);
    expect(warningsAtTipHeight(0.018)).toHaveLength(1);
  });

  it('checks a centered pod button against the parent button and fins', () => {
    const pod = { type: 'podset', id: 'pod', radiusMethod: 'coaxial', instanceCount: 1, angleOffset: D(90),
      children: [{ type: 'bodytube', length: 0.2, outerRadius: 0.027,
        children: [{ type: 'railbutton', id: 'podRail', angleOffset: 0 }] }] };
    const findings = railInterferenceFindings(tree([
      { type: 'railbutton', id: 'rail', angleOffset: 0 },
      { ...FINS3, rotation: D(90) }, pod,
    ]));
    expect(findings.map(f => f.parts.map(p => p.id))).toEqual([
      ['podRail', FINS3.id], ['rail', 'podRail'],
    ]);
  });

  it('never offers a centered pod its own fins as snap targets', () => {
    const pod = { type: 'podset', id: 'pod', radiusMethod: 'coaxial', instanceCount: 1, angleOffset: D(60),
      children: [{ type: 'bodytube', length: 0.2, outerRadius: 0.027,
        children: [{ ...FINS3, id: 'podFins', finCount: 4, rotation: 0 }] }] };
    // Core fins at 0/120/240: the pod's own fins (60/150/240/330 as it sits) must not count.
    const snap = finSnapAngles(tree([{ ...FINS3, rotation: 0 }, pod]), 'pod', D(50));
    expect(snap && asDeg(snap.inline)).toBe(0);
    expect(snap && asDeg(snap.between!)).toBe(60);
    // A finless core leaves the pod nothing to snap to, rather than its own fins.
    expect(finSnapAngles(tree([pod]), 'pod', D(50))).toBeNull();
    // Another part in the shared frame still snaps to the pod's fins.
    const withRail = tree([{ type: 'railbutton', id: 'rail', angleOffset: D(10) }, pod]);
    expect(asDeg(finSnapAngles(withRail, 'rail', D(10))!.inline)).toBe(-30); // the pod fin at 330°
  });

  it.each(['launchlug', 'fairing'])('checks a centered pod %s against the parent button', type => {
    const pod = { type: 'podset', id: 'pod', radiusMethod: 'coaxial', instanceCount: 1, angleOffset: D(90),
      children: [{ type: 'bodytube', length: 0.2, outerRadius: 0.027,
        children: [{ type, id: 'surface', angleOffset: D(-90) }] }] };
    const findings = railInterferenceFindings(tree([{ type: 'railbutton', id: 'rail', angleOffset: 0 }, pod]));
    expect(findings.map(f => f.parts.map(p => p.id))).toEqual([['rail', 'surface']]);
  });

  it.each(['railguide', 'launchshoe'])('ignores a RASAero %s with synthetic placement but keeps the fin conflict', rasaeroHardware => {
    const bump = { type: 'protuberance', id: 'bump', name: 'Imported hardware', length: 0.02, width: 0.02, height: 0.02,
      position: { method: 'middle', offset: 0 } };
    const button = { type: 'railbutton', id: 'rail', angleOffset: 0 };
    expect(railInterferenceFindings(tree([button, FINS3, { ...bump, rasaeroHardware }]))
      .flatMap(finding => finding.parts.map(part => part.id))).toEqual(['rail', FINS3.id]);
    expect(warn([button, FINS3, bump])).toHaveLength(2);
    expect(warn([button, FINS3, { ...bump, rasaeroHardware, angleOffset: 0 }])).toHaveLength(2);
    expect(warn([button, FINS3, { ...bump, rasaeroHardware,
      position: { method: 'top', offset: 0.1 } }])).toHaveLength(1);
  });

  it('E3 bounds rail findings and discloses omitted checks', () => {
    const kids = Array.from({ length: 100 }, (_, i) => [
      { type: 'railbutton', id: `r${i}`, name: `Button ${i}`, angleOffset: 0 },
      { ...FINS3, id: `f${i}`, name: `Fins ${i}`, finCount: 1 },
    ]).flat();
    const findings = railInterferenceFindings(tree(kids));
    expect(findings.length).toBeLessThanOrEqual(1001);
    expect(findings.at(-1)?.text).toMatch(/not all.*checked|more.*findings/i);
    expect(staticWarningTier(findings.at(-1)!.text)).toBe('caution');
    expect(formatWarningText(findings.at(-1)!.text)).toMatch(/foul.*rail/i);
  });

  it('E3 budgets long part names before constructing rail messages', () => {
    const kids = Array.from({ length: 20 }, (_, i) => [
      { type: 'railbutton', id: `r${i}`, name: `Button ${i}${'x'.repeat(2048)}`, angleOffset: 0 },
      { ...FINS3, id: `f${i}`, name: `Fins ${i}${'x'.repeat(2048)}`, finCount: 1 },
    ]).flat();
    const findings = railInterferenceFindings(tree(kids));
    expect(findings.reduce((n, f) => n + f.text.length, 0)).toBeLessThanOrEqual(1024 * 1024);
    expect(findings.at(-1)?.text).toMatch(/not all.*checked/i);
  });

  it('flags a rail button sitting on a fin line', () => {
    const w = warn([FINS3, { type: 'railbutton', id: 'r1', name: 'Button', angleOffset: 0 }]);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('in line with a fin');
    expect(w[0]).toContain('fouls it');
  });

  it('names the parts each finding is about, by id, so Design can select them (D7 §5, R08)', () => {
    const f = railInterferenceFindings(tree([FINS3, { type: 'railbutton', id: 'r1', name: 'Button', angleOffset: 0 }]));
    expect(f).toHaveLength(1);
    expect(f[0]!.type).toBe('rail-fin-inline');
    expect(f[0]!.parts.map((p) => p.id)).toEqual(['r1', FINS3.id]);
    expect(f[0]!.parts[0]!.name).toBe('Button');
    const two = railInterferenceFindings(tree([
      { type: 'railbutton', id: 'r1', angleOffset: D(180) }, { type: 'railbutton', id: 'r2', angleOffset: D(90) },
    ]));
    expect(two.find((x) => x.type === 'rail-buttons-misaligned')?.parts.map((p) => p.id)).toEqual(['r1', 'r2']);
    // The sentence list is exactly the findings' texts.
    expect(railInterferenceWarnings(tree([FINS3, { type: 'railbutton', id: 'r1', name: 'Button', angleOffset: 0 }])))
      .toEqual(f.map((x) => x.text));
  });

  it('says nothing when the button is between the fins — the correct build', () => {
    expect(warn([FINS3, { type: 'railbutton', id: 'r1', angleOffset: D(60) }])).toHaveLength(0);
  });

  it('flags NEAR misses too, and names the actual separation', () => {
    const w = warn([FINS3, { type: 'railbutton', id: 'r1', angleOffset: D(6) }]);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('6°');
    // …but not a deliberate offset well clear of the fin.
    expect(warn([FINS3, { type: 'railbutton', id: 'r1', angleOffset: D(25) }])).toHaveLength(0);
  });

  it('flags a camera shroud or lug sharing the rail line', () => {
    const w = warn([
      { type: 'railbutton', id: 'r1', name: 'Button', angleOffset: D(180) },
      { type: 'fairing', id: 'sh', name: 'GoPro', angleOffset: D(180) },
    ]);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('GoPro');
  });

  it('flags two rail buttons that disagree, and accepts two that agree', () => {
    const disagree = warn([
      { type: 'railbutton', id: 'r1', angleOffset: D(180) },
      { type: 'railbutton', id: 'r2', angleOffset: D(90) },
    ]);
    expect(disagree.some((s) => s.includes('different angles'))).toBe(true);

    expect(warn([
      { type: 'railbutton', id: 'r1', angleOffset: D(180) },
      { type: 'railbutton', id: 'r2', angleOffset: D(180) },
    ])).toHaveLength(0);
  });

  it('says each thing once, however many buttons raise it', () => {
    const w = warn([
      FINS3,
      { type: 'railbutton', id: 'r1', angleOffset: 0 },
      { type: 'railbutton', id: 'r2', angleOffset: 0 },
    ]);
    expect(w).toHaveLength(1);
  });

  /**
   * v0.104 — assemblies are surface parts too, and the largest ones there are.
   *
   * `collectFrame` has always pushed a podset/parallelstage NODE into the
   * frame's members (its `angleOffset` is a clock angle in the PARENT's frame),
   * but the classifier tested railbutton → isFinSet → SURFACE and an assembly
   * matched none of the three, so it was silently dropped. The fixture below is
   * built from the app's OWN defaults, which is what makes it the case that
   * matters: `defaultParams('parallelstage')` is instanceCount 2 / angleOffset
   * 0 and `defaultParams('railbutton')` is angleOffset π, so a booster added
   * with two clicks puts its second strap-on exactly on the rail line for the
   * full length of the airframe — and the same function warned about a 4 mm
   * launch lug in the same place.
   */
  it('flags a strap-on booster on the rail line, at the app\'s own defaults', () => {
    const boosterAngle = defaultParams('parallelstage')['angleOffset'] as number;
    const buttonAngle = defaultParams('railbutton')['angleOffset'] as number;
    expect(boosterAngle).toBe(0);
    expect(buttonAngle).toBe(Math.PI);
    const w = warn([
      { type: 'railbutton', id: 'r1', name: 'Button', angleOffset: buttonAngle },
      {
        type: 'parallelstage', id: 'ps1', name: 'Strap-on',
        instanceCount: 2, angleOffset: boosterAngle,
        children: [{ type: 'bodytube', id: 'pb', length: 0.3, outerRadius: 0.02 }],
      },
    ]);
    // ONE sentence, not two: instance 0 is at 0° and clear of the π button; it
    // is instance 1, at π, that fouls the rail.
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('Strap-on');
    expect(w[0]).toContain("both sit on the rail's line");
  });

  it('names an unnamed assembly rather than its type', () => {
    // The same courtesy the wake sentence already does for an unnamed shroud —
    // "podset" is not a word the app shows anywhere.
    const w = warn([
      { type: 'railbutton', id: 'r1', angleOffset: Math.PI },
      {
        type: 'parallelstage', id: 'ps1', instanceCount: 2, angleOffset: 0,
        children: [{ type: 'bodytube', id: 'pb', length: 0.3, outerRadius: 0.02 }],
      },
    ]);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('“Booster”');
    expect(w[0]).not.toContain('“parallelstage”');
  });

  it.each(['podset', 'parallelstage'] as const)('Dec21:S4a-b2 checks the rail ray against a %s body', type => {
    const button = { type: 'railbutton', id: 'button', angleOffset: 0 };
    const pod = { type, id: 'pod', name: 'Outboard', instanceCount: 1, angleOffset: Math.PI / 9,
      children: [{ type: 'bodytube', id: 'pod-body', length: 0.3, outerRadius: 0.02 }] };
    expect.soft(warn([button, pod])[0]).toContain('extends across the rail line');
    expect(warn([button, { ...pod, angleOffset: Math.PI / 6 }])).toEqual([]);
    expect(warn([button, { ...pod, radiusMethod: 'free', radiusOffset: 0.005, angleOffset: 0 }])).toEqual([]);
  });

  it.each(['podset', 'parallelstage'] as const)('Dec21:S4a-b2 keeps the rail allowance for a narrow %s', type => {
    const button = { type: 'railbutton', id: 'button', angleOffset: 0 };
    const pod = { type, id: 'pod', instanceCount: 1, radiusMethod: 'relative', angleOffset: D(7),
      children: [{ type: 'bodytube', id: 'pod-body', length: 0.3, outerRadius: 0.005 }] };
    const design = { components: [{ ...body([button, pod]), outerRadius: 0.05 }] };
    expect(railInterferenceWarnings(design).join(' ')).toContain('is in line with');
  });

  it('Dec21:S4a-g5 preserves the root endpoint when seating a swept zero-root trapezoid', () => {
    const w = warn([{ type: 'railbutton', id: 'button', angleOffset: 0 }, {
      type: 'trapezoidfinset', id: 'fin', rotation: 0, rootChord: 0, tipChord: 0.03,
      sweep: -0.03, height: 0.03, thickness: 0.003,
    }]);
    expect(w[0]).toContain('is in line with a fin');
  });

  /**
   * AUDIT row 238, the half the lookupTable fix did not reach. Both rail
   * sentences opened with the button's name BARE, and formatWarningText reads
   * a leading `[Warning.X]` as a kernel token: it strips it and, for a real
   * key, puts that key's label in front. So a .ork whose rail button was named
   * `[Warning.NO_RECOVERY_DEVICE]` showed "No recovery device — the rocket
   * comes down ballistic — at 0° is in line with …", a false safety label on
   * the strip and in the launch report, and `[cam]` lost its name. Quoted, as
   * the wake sentence always was, the name is text and nothing else.
   */
  it.each(['[Warning.NO_RECOVERY_DEVICE]', '[Warning.DISCONTINUITY]', '[Warning.constructor]', '[cam]'])(
    'shows a button named %s as its name, with no kernel label',
    (name) => {
      const onFin = warn([FINS3, { type: 'railbutton', id: 'r1', name, angleOffset: 0 }]);
      const onShroud = warn([
        { type: 'railbutton', id: 'r1', name, angleOffset: D(180) },
        { type: 'fairing', id: 'sh', name: 'GoPro', angleOffset: D(180) },
      ]);
      for (const w of [...onFin, ...onShroud]) {
        expect(w.startsWith(`“${name}” at `)).toBe(true);
        // What the Design strip and the launch report show: the sentence, unchanged.
        expect(formatWarningText(w)).toBe(w);
      }
      expect(onFin).toHaveLength(1);
      expect(onShroud).toHaveLength(1);
    },
  );

  it('tests every instance of a pod set, not just the node\'s own angle', () => {
    // A 3-up pod ring clocked 30° off puts instances at 30, 150 and −90. The
    // button at 150° is on the second of them — invisible if only the node's
    // own 30° were compared.
    const podAt = (angleOffset: number, count: number) => ({
      type: 'podset', id: 'p1', name: 'Pods', instanceCount: count, angleOffset,
      children: [{ type: 'bodytube', id: 'pb', length: 0.2, outerRadius: 0.015 }],
    });
    expect(warn([
      { type: 'railbutton', id: 'r1', angleOffset: D(150) },
      podAt(D(30), 3),
    ])).toHaveLength(1);
    // …and the same ring with the button in one of the gaps stays silent.
    expect(warn([
      { type: 'railbutton', id: 'r1', angleOffset: D(90) },
      podAt(D(30), 3),
    ])).toHaveLength(0);
  });

  it('does not compare across frames: a fin inside a POD is not on the core airframe', () => {
    // The pod rotates its whole sub-chain, so its fins are not measured from
    // the core's zero. Comparing the raw numbers would invent a collision.
    const t = {
      name: 'T', components: [{ type: 'stage', id: 's1', children: [{
        type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.027, thickness: 0.001,
        children: [
          { type: 'railbutton', id: 'r1', angleOffset: 0 },
          { type: 'podset', id: 'p1', instanceCount: 2, angleOffset: D(90),
            children: [{ type: 'bodytube', id: 'pb', length: 0.1, outerRadius: 0.01,
              children: [FINS3] }] },
        ],
      }] }],
    } as unknown as RocketTree;
    expect(railInterferenceWarnings(t)).toHaveLength(0);
  });
});

describe('a freshly added rail button is not on a fin line', () => {
  it('defaults to the kernel angle (PI), not to 0 = fin 1', () => {
    // Until v0.088 both defaulted to an absent angle, read everywhere as 0 —
    // the top of the side view, and exactly where an unrotated fin set puts
    // its first fin.
    expect(defaultParams('railbutton')['angleOffset']).toBeCloseTo(Math.PI, 12);
    expect(defaultParams('launchlug')['angleOffset']).toBeCloseTo(Math.PI, 12);
    // And the check agrees: adding one to a 3-fin airframe raises nothing.
    const t = tree([FINS3, { type: 'railbutton', id: 'r1', ...defaultParams('railbutton') }]);
    expect(railInterferenceWarnings(t)).toHaveLength(0);
  });
});

/**
 * Two things the v0.088 review found, pinned so they cannot come back.
 */
describe('review fixes (v0.088)', () => {
  it.each(['fairing', 'protuberance'])('S4b-1 checks the width of a %s across the rail line', type => {
    const button: ComponentNode = { type: 'railbutton', id: 'rail', angleOffset: 0 };
    const bump = { type, id: 'wide', width: 0.04, height: 0.02, length: 0.08, angleOffset: D(20), conformal: false } as ComponentNode;
    const host = (parts: ComponentNode[]): RocketTree => ({ components: [
      { type: 'bodytube', id: 'body', length: 0.5, outerRadius: 0.027, children: parts },
    ] });
    expect(railInterferenceFindings(host([button, bump]))[0]?.parts.map(p => p.id)).toEqual(['rail', 'wide']);
    expect(railInterferenceFindings(host([button, { ...bump, width: 0.01 }]))).toEqual([]);
  });

  it('S4b-1 checks shroud reach at the rail angle on stepped airframes', () => {
    const shroud: ComponentNode = { type: 'fairing', id: 'shroud', width: 0.04, height: 0.004,
      length: 0.08, angleOffset: D(20), conformal: false };
    const findings = (buttonRadius: number, part = shroud) => railInterferenceFindings({ components: [
      { type: 'bodytube', id: 'fore', length: 0.2, outerRadius: 0.027, children: [part] },
      { type: 'bodytube', id: 'aft', length: 0.2, outerRadius: buttonRadius,
        children: [{ type: 'railbutton', id: 'rail', angleOffset: 0 }] },
    ] });
    expect.soft(findings(0.054)).toEqual([]);
    // The corner reaches 36.9 mm, but on the 20° ray the top ends at 33 mm.
    expect.soft(findings(0.035)).toEqual([]);
    expect.soft(findings(0.032)[0]?.parts.map(p => p.id)).toEqual(['rail', 'shroud']);
    expect.soft(findings(0.050, { ...shroud, height: 0.030, angleOffset: D(30) })).toEqual([]);
    // At 40° the ray meets the curved floor but misses the tangent floor.
    const oblique = { ...shroud, angleOffset: D(40) };
    expect.soft(findings(0.030, oblique)).toEqual([]);
    expect(findings(0.030, { ...oblique, conformal: true })[0]?.parts.map(p => p.id)).toEqual(['rail', 'shroud']);
  });

  it.each([
    { radius: 0.075, width: 0.025, clock: 9.8 },
    { radius: 0.027, width: 0.008, clock: 9 },
  ])('S4b-1 retains the in-line warning for a narrow shroud at $clock degrees', ({ radius, width, clock }) => {
    const host = body([
      { type: 'railbutton', id: 'rail', angleOffset: 0 },
      { type: 'fairing', id: 'shroud', width, height: 0.02, length: 0.08, conformal: true, angleOffset: D(clock) },
    ]);
    host['outerRadius'] = radius;
    expect(railInterferenceFindings({ components: [host] })[0]?.parts.map(p => p.id)).toEqual(['rail', 'shroud']);
  });

  it('S4b-1 checks a flat protuberance against rail radial reach', () => {
    const bump = { type: 'protuberance', id: 'bump', width: 0.04, height: 0.004, length: 0.08, angleOffset: D(20) };
    const findings = (buttonRadius: number) => railInterferenceFindings({ components: [
      { type: 'bodytube', id: 'fore', length: 0.2, outerRadius: 0.027, children: [bump as ComponentNode] },
      { type: 'bodytube', id: 'aft', length: 0.2, outerRadius: buttonRadius,
        children: [{ type: 'railbutton', id: 'rail', angleOffset: 0 }] },
    ] });
    expect.soft(findings(0.054)).toEqual([]);
    expect(findings(0.027)[0]?.parts.map(p => p.id)).toEqual(['rail', 'bump']);
  });

  it('never offers a "between fins" position that sits on ANOTHER set\'s fin', () => {
    // A 3-fin main set at 0/120/-120 and a 4-fin canard set at 0/90/180/-90.
    // The 3-set's midpoint at 180 lands exactly on a canard fin, so a naive
    // per-set calculation would offer to put the camera straight behind it.
    const twoSets = body([
      { type: 'trapezoidfinset', id: 'main', finCount: 3, rootChord: 0.05, height: 0.04 },
      { type: 'trapezoidfinset', id: 'canard', finCount: 4, rootChord: 0.04, height: 0.03 },
    ]);
    // Non-vacuous: the un-filtered list DOES contain a clashing midpoint.
    expect(finAnglesOn(twoSets).some((f) => angleGap(f, Math.PI) <= IN_LINE_TOLERANCE)).toBe(true);
    const fins = finAnglesOn(twoSets);
    for (const m of betweenFinAnglesOn(twoSets)) {
      for (const f of fins) {
        expect(angleGap(m, f), `midpoint ${asDeg(m)} sits on a fin at ${asDeg(f)}`)
          .toBeGreaterThan(IN_LINE_TOLERANCE);
      }
    }
  });

  it('S4b-8 uses the gaps in the combined set of fin angles', () => {
    const packed = body([
      { type: 'trapezoidfinset', id: 'a', finCount: 3, rootChord: 0.04, height: 0.03 },
      { type: 'trapezoidfinset', id: 'b', finCount: 3, rootChord: 0.04, height: 0.03,
        rotation: D(60) },
    ]);
    const fins = finAnglesOn(packed);
    const mids = betweenFinAnglesOn(packed);
    expect(mids.map(asDeg).sort((a, b) => a - b)).toEqual([-150, -90, -30, 30, 90, 150]);
    expect(mids.every((m) => fins.every((f) => angleGap(m, f) > IN_LINE_TOLERANCE))).toBe(true);
    const rail = { type: 'railbutton', id: 'rail' } as ComponentNode;
    expect(asDeg(finSnapAngles(tree([...packed.children!, rail]), 'rail', D(25))!.between!)).toBe(30);
  });

  it('S4b-8 offers only the inline snap when every gap is too narrow', () => {
    const fins = Array.from({ length: 4 }, (_, i) => ({ ...FINS3, id: `f${i}`, finCount: 6, rotation: D(15 * i) }));
    const rail = { type: 'railbutton', id: 'rail' } as ComponentNode;
    expect(betweenFinAnglesOn(body(fins))).toEqual([]);
    expect(finSnapAngles(tree([...fins, rail]), 'rail', 0)).toEqual({ inline: 0, between: null });
  });

  it('checks the rail line down the WHOLE airframe, not just one body tube', () => {
    // The ordinary high-power layout: fins on the fin can, rail button on the
    // tube above it. They are not siblings, but the rail is one straight line
    // down the rocket, so they are absolutely on it together.
    const twoTubes = {
      name: 'T', components: [{ type: 'stage', id: 's1', children: [
        { type: 'bodytube', id: 'upper', length: 0.5, outerRadius: 0.027,
          children: [{ type: 'railbutton', id: 'rb', angleOffset: 0 }] },
        { type: 'bodytube', id: 'fincan', length: 0.3, outerRadius: 0.027,
          children: [FINS3] },
      ] }],
    } as unknown as RocketTree;
    const w = railInterferenceWarnings(twoTubes);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('in line with a fin');

    // …and moving the button off the fin line clears it.
    const cleared = JSON.parse(JSON.stringify(twoTubes)) as RocketTree;
    (cleared.components[0]!.children![0]!.children![0]! as Record<string, unknown>)['angleOffset'] = D(60);
    expect(railInterferenceWarnings(cleared)).toHaveLength(0);
  });
});

/**
 * 2026-08-31b — the snap buttons and the warnings must agree on what a FRAME
 * is: the whole inline stack. The owner's report: a pre-existing rail button on
 * the tube ABOVE the fin can got no snap buttons, while a freshly added one
 * (born a sibling of the fins) did.
 */
describe('the angular frame spans the whole inline stack', () => {
  const twoTubeStage = {
    name: 'T', components: [{ type: 'stage', id: 's1', children: [
      { type: 'bodytube', id: 'upper', length: 0.5, outerRadius: 0.027,
        children: [{ type: 'railbutton', id: 'rb', angleOffset: 0 }] },
      { type: 'bodytube', id: 'fincan', length: 0.3, outerRadius: 0.027,
        children: [FINS3] },
    ] }],
  } as unknown as RocketTree;

  it('finds the fin can\'s fins for a part on the tube above', () => {
    const members = frameContaining(twoTubeStage, 'rb')!;
    expect(members).not.toBeNull();
    expect(finAnglesAmong(members)).toHaveLength(3);
    expect(betweenFinAnglesAmong(members)).toHaveLength(3);
  });

  it('crosses STAGE boundaries — the stack shares one zero on the pad', () => {
    const twoStage = {
      name: 'T', components: [
        { type: 'stage', id: 'sust', children: [
          { type: 'bodytube', id: 'payload', length: 0.5, outerRadius: 0.027,
            children: [{ type: 'fairing', id: 'cam', angleOffset: 0, length: 0.08, width: 0.03, height: 0.02 }] },
        ] },
        { type: 'stage', id: 'boost', children: [
          { type: 'bodytube', id: 'bfincan', length: 0.3, outerRadius: 0.027, children: [FINS3] },
        ] },
      ],
    } as unknown as RocketTree;
    const members = frameContaining(twoStage, 'cam')!;
    expect(finAnglesAmong(members)).toHaveLength(3);
    // …and the rail check sees across stages too: a booster fin on the rail
    // line of a sustainer's button is flagged, because the rail is engaged
    // with the whole stack assembled.
    const withButton = JSON.parse(JSON.stringify(twoStage)) as RocketTree;
    (withButton.components[0]!.children![0]!.children as unknown as Record<string, unknown>[])
      .push({ type: 'railbutton', id: 'rb2', angleOffset: 0 });
    expect(railInterferenceWarnings(withButton).some((w) => w.includes('in line with a fin'))).toBe(true);
  });

  it('still cuts at an assembly: a pod part sees the POD frame, not the core', () => {
    const podded = {
      name: 'T', components: [{ type: 'stage', id: 's1', children: [{
        type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.027,
        children: [
          FINS3,
          { type: 'podset', id: 'p1', instanceCount: 2, angleOffset: D(90),
            children: [{ type: 'bodytube', id: 'pb', length: 0.1, outerRadius: 0.01,
              children: [{ type: 'railbutton', id: 'podrb', angleOffset: 0 }] }] },
        ],
      }] }],
    } as unknown as RocketTree;
    const members = frameContaining(podded, 'podrb')!;
    // The pod's own chain carries no fins, so the snap question has no answer
    // there — and crucially the CORE's fins are not offered.
    expect(finAnglesAmong(members)).toHaveLength(0);
  });
});

/**
 * C5 — a camera shroud standing in front of a fin.
 *
 * The app charges that fin its full normal force as if the shroud were not
 * there, and MEASURED on this very geometry the shroud's clock angle is
 * invisible to every number the app shows (cpWorst 0.623443963, cnaWorst
 * 10.160125562, CD at M 0.3 0.693915199 — the same to ~15 significant digits
 * at 0/30/45/60/90/180°). Nothing here changes a number; these tests pin what
 * the app now SAYS, and in particular they pin the two thresholds, because
 * both are easy to "simplify" back into something that never fires.
 *
 * The fixture is the one the investigation measured: nose 150 mm, body tube
 * 700 mm at r 27 mm, 3 fins of 100 mm root chord at the tail, and the app's own
 * default 80 × 25 × 20 mm shroud 300 mm down the tube — leaving exactly 220 mm
 * of clear tube between the shroud's trailing edge and the fin leading edge.
 */
describe('a shroud in a fin\'s wake', () => {
  const camTree = (opts: {
    shroud?: Record<string, unknown>;
    fins?: Record<string, unknown>;
    tubeRadius?: number;
  } = {}): RocketTree => {
    const r = opts.tubeRadius ?? 0.027;
    return {
      name: 'T', components: [{ type: 'stage', id: 's1', children: [
        { type: 'nosecone', id: 'nc', length: 0.15, aftRadius: r },
        { type: 'bodytube', id: 'b1', length: 0.7, outerRadius: r, thickness: 0.001, children: [
          {
            type: 'fairing', id: 'cam', name: 'Camera shroud',
            length: 0.08, width: 0.025, height: 0.02, angleOffset: 0,
            position: { method: 'top', offset: 0.30 },
            ...(opts.shroud ?? {}),
          },
          {
            type: 'trapezoidfinset', id: 'f1', name: 'Fins',
            finCount: 3, rootChord: 0.10, height: 0.055,
            position: { method: 'bottom', offset: 0 },
            ...(opts.fins ?? {}),
          },
        ] },
      ] }],
    } as unknown as RocketTree;
  };

  it('formats shroud clock and separation angles in preferred radians', () => {
    const w = wakeShadowWarnings(camTree({ shroud: { angleOffset: D(90) }, fins: { rotation: D(95) } }), { ...INITIAL_UNITS, angle: 'rad' });
    expect(w).toHaveLength(1);
    expect.soft(w[0]).toContain('at 1.571 rad');
    expect.soft(w[0]).toContain("0.087 rad off that fin's line");
    expect.soft(w[0]).not.toContain('°');
  });

  it('checks a host shroud five heights upstream of fins on a rotated centered pod', () => {
    const t = camTree({ shroud: { angleOffset: D(90) } });
    const tube = t.components[0]!.children![1]!;
    const fin = { ...tube.children!.pop()!, finCount: 4, rotation: D(-30),
      position: { method: 'top', offset: 0 } };
    const pod = {
      type: 'podset', id: 'pod', radiusMethod: 'free', radiusOffset: 0, angleOffset: D(30),
      position: { method: 'top', offset: 0.48 }, children: [
        { type: 'bodytube', id: 'can', length: 0.2, outerRadius: 0.027, children: [fin] },
      ],
    } as ComponentNode;
    tube.children!.push(pod);
    const warnings = wakeShadowWarnings(t);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('5 times its own height upstream, 0° off that fin');
    pod['angleOffset'] = D(75);
    expect(wakeShadowWarnings(t)).toEqual([]);
    pod['angleOffset'] = D(30);
    pod['radiusOffset'] = 0.05;
    expect(wakeShadowWarnings(t)).toEqual([]);
  });
  it('flags the shroud the app\'s own "on a fin" button produces', () => {
    const w = wakeShadowWarnings(camTree());
    expect(w).toHaveLength(1);
    // Names both parts, and states the geometry rather than a verdict.
    expect(w[0]).toContain('“Camera shroud” at 0°');
    expect(w[0]).toContain('a fin of “Fins”');
    expect(w[0]).toContain('220 mm (8.661 in) ahead');
    expect(w[0]).toContain('11 times its own height');
    expect(w[0]).toContain('0° off that fin\'s line');
    expect(w[0]).toContain('not modelled');
    expect(w[0]).toContain('Set "Angle around body" to about 60° to clear this check.');
    // THE COPY RULE, pinned: this term moves CP forward and the sentence says
    // so, but it must never claim the app's margin is optimistic OVERALL —
    // @Buckeye's own CFD puts Barrowman CP up to 2.3 calibers TOO FAR FORWARD,
    // an order of magnitude the other way. This is safety-adjacent copy on a
    // beta with real flyers reading it.
    expect(w[0]).toContain('moves CP forward');
    expect(w[0]).not.toContain('optimistic');
    // And it quotes no size, because nothing in the record sizes it.
    expect(w[0]).not.toMatch(/calib/i);
  });

  it('says nothing when the shroud is clocked between the fins', () => {
    // The fix the sentence recommends, and the pair the investigation measured
    // as identical in every number the app shows.
    expect(wakeShadowWarnings(camTree({ shroud: { angleOffset: D(60) } }))).toHaveLength(0);
    // A 4-fin set is 90° apart, so its own "between" at 45° is clear too.
    expect(wakeShadowWarnings(camTree({
      fins: { finCount: 4 }, shroud: { angleOffset: D(45) },
    }))).toHaveLength(0);
  });

  it('Dec21:S4a-8 gives no rotation when every angle falls within a wake window', () => {
    const w = wakeShadowWarnings(camTree({ fins: { finCount: 6 }, shroud: { angleOffset: D(30) } }));
    expect(w[0]).toContain('No angle clears the wake check');
  });

  it('Dec21:S4a-8 gives a manual wake-clear angle even when forward fins change the snap', () => {
    const t = camTree({ shroud: { angleOffset: D(1) } });
    const tube = t.components[0]!.children![1]!;
    tube.children!.push({ ...tube.children![1]!, id: 'forward-fins', rotation: D(30),
      position: { method: 'top', offset: 0 } });
    expect(finSnapAngles(t, 'cam', D(1))?.between).toBeCloseTo(D(15));
    const w = wakeShadowWarnings(t);
    expect(w[0]).toContain('Set "Angle around body" to about 60° to clear this check.');
    tube.children![0]!['angleOffset'] = D(60);
    expect(wakeShadowWarnings(t)).toEqual([]);
  });

  it('Dec21:S4a-8 shows enough decimals for the typed angle to clear the check', () => {
    const width = 0.023664;
    const fins = { finCount: 5, rotation: D(0.04) };
    const warningsAt = (angleOffset: number) => wakeShadowWarnings(camTree({ fins, shroud: { width, angleOffset } }));
    const advice = warningsAt(D(1))[0]?.match(/Set "Angle around body" to about (\S+)° to clear this check\./);
    expect(advice?.[1]).toBe('36.04');
    expect(warningsAt(D(Number(advice![1])))).toEqual([]);
    expect(warningsAt(D(36))).toHaveLength(1);
  });

  it('Dec26:S4a-4 offers an enterable rotation when the clear gaps need more than two decimals', () => {
    const fins = { finCount: 5, rotation: D(0.004) };
    const width = 0.023671;
    const warningsAt = (angleOffset: number) => wakeShadowWarnings(camTree({ fins, shroud: { width, angleOffset } }));
    expect(warningsAt(D(1))[0]).toContain('36.004°');
    expect(warningsAt(D(36.004))).toEqual([]);
  });

  it('Dec21:S4a-8 gives an enterable negative angle in the selected unit', () => {
    const design = (angleOffset: number) => camTree({ fins: { finCount: 4 }, shroud: { angleOffset } });
    const units = { ...INITIAL_UNITS, angle: 'rad' } as const;
    expect(wakeShadowWarnings(design(D(-15)))[0]).toContain('Set "Angle around body" to about -45°');
    expect(wakeShadowWarnings(design(D(-15)), units)[0]).toContain('Set "Angle around body" to about -0.8 rad');
    expect(wakeShadowWarnings(design(-0.8), units)).toEqual([]);
  });

  /**
   * THE ASSERTION THAT FAILS IF SOMEONE REVERTS TO A BARE IN_LINE_TOLERANCE.
   * That 10° is derived from a 1010 rail's slot — a rail is a line. A shroud is
   * a body: the app's default 25 mm shroud subtends asin(25/54) = 27.6° of
   * half-angle on a 54 mm airframe, so a 10° window would stay silent on a
   * shroud whose own body physically covers the fin.
   */
  it('measures the window from the shroud\'s own width, not the rail tolerance', () => {
    // 20° off the fin line: outside 10°, inside 27.6 + 10 = 37.6°.
    expect(angleGap(D(20), 0)).toBeGreaterThan(IN_LINE_TOLERANCE); // non-vacuous
    expect(wakeShadowWarnings(camTree({ shroud: { angleOffset: D(20) } }))).toHaveLength(1);
    // 45° off: outside the window, and a deliberate placement.
    expect(wakeShadowWarnings(camTree({ shroud: { angleOffset: D(45) } }))).toHaveLength(0);
    // The SAME shroud on a 152 mm airframe subtends only 9.5°, so the window is
    // 19.5° and 20° now falls outside it. The window scales with the body.
    expect(wakeShadowWarnings(camTree({
      tubeRadius: 0.076, shroud: { angleOffset: D(20) },
    }))).toHaveLength(0);
  });

  it('says nothing when the shroud is not upstream of the fin at all', () => {
    // Trailing edge at 850 mm, fin leading edge at 750 mm. A wake needs
    // somewhere downstream to go. (NOT a claim about the physics of an axial
    // overlap — see the note in mountAngle.ts.)
    expect(wakeShadowWarnings(camTree({
      shroud: { position: { method: 'top', offset: 0.62 } },
    }))).toHaveLength(0);
  });

  it('stops at the stated cutoff of twenty shroud heights', () => {
    expect(WAKE_REACH_HEIGHTS).toBe(20);
    // 420 mm ahead of the fins on a 20 mm shroud = 21 heights: silent.
    expect(wakeShadowWarnings(camTree({
      shroud: { position: { method: 'top', offset: 0.10 } },
    }))).toHaveLength(0);
    // A nose-mounted camera is well outside it (500 mm = 25 heights).
    expect(wakeShadowWarnings(camTree({
      shroud: { position: { method: 'top', offset: 0.02 } },
    }))).toHaveLength(0);
    // …but a TALLER bump reaches further on the same geometry: 40 mm high at
    // the same 500 mm gap is 12.5 heights.
    const tall = wakeShadowWarnings(camTree({
      shroud: { position: { method: 'top', offset: 0.02 }, height: 0.04 },
    }));
    expect(tall).toHaveLength(1);
    expect(tall[0]).toContain('12.5 times its own height');
  });

  it('treats a protuberance the same, and a launch lug not at all', () => {
    const bump = wakeShadowWarnings(camTree({
      shroud: {
        type: 'protuberance', name: 'Cable tunnel', dragClass: 'streamlinedbase',
        width: 0.025, height: 0.02, length: 0.08,
      },
    }));
    expect(bump).toHaveLength(1);
    expect(bump[0]).toContain('“Cable tunnel”');
    // A lug is a slender streamwise tube, not a bluff bump — deliberately out.
    expect(wakeShadowWarnings(camTree({
      shroud: { type: 'launchlug', name: 'Lug', outerRadius: 0.0022, thickness: 0.0003 },
    }))).toHaveLength(0);
  });

  it.each(['railguide', 'launchshoe'])('checks a RASAero %s wake after the axial placement changes', rasaeroHardware => {
    const shroud = { type: 'protuberance', width: 0.025, height: 0.02, length: 0.08,
      position: { method: 'middle', offset: 0 } };
    expect(wakeShadowWarnings(camTree({ shroud }))).toHaveLength(1);
    expect(wakeShadowWarnings(camTree({ shroud: { ...shroud, rasaeroHardware } }))).toEqual([]);
    const positioned = { ...shroud, rasaeroHardware, position: { method: 'top', offset: 0.30 } };
    expect(wakeShadowWarnings(camTree({ shroud: { ...positioned, angleOffset: undefined } }))).toHaveLength(1);
    expect(wakeShadowWarnings(camTree({ shroud: { ...positioned, angleOffset: D(60) } }))).toEqual([]);
  });

  it.each(['top', 'bottom', 'absolute'] as const)('keeps the assumed RASAero wake placement after a %s reference change', method => {
    const position = { method: 'middle' as const, offset: 0 };
    const proxy = { type: 'protuberance', rasaeroHardware: 'railguide', position };
    const original = camTree({ shroud: proxy });
    const stations = absoluteStations(original);
    const start = startFromPosition(position, 0.08, 0.7);
    const offset = method === 'absolute' ? stations.get('cam')!.start : offsetForStart(method, start, 0.08, 0.7);
    const converted = camTree({ shroud: { ...proxy, position: { method, offset } } });
    expect(absoluteStations(converted).get('cam')!.start).toBeCloseTo(stations.get('cam')!.start, 12);
    expect(wakeShadowWarnings(converted)).toEqual([]);
  });

  it('says nothing about a TUBE fin ring downstream — a duct, not a plate', () => {
    expect(wakeShadowWarnings(camTree({
      fins: { type: 'tubefinset', finCount: 6, length: 0.10, outerRadius: 0.02 },
    }))).toHaveLength(0);
  });

  it('names an unnamed shroud rather than its type', () => {
    const w = wakeShadowWarnings(camTree({ shroud: { name: undefined } }));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('“Camera shroud”');
    expect(w[0]).not.toContain('“fairing”');
  });

  it('says it once for a 6-fin set with two instances inside the window', () => {
    // Fins at 0/60/120/…; a shroud at 25° is 25° from one and 35° from the
    // next, and BOTH are inside the 37.6° window. One piece of geometry, one
    // sentence — and it names the nearest fin.
    const w = wakeShadowWarnings(camTree({
      fins: { finCount: 6 }, shroud: { angleOffset: D(25) },
    }));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('25° off that fin\'s line');
  });

  it('does not compare across frames: a POD\'s fins are not behind a core shroud', () => {
    // The pod rotates its whole sub-chain, so its fins are not measured from
    // the core's zero. The same trap the rail check was built to avoid.
    const pod = (shroudInsidePod: boolean) => {
      const shroud = {
        type: 'fairing', id: 'cam', name: 'Camera shroud',
        length: 0.08, width: 0.025, height: 0.02, angleOffset: 0,
        position: { method: 'top', offset: shroudInsidePod ? 0 : 0.30 },
      };
      const podKids = [{
        type: 'bodytube', id: 'pb', length: 0.2, outerRadius: 0.027, children: [
          ...(shroudInsidePod ? [shroud] : []),
          { type: 'trapezoidfinset', id: 'pf', name: 'Pod fins', finCount: 3,
            rootChord: 0.05, position: { method: 'bottom', offset: 0 } },
        ],
      }];
      return {
        name: 'T', components: [{ type: 'stage', id: 's1', children: [
          { type: 'nosecone', id: 'nc', length: 0.15, aftRadius: 0.027 },
          { type: 'bodytube', id: 'b1', length: 0.7, outerRadius: 0.027, children: [
            ...(shroudInsidePod ? [] : [shroud]),
            { type: 'podset', id: 'p1', instanceCount: 2, angleOffset: 0,
              position: { method: 'bottom', offset: 0 }, children: podKids },
          ] },
        ] }],
      } as unknown as RocketTree;
    };
    // Core shroud, pod fins: aligned at 0° and only 270 mm apart, so the ONLY
    // thing keeping this quiet is the frame cut.
    expect(wakeShadowWarnings(pod(false))).toHaveLength(0);
    // Move the same shroud INSIDE the pod and the pod's own frame speaks —
    // which is what makes the case above non-vacuous.
    expect(wakeShadowWarnings(pod(true))).toHaveLength(1);
  });

  it('sees across a STAGE joint — the stack is assembled during boost', () => {
    // A shroud on the sustainer's payload bay, fins on the booster. The margin
    // this bears on is the boost-phase margin, when the two are one airframe —
    // the same whole-stack frame the rail check uses.
    const twoStage = {
      name: 'T', components: [
        { type: 'stage', id: 'sust', children: [
          { type: 'nosecone', id: 'nc', length: 0.15, aftRadius: 0.027 },
          { type: 'bodytube', id: 'pay', length: 0.5, outerRadius: 0.027, children: [
            { type: 'fairing', id: 'cam', name: 'Camera shroud', length: 0.08,
              width: 0.025, height: 0.02, angleOffset: 0,
              position: { method: 'bottom', offset: 0 } },
          ] },
        ] },
        { type: 'stage', id: 'boost', children: [
          { type: 'bodytube', id: 'bfin', length: 0.3, outerRadius: 0.027, children: [
            { type: 'trapezoidfinset', id: 'bf', name: 'Booster fins', finCount: 3,
              rootChord: 0.10, position: { method: 'bottom', offset: 0 } },
          ] },
        ] },
      ],
    } as unknown as RocketTree;
    const w = wakeShadowWarnings(twoStage);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('“Booster fins”');
    expect(w[0]).toContain('200 mm (7.874 in) ahead');
  });

  it('leaves the rail check exactly where it was', () => {
    // The baseline the investigation measured: a shroud sitting on a fin line
    // raises NOTHING from railInterferenceWarnings, because both of its loops
    // key on rail buttons. The new check is additive, not a rewrite.
    expect(railInterferenceWarnings(camTree())).toHaveLength(0);
    // …and a design with no bump raises nothing from the new one.
    expect(wakeShadowWarnings(tree([FINS3]))).toHaveLength(0);
  });
});

it('Dec26 S4a-2 checks a tube fin wall and skips blocked between snaps', () => {
  const t = tree([{ type: 'tubefinset', id: 'tubes', finCount: 6, length: 0.05 },
    { type: 'railbutton', id: 'rail', angleOffset: D(20) }]);
  expect.soft(railInterferenceFindings(t).some(f => f.parts.some(p => p.id === 'tubes'))).toBe(true);
  expect(finSnapAngles(t, 'rail', D(20))?.between).toBeNull();
});

it('Dec26 S4a-b4 checks the projected launch lug wall', () => {
  const airframe = body([{ type: 'launchlug', id: 'lug', outerRadius: 0.004, angleOffset: D(12) },
    { type: 'railbutton', id: 'rail', angleOffset: 0 }]);
  airframe['outerRadius'] = 0.012;
  expect(railInterferenceFindings({ components: [airframe] })[0]?.parts.map(p => p.id)).toEqual(['rail', 'lug']);
});

it('Dec26 S4a-b2 checks a pod fin against the core rail line', () => {
  const airframe = body([{ type: 'railbutton', id: 'rail', angleOffset: 0 },
    { type: 'podset', id: 'pod', angleOffset: D(35), radiusMethod: 'free', radiusOffset: 0.06,
      children: [{ type: 'bodytube', length: 0.1, outerRadius: 0.015,
        children: [{ ...FINS3, id: 'pod-fin', height: 0.025 }] }] }]);
  airframe['outerRadius'] = 0.045;
  expect(railInterferenceFindings({ components: [airframe] }).some(f => f.parts.some(p => p.id === 'pod-fin'))).toBe(true);
});

it('Dec26 S4a-4 reports a wake gap that needs three decimal places', () => {
  const t = tree([{ ...FINS3, finCount: 5, rotation: D(0.004), position: { method: 'top', offset: 0.2 } },
    { type: 'fairing', id: 'cam', width: 0.023671, length: 0.04, height: 0.02, angleOffset: D(1),
      position: { method: 'top', offset: 0.05 } }]);
  expect(wakeShadowWarnings(t).join(' ')).toContain('36.004°');
});

it('round 2 keeps the between-fins snap when small tubes never reach the rail', () => {
  const wide = body([{ type: 'railbutton', id: 'rail', angleOffset: 0 }]);
  wide['outerRadius'] = 0.06;
  const narrow = body([{ type: 'tubefinset', id: 'tubes', finCount: 6, length: 0.05 }]);
  narrow['outerRadius'] = 0.015;
  const t: RocketTree = { components: [
    { type: 'stage', children: [wide] }, { type: 'stage', children: [narrow] },
  ] };
  expect(railInterferenceFindings(t)).toEqual([]);
  expect(finSnapAngles(t, 'rail', D(20))?.between).toBeCloseTo(D(30), 10);
});

it('round 2 skips a narrow lug that clears the rail even within ten degrees', () => {
  const t = tree([{ type: 'railbutton', id: 'rail', angleOffset: 0 },
    { type: 'launchlug', id: 'lug', outerRadius: 0.001, angleOffset: D(8) }]);
  expect(railInterferenceFindings(t)).toEqual([]);
});

it.each([
  { type: 'bodytube', length: 0.1, outerRadius: 0.015, children: [
    { type: 'tubefinset', id: 'obstruction', finCount: 3, outerRadius: 0.015, length: 0.05 },
  ] },
  { type: 'transition', length: 0.1, shape: 'conical', foreRadius: 0.02, aftRadius: 0.005, children: [
    { ...FINS3, type: 'trapezoidfinset', id: 'obstruction', finCount: 1, rotation: D(-102), height: 0.012, rootChord: 0.01,
      tipChord: 0.005, sweep: 0, position: { method: 'bottom', offset: 0 } },
  ] },
] satisfies ComponentNode[])('round 2 checks a pod’s $type mounted fins against the core rail', podBody => {
  const offset = podBody.type === 'bodytube' ? 0.06 : 0.05;
  const angle = podBody.type === 'bodytube' ? 35 : 12;
  const airframe = body([{ type: 'railbutton', id: 'rail', angleOffset: 0 },
    { type: 'podset', id: 'pod', angleOffset: D(angle), radiusMethod: 'free', radiusOffset: offset,
      children: [podBody] }]);
  airframe['outerRadius'] = 0.045;
  expect(railInterferenceFindings({ components: [airframe] }).flatMap(f => f.parts.map(p => p.id))).toContain('obstruction');
});

it('round 2 identifies a wake clearance narrower than the displayed angle precision', () => {
  const cam = { type: 'fairing', id: 'cam', width: 0.023672037691, length: 0.04, height: 0.02,
    angleOffset: D(1), position: { method: 'top', offset: 0.05 } };
  const fins = { ...FINS3, finCount: 5, rotation: D(0.00437), position: { method: 'top', offset: 0.2 } };
  expect(wakeShadowWarnings(tree([fins, cam])).join(' ')).toContain('narrower than the displayed angle precision');
  expect(wakeShadowWarnings(tree([fins, { ...cam, angleOffset: D(36.00437) }]))).toEqual([]);
});
