import { describe, expect, it } from 'vitest';

it.each(['nosecone', 'transition'] as const)('keeps motor room continuous as a mount protrudes from a %s', type => {
  const mount: ComponentNode = { type: 'innertube', id: 'mt', length: 0.1, outerRadius: 0.01,
    position: { method: 'bottom', offset: 0 } };
  const t: RocketTree = { components: [{ type: 'stage', children: [{ type, id: 'shell', length: 0.15,
    shape: 'conical', foreRadius: 0.02, aftRadius: 0.045, children: [mount] }] }] };
  const flush = estimateMotorRoom(t, 'mt')!.lengthM;
  for (const offset of [0.001, 0.005, 0.02]) {
    mount.position = { method: 'bottom', offset };
    expect(estimateMotorRoom(t, 'mt')!.lengthM).toBeCloseTo(flush + offset, 9);
  }
});

it('does not let a mount that reaches into a nose cone from behind carry the motor into the nose', () => {
  const t = (mountLength: number): RocketTree => ({ components: [{ type: 'stage', children: [
    { type: 'nosecone', id: 'nose', length: 0.15, shape: 'conical', aftRadius: 0.045 },
    { type: 'bodytube', length: 0.4, outerRadius: 0.045, children: [{ type: 'innertube', id: 'mt', length: mountLength,
      outerRadius: 0.01, position: { method: 'bottom', offset: 0 } }] },
  ] }] });
  const flush = estimateMotorRoom(t(0.4), 'mt')!;
  const into = estimateMotorRoom(t(0.4001), 'mt')!;
  expect(flush.lengthM).toBeCloseTo(0.4, 9);
  // 0.1 mm of overlap moves the room by 0.1 mm, not by the nose cone's depth.
  expect(into.lengthM).toBeCloseTo(0.4001, 9);
});

it('does not stop a long mount at the base of the reducer it penetrates', () => {
  const t: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'transition', id: 'reducer', length: 0.1, foreRadius: 0.02, aftRadius: 0.045, shape: 'conical' },
    { type: 'bodytube', length: 0.4, outerRadius: 0.045, children: [{ type: 'innertube', id: 'mt', length: 0.45,
      outerRadius: 0.01, position: { method: 'bottom', offset: 0 } }] },
  ] }] };
  expect(estimateMotorRoom(t, 'mt')!.lengthM).toBeGreaterThanOrEqual(0.45);
});
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { estimateMotorRoom, measureMotorRoom, noBoreReason } from './motorRoom.js';
import { motorFitWarnings } from '../services/motorFitWarnings.js';
import { balanceMotor } from '../services/asymmetricThrust.testSupport.js';
import { defaultParams } from './schema.js';

/**
 * The "how long a motor fits" estimate (owner, 2026-08-30). Measured forward
 * from the mount's AFT end, because that is where a motor seats, and stopped
 * by the things that exist to stop a motor.
 */
const treeWith = (mountChildren: Record<string, unknown>[], mountExtra: Record<string, unknown> = {}) => ({
  name: 'R',
  components: [{
    id: 's1', type: 'stage',
    children: [{
      id: 'b1', type: 'bodytube', length: 0.6, outerRadius: 0.03,
      children: [{
        id: 'mt', type: 'innertube', length: 0.30, outerRadius: 0.0145,
        position: { method: 'bottom', offset: 0 },
        children: mountChildren, ...mountExtra,
      }],
    }],
  }],
} as unknown as RocketTree);

describe('estimateMotorRoom', () => {
  it.each([
    { type: 'engineblock', thickness: 0 },
    { type: 'centeringring', holedBulkhead: true, innerRadius: 0.018 },
    { type: 'centeringring', holedBulkhead: true, innerRadius: 0.019 },
  ])('Dec21:S4b-5 passes a $type with no material ahead of the mount', part => {
    const t = treeWith([], { length: 0.2, outerRadius: 0.020, thickness: 0.001 });
    const stop = { ...part, id: 'stop', name: 'Empty stop', outerRadius: 0.018, length: 0.005,
      position: { method: 'top', offset: 0.3 } };
    const motor = balanceMotor();
    motor.spec.length = 0.4;
    motor.spec.diameter = 0.038;
    findIn(t, 'b1').children!.push(stop);
    expect.soft(estimateMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(0.6, 9);
    expect(motorFitWarnings(t, [['mt', motor]])).toEqual([]);
  });

  it('Dec21:S4b-5 preserves the stop for an engine block inside its mount', () => {
    const t = treeWith([{ type: 'engineblock', id: 'stop', length: 0.005, thickness: 0, outerRadius: 0.018,
      position: { method: 'top', offset: 0 } }], { outerRadius: 0.02, thickness: 0.001 });
    expect(estimateMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(0.295, 9);
  });

  it('Dec21:S4a-g7 clamps a sparse nose shoulder to the kernel default base', () => {
    const t = treeWith([], { length: 0.2, outerRadius: 0.0135, thickness: 0.001 });
    const stage = t.components[0]!;
    const nose: ComponentNode = { type: 'nosecone', id: 'nose', length: 0.15, shoulderLength: 0.03,
      shoulderRadius: 0.02, shoulderThickness: 0.002 };
    stage.children!.unshift(nose);
    expect.soft(measureMotorRoom(t, 'mt', 0.024)?.lengthM).toBeCloseTo(0.57, 9);
    nose['aftRadius'] = 0.012;
    expect(measureMotorRoom(t, 'mt', 0.024)?.lengthM).toBeCloseTo(0.57, 9);
  });
  it('Dec21:BX-4 checks the loaded case through a step and uses the tube ahead for an unloaded estimate', () => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'nosecone', id: 'nose', name: 'Nose', length: 0.1, aftRadius: 0.02921 },
      { type: 'bodytube', id: 'fore', length: 1.20396, outerRadius: 0.02921, thickness: 0.002, boreAssumed: true },
      { type: 'transition', id: 'step', name: 'Step', length: 0.000254, foreRadius: 0.02921,
        aftRadius: 0.031369, shape: 'conical', thickness: 0.002 },
      { type: 'bodytube', id: 'mt', length: 0.03048, outerRadius: 0.031369, thickness: 0.002, boreAssumed: true },
    ] }] };
    const motor = balanceMotor();
    motor.spec.length = 0.398;
    motor.spec.diameter = 0.054;
    const expected = { lengthM: expect.closeTo(1.234694, 9), limitedBy: 'Nose' };
    expect.soft(measureMotorRoom(t, 'mt', motor.spec.diameter)).toMatchObject(expected);
    expect.soft(estimateMotorRoom(t, 'mt')).toMatchObject(expected);
    expect.soft(motorFitWarnings(t, [['mt', motor]])).toEqual([]);
    // Estimate asks what a case the size of the tube ahead clears, on the way there as well.
    for (const [hole, limit] of [[0.0275, 'Nose'], [0.026, 'Holed bulkhead']] as const) {
      const fore = structuredClone(t);
      findIn(fore, 'fore').children = [{ type: 'centeringring', id: 'ring', name: 'Holed bulkhead', holedBulkhead: true,
        innerRadius: hole, outerRadius: 0.02721, length: 0.005, position: { method: 'top', offset: 0.6 } }];
      expect.soft(estimateMotorRoom(fore, 'mt')?.limitedBy).toBe(limit);
    }

    motor.spec.diameter = 0.055;
    expect(motorFitWarnings(t, [['mt', motor]])).toContainEqual(expect.objectContaining({
      key: 'MOTOR_TOO_LONG', motorFit: expect.objectContaining({ limitedBy: 'Step' }),
    }));
  });

  it.each([
    { type: 'engineblock', thickness: 0.002 },
    { type: 'centeringring', holedBulkhead: true, innerRadius: 0.018 },
  ])('Dec21:BX-4 checks a forward $type against the loaded case', part => {
    const t = treeWith([], { outerRadius: 0.020, thickness: 0.001 });
    findIn(t, 'b1').children!.push({ ...part, id: 'stop', name: 'Stop', outerRadius: 0.020, length: 0.01,
      position: { method: 'top', offset: 0.2 } });
    expect(estimateMotorRoom(t, 'mt')).toMatchObject({ lengthM: expect.closeTo(0.39, 10), limitedBy: 'Stop' });
    expect.soft(measureMotorRoom(t, 'mt', 0.035)?.lengthM).toBeCloseTo(0.6, 10);
    expect(measureMotorRoom(t, 'mt', 0.037)).toMatchObject({ lengthM: expect.closeTo(0.39, 10), limitedBy: 'Stop' });
  });

  it.each([true, false])('Dec21:BX-4 uses the stated bore of a matching fore tube when its wall is measured (assumed: %s)', assumed => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'fore', name: 'Fore tube', length: 0.5, outerRadius: 0.02032, thickness: 0.002, boreAssumed: assumed },
      { type: 'bodytube', id: 'mt', length: 0.01, outerRadius: 0.02032, thickness: 0.002, boreAssumed: true },
    ] }] };
    const motor = balanceMotor();
    motor.spec.diameter = 0.038;
    motor.spec.length = 0.3;
    expect(measureMotorRoom(t, 'mt', motor.spec.diameter)?.lengthM).toBeCloseTo(assumed ? 0.51 : 0.01, 10);
    expect(motorFitWarnings(t, [['mt', motor]]).some(w => w.key === 'MOTOR_TOO_LONG')).toBe(!assumed);
  });

  // Lengths and outside diameters in inches, 2 mm walls, as a RASAero file opens (walls assumed) or with measured walls.
  const inches = (parts: { nose?: number; tube?: [number, number]; step?: [number, number, number] }[], assumed = true): RocketTree => ({ components: [{
    type: 'stage', children: parts.map(({ nose, tube, step }, i) => nose !== undefined
      ? { type: 'nosecone', id: 'nose', name: 'Nose', length: 0.2, aftRadius: nose * 0.0127 }
      : step ? { type: 'transition', id: `p${i}`, name: 'Step', shape: 'conical', thickness: 0.002, length: step[0] * 0.0254, foreRadius: step[1] * 0.0127, aftRadius: step[2] * 0.0127 }
      : { type: 'bodytube', id: i === parts.length - 1 ? 'mt' : `p${i}`, name: 'Tube', length: tube![0] * 0.0254, outerRadius: tube![1] * 0.0127, thickness: 0.002, ...(assumed ? { boreAssumed: true } : {}) }) as ComponentNode[],
  }] });
  it.each([
    ['a larger tube and a reducer', [{ nose: 2.26 }, { tube: [24, 2.26] }, { step: [2, 2.26, 1.6] }, { tube: [8, 1.6] }], 0.8636],
    ['a slightly larger tube', [{ nose: 1.65 }, { tube: [24, 1.65] }, { tube: [8, 1.6] }], 0.8128],
  ] as [string, Parameters<typeof inches>[0], number][])('Dec21:BX-4 lets a 38 mm case in a mount assumed 36.64 mm wide pass %s', (_ahead, parts, room) => {
    const t = inches(parts);
    const motor = balanceMotor();
    motor.spec.diameter = 0.038;
    motor.spec.length = 0.3;
    expect.soft(measureMotorRoom(t, 'mt', 0.038)?.lengthM).toBeCloseTo(room, 9);
    expect.soft(estimateMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(room, 9);
    expect(motorFitWarnings(t, [['mt', motor]]).filter(w => w.key === 'MOTOR_TOO_LONG')).toEqual([]);
  });

  // From the second on, both sides round to one motor size, but its case does not fit the bore of the tube ahead.
  it.each([[2.26, 4, 0.098], [2, 2.26, 0.054], [3.6, 4, 0.098], [5, 5.5, 0.132], [1.5, 1.6, 0.038], [5.2, 5.5, 0.132], [2.2, 2.26, 0.054]])('Dec21:BX-4 keeps the mount’s own bore for Estimate behind a real step from %s to %s in', (ahead, own, motor) => {
    const t = inches([{ nose: ahead }, { tube: [48, ahead] }, { step: [4, ahead, own] }, { tube: [32, own] }]);
    expect(estimateMotorRoom(t, 'mt')).toMatchObject({ lengthM: expect.closeTo(0.8128, 9), limitedBy: 'Step' });
    // A loaded case narrower than the mount's bore (132 mm in 135.7 mm) reaches into the taper until it closes on it.
    const bore = (d: number) => d * 0.0254 - 0.004;
    const into = Math.max(0, (bore(own) - motor) / (bore(own) - bore(ahead))) * 0.1016;
    expect(measureMotorRoom(t, 'mt', motor)).toMatchObject({ lengthM: expect.closeTo(0.8128 + into, 9), limitedBy: 'Step' });
  });

  it.each([[0.0271, 'Nose'], [0.0269, 'Far tube']])('Dec21:BX-4 estimates for a 54 mm case all the way: a measured bore radius of %s m further on (%s)', (bore, limit) => {
    // 2.3 in ahead of 2.47 in, as in 3pml-1g-54sl.CDX1: bores assumed 54.4 and 58.7 mm. Estimate agrees with a loaded 54 mm case.
    const t = inches([{ nose: 2.3 }, { tube: [12, 2.3] }, { tube: [24, 2.3] }, { step: [1, 2.3, 2.47] }, { tube: [8, 2.47] }]);
    Object.assign(findIn(t, 'p1'), { name: 'Far tube', thickness: 0.02921 - bore, boreAssumed: false });
    expect(estimateMotorRoom(t, 'mt')?.limitedBy).toBe(limit);
    expect(measureMotorRoom(t, 'mt', 0.054)).toEqual(estimateMotorRoom(t, 'mt'));
  });

  it.each([[0.0015, true], [0.0045, false]])('Dec21:BX-4 goes by the measured bore of the tube ahead (wall %s m, passes %s)', (wall, passes) => {
    const t = inches([{ nose: 2.26 }, { tube: [48, 2.26] }, { tube: [32, 2.26] }]);
    Object.assign(findIn(t, 'p1'), { thickness: wall, boreAssumed: false });
    expect(estimateMotorRoom(t, 'mt')).toMatchObject({ lengthM: expect.closeTo(passes ? 2.032 : 0.8128, 9), limitedBy: passes ? 'Nose' : 'Tube' });
  });

  it('Dec21:BX-4 gives no length caution to a case the app accepts as 0.1 mm over a measured bore', () => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'fore', name: 'Fore', length: 0.6, outerRadius: 0.02895, thickness: 0.002 },
      { type: 'bodytube', id: 'mt', length: 0.2, outerRadius: 0.02895, thickness: 0.002 },
    ] }] };
    const motor = balanceMotor();
    motor.spec.diameter = 0.054;
    motor.spec.length = 0.3;
    expect(measureMotorRoom(t, 'mt', 0.054)?.lengthM).toBeCloseTo(0.8, 9);
    expect(motorFitWarnings(t, [['mt', motor]])).toEqual([]);
  });

  it('Dec21:S4a-g1 counts a nose shoulder that reaches the mount through a spacer tube', () => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'nosecone', id: 'nose', name: 'Nose', length: 0.1, aftRadius: 0.020, shoulderLength: 0.05, shoulderRadius: 0.019, shoulderThickness: 0.002 },
      { type: 'bodytube', id: 'spacer', name: 'Spacer', length: 0.02, outerRadius: 0.020, thickness: 0.001 },
      { type: 'bodytube', id: 'mt', length: 0.3, outerRadius: 0.020, thickness: 0.001 },
    ] }] };
    expect(estimateMotorRoom(t, 'mt')).toMatchObject({ lengthM: expect.closeTo(0.27, 9), limitedBy: 'Nose' });
    expect(measureMotorRoom(t, 'mt', 0.038)).toMatchObject({ lengthM: expect.closeTo(0.27, 9), limitedBy: 'Nose' });
  });

  it.each([
    { shape: 'open and narrow', radius: 0.019, wall: 0.002, capped: false, room: 0.25 },
    { shape: 'open and wide', radius: 0.019, wall: 0.001, capped: false, room: 0.3 },
    { shape: 'capped', radius: 0.019, wall: 0.001, capped: true, room: 0.25 },
    { shape: 'solid', radius: 0.019, wall: 0.019, capped: false, room: 0.25 },
  ])('Dec21:S4a-g1 measures the $shape nose shoulder inside a body-tube mount', ({ radius, wall, capped, room }) => {
    // The Estimate uses a 38 mm bore. The 36 mm loaded case clears only the wide, open shoulder.
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'nosecone', id: 'nose', name: 'Nose', length: 0.1, aftRadius: 0.020,
        shoulderLength: 0.05, shoulderRadius: radius, shoulderThickness: wall, shoulderCapped: capped },
      { type: 'bodytube', id: 'mt', length: 0.3, outerRadius: 0.020, thickness: 0.001 },
    ] }] };
    const motor = balanceMotor();
    motor.spec.diameter = 0.036;
    motor.spec.length = 0.29;
    expect.soft(estimateMotorRoom(t, 'mt')).toMatchObject({ lengthM: expect.closeTo(0.25, 10), limitedBy: 'Nose' });
    expect.soft(measureMotorRoom(t, 'mt', motor.spec.diameter)).toMatchObject({
      lengthM: expect.closeTo(room, 10), limitedBy: 'Nose',
    });
    const warning = motorFitWarnings(t, [['mt', motor]]).find(w => w.key === 'MOTOR_TOO_LONG');
    if (room < motor.spec.length) {
      expect(warning).toMatchObject({ motorFit: { kind: 'estimated-room', limitM: expect.closeTo(room, 10) } });
    } else {
      expect(warning).toBeUndefined();
    }
  });

  it('Dec21:S4a-g1 leaves an open boat-tail shoulder around the seat clear', () => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'mt', length: 0.3, outerRadius: 0.020, thickness: 0.001, motorOverhang: 0.02 },
      { type: 'transition', id: 'tail', length: 0.04, foreRadius: 0.020, aftRadius: 0.018, thickness: 0.001,
        foreShoulderLength: 0.012, foreShoulderRadius: 0.019, foreShoulderThickness: 0.002 },
    ] }] };
    expect(estimateMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(0.32, 10);
    expect(measureMotorRoom(t, 'mt', 0.036)?.lengthM).toBeCloseTo(0.32, 10);
  });

  it('Dec21:S4a-g1 measures to the cap of a transition shoulder in a recessed body-tube mount', () => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'transition', id: 'tr', name: 'Transition', length: 0.1, foreRadius: 0.020, aftRadius: 0.020,
        thickness: 0.001, aftShoulderLength: 0.05, aftShoulderRadius: 0.019, aftShoulderThickness: 0.001,
        aftShoulderCapped: true },
      { type: 'bodytube', id: 'mt', length: 0.3, outerRadius: 0.020, thickness: 0.001, motorOverhang: -0.02 },
    ] }] };
    expect(measureMotorRoom(t, 'mt', 0.036)).toMatchObject({
      lengthM: expect.closeTo(0.23, 10), limitedBy: 'Transition',
    });
  });

  it('W3-r2 ignores the exposed tube and the tighter holed ring behind the mount', () => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'b1', length: 0.2, outerRadius: 0.03, children: [
        { type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.0203, thickness: 0.001,
          motorOverhang: 0.02, position: { method: 'bottom', offset: 0 } },
      ] },
      { type: 'bodytube', id: 'aft', length: 0.02, outerRadius: 0.02005, thickness: 0.001, children: [
        { type: 'centeringring', id: 'ring', name: 'Ring', holedBulkhead: true,
          innerRadius: 0.0178, outerRadius: 0.01905, length: 0.00127,
          position: { method: 'bottom', offset: -0.0083 } },
      ] },
    ] }] };
    expect(measureMotorRoom(t, 'mt')).toMatchObject({
      lengthM: expect.closeTo(0.22, 10), limitedBy: 'the front of the airframe',
    });
    const motor = balanceMotor();
    motor.spec.diameter = 0.038;
    motor.spec.length = 0.1;
    expect(measureMotorRoom(t, 'mt', motor.spec.diameter)).toMatchObject({
      lengthM: expect.closeTo(0.22, 10), limitedBy: 'the front of the airframe',
    });
    expect(motorFitWarnings(t, [['mt', motor]])).toEqual([]);
  });

  it.each([
    { name: 'still checks a ring that straddles the aft rim', offset: -0.00027, aperture: 0.03805,
      room: 0.019, stop: 'Ring' },
    { name: 'ignores a ring that starts at the aft rim', offset: 0, aperture: 0.0383,
      room: 0.32, stop: 'the front of the airframe' },
  ])('W3-r2 $name', ({ offset, aperture, room, stop }) => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'b1', length: 0.3, outerRadius: 0.03, children: [
        { type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.0203, thickness: 0.001,
          motorOverhang: 0.02, position: { method: 'top', offset: 0.1 } },
      ] },
      { type: 'bodytube', id: 'aft', length: 0.03, outerRadius: 0.021, thickness: 0.001, children: [
        { type: 'centeringring', id: 'ring', name: 'Ring', holedBulkhead: true, innerRadius: aperture / 2,
          outerRadius: 0.02, length: 0.00127, position: { method: 'top', offset } },
      ] },
    ] }] };
    expect(measureMotorRoom(t, 'mt')).toMatchObject({ lengthM: expect.closeTo(room, 10), limitedBy: stop });
    expect(measureMotorRoom(t, 'mt', 0.038)?.lengthM).toBeCloseTo(0.32, 10);
  });

  it('W3-r2 treats an engine block face at the aft rim as flush within station tolerance', () => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'b1', length: 0.3, outerRadius: 0.03, children: [
        { type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.0203, thickness: 0.001,
          motorOverhang: 0.02, position: { method: 'top', offset: 0.1 } },
        { type: 'engineblock', id: 'block', name: 'Block', length: 0.00127, outerRadius: 0.02,
          thickness: 0.00085, position: { method: 'bottom', offset: 0 } },
      ] },
    ] }] };
    expect(measureMotorRoom(t, 'mt')).toMatchObject({ limitedBy: 'Block' });
    expect(measureMotorRoom(t, 'mt', 0.038)?.lengthM).toBeCloseTo(0.32, 10);
  });

  it.each([
    { name: 'ignores an exposed shoulder with a 38.3 mm bore', thickness: 0.001, room: 0.32, stop: 'the front of the airframe' },
    { name: 'stops at a solid exposed shoulder', thickness: 0.02015, room: 0, stop: 'Reducer' },
  ])('W3-r2 $name', ({ thickness, room, stop }) => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'b1', length: 0.3, outerRadius: 0.03, children: [
        { type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.0203, thickness: 0.001,
          motorOverhang: 0.02, position: { method: 'bottom', offset: 0 } },
      ] },
      { type: 'bodytube', id: 'aft', length: 0.03, outerRadius: 0.023, thickness: 0.001 },
      { type: 'transition', id: 'tail', name: 'Reducer', length: 0.1, foreRadius: 0.023, aftRadius: 0.018,
        thickness: 0.001, foreShoulderLength: 0.02, foreShoulderRadius: 0.02015, foreShoulderThickness: thickness },
    ] }] };
    for (const diameter of [undefined, 0.038, 0.0385]) {
      expect(measureMotorRoom(t, 'mt', diameter)).toMatchObject({ lengthM: expect.closeTo(room, 10), limitedBy: stop });
    }
  });

  it('W4-r19 ignores an engine block wholly behind its mount and checks it when it straddles the rim', () => {
    const t = treeWith([{
      type: 'engineblock', id: 'block', name: 'Block', length: 0.00127, outerRadius: 0.02,
      thickness: 0.00085, position: { method: 'bottom', offset: 0.002 },
    }], { outerRadius: 0.0203, thickness: 0.001, motorOverhang: 0.02 });
    findIn(t, 'b1')['length'] = 0.3;

    for (const diameter of [undefined, 0.038, 0.0385]) {
      expect(measureMotorRoom(t, 'mt', diameter)).toMatchObject({
        lengthM: expect.closeTo(0.32, 10), limitedBy: 'the front of the airframe',
      });
    }
    const motor = balanceMotor();
    motor.spec.diameter = 0.038;
    motor.spec.length = 0.1;
    expect(motorFitWarnings(t, [['mt', motor]])).toEqual([]);

    findIn(t, 'block').position = { method: 'bottom', offset: 0.001 };
    expect(measureMotorRoom(t, 'mt', 0.038)).toMatchObject({ lengthM: expect.closeTo(0.019, 10), limitedBy: 'Block' });
  });

  it.each([
    { type: 'engineblock', thickness: 0.008 },
    { type: 'centeringring', holedBulkhead: true, innerRadius: 0 },
  ])('stops at a zero-bore $type wholly behind the mount', part => {
    const t = treeWith([{
      ...part, id: 'stop', name: 'Closed stop', length: 0.003, outerRadius: 0.008,
      position: { method: 'bottom', offset: 0.008 },
    }], { outerRadius: 0.01, thickness: 0.001, motorOverhang: 0.05 });
    expect(measureMotorRoom(t, 'mt', 0.018)).toMatchObject({
      lengthM: expect.closeTo(0.042, 10), limitedBy: 'Closed stop',
    });
  });

  it('W4-r19 clears a wide-aperture engine block wholly forward of its parent mount', () => {
    const blockLength = 0.00127;
    const t = treeWith([{
      type: 'engineblock', id: 'block', name: 'Block', length: blockLength, outerRadius: 0.0203,
      thickness: 0.00085, position: { method: 'top', offset: -0.002 },
    }], { length: 0.2, outerRadius: 0.0203, thickness: 0.001, motorOverhang: 0.02 });
    findIn(t, 'b1')['length'] = 0.3;

    expect(estimateMotorRoom(t, 'mt')).toMatchObject({
      lengthM: expect.closeTo(0.32, 10), limitedBy: 'the front of the airframe',
    });

    // Half a nanometre inside the fore rim is flush within station tolerance.
    findIn(t, 'block').position = { method: 'top', offset: 0.5e-9 - blockLength };
    expect(estimateMotorRoom(t, 'mt')).toMatchObject({
      lengthM: expect.closeTo(0.32, 10), limitedBy: 'the front of the airframe',
    });
  });

  it.each([
    { overhang: 0.04, start: 0.610, length: 0.010, room: 0.020, stop: 'Near' },
    { overhang: 0.04, start: 0.635, length: 0.010, room: 0, stop: 'Near' },
    { overhang: -0.04, start: 0.570, length: 0.010, room: 0.205, stop: 'Far' },
  ])('S4a-b1 searches for obstructions from the seated motor ($overhang m)', ({ overhang, start, length, room, stop }) => {
    const t = treeWith([], { motorOverhang: overhang });
    findIn(t, 'b1').children!.push(
      { type: 'bulkhead', id: 'near', name: 'Near', length, position: { method: 'top', offset: start } },
      { type: 'bulkhead', id: 'far', name: 'Far', length: 0.005, position: { method: 'top', offset: 0.35 } },
    );
    expect(measureMotorRoom(t, 'mt')).toMatchObject({ lengthM: expect.closeTo(room, 10), limitedBy: stop });
    const motor = balanceMotor();
    motor.spec.length = room + 0.01;
    expect(motorFitWarnings(t, [['mt', motor]])).toContainEqual(expect.objectContaining({ key: 'MOTOR_TOO_LONG' }));
  });

  it.each([
    { foreRadius: 0.020, room: 0.600 },
    { foreRadius: 0.006, room: 0.500 + 0.100 * (0.045 - 0.011) / (0.045 - 0.006) },
  ])('S4a-6 checks the bore of a transition ahead of the mount ($foreRadius m)', ({ foreRadius, room }) => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'transition', id: 'reducer', length: 0.1, foreRadius, aftRadius: 0.045, thickness: 0.002 },
      { type: 'bodytube', id: 'b1', length: 0.5, outerRadius: 0.045, children: [{
        type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.010, thickness: 0.001,
        position: { method: 'bottom', offset: 0 },
      }] },
    ] }] };
    expect(estimateMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(room, 10);
    const motor = balanceMotor();
    motor.spec.length = 0.550;
    motor.spec.diameter = 0.018;
    expect(motorFitWarnings(t, [['mt', motor]])).toEqual([]);
  });

  it.each([
    { name: 'capped aft', shoulder: { aftShoulderRadius: 0.022, aftShoulderCapped: true }, room: 0.480 },
    { name: 'narrow aft', shoulder: { aftShoulderRadius: 0.010 }, room: 0.480 },
    { name: 'open aft', shoulder: { aftShoulderRadius: 0.022 }, room: 0.600 },
    { name: 'capped fore', shoulder: { foreShoulderRadius: 0.018, foreShoulderCapped: true }, room: 0.618 },
    { name: 'narrow fore', shoulder: { foreShoulderRadius: 0.010 }, room: 0.600 },
    { name: 'open fore', shoulder: { foreShoulderRadius: 0.018 }, room: 0.620 },
  ])('S4a-6 measures the first blocking face of a $name reducer shoulder', ({ shoulder, room }) => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      ...('foreShoulderRadius' in shoulder
        ? [{ type: 'bodytube', length: 0.02, outerRadius: 0.020, thickness: 0.001 } satisfies ComponentNode]
        : []),
      { type: 'transition', id: 'reducer', name: 'Reducer', length: 0.1, foreRadius: 0.020, aftRadius: 0.045, thickness: 0.001,
        foreShoulderLength: 0.02, foreShoulderThickness: 0.002, aftShoulderLength: 0.02, aftShoulderThickness: 0.002, ...shoulder },
      { type: 'bodytube', id: 'b1', length: 0.5, outerRadius: 0.045, children: [
        { type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.010, thickness: 0.001,
          position: { method: 'bottom', offset: 0 } },
      ] },
    ] }] };
    expect.soft(measureMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(room, 10);
    const motor = balanceMotor();
    motor.spec.diameter = 0.018;
    motor.spec.length = 0.550;
    const warning = motorFitWarnings(t, [['mt', motor]]).find(w => w.key === 'MOTOR_TOO_LONG');
    if (room < motor.spec.length) {
      expect(warning).toMatchObject({ motorFit: { kind: 'estimated-room', limitM: expect.closeTo(room, 10) } });
    } else {
      expect(warning).toBeUndefined();
    }
  });

  // W3G r3 (Codex MED, agy LOWs): a shoulder is stock of its own, whatever the
  // body does — checked when the body is FILLED, on NOSE CONES too, and over the
  // shoulder's own interval even when the body lies outside the motor's path.
  it.each([
    { name: 'filled reducer with a capped aft shoulder', room: 0.480, parts: [
      { type: 'transition', id: 'p0', length: 0.1, foreRadius: 0.020, aftRadius: 0.045, thickness: 0.001, filled: true,
        aftShoulderLength: 0.02, aftShoulderRadius: 0.022, aftShoulderThickness: 0.002, aftShoulderCapped: true },
      { type: 'bodytube', id: 'p1', length: 0.5, outerRadius: 0.045, children: [
        { type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.010, thickness: 0.001, position: { method: 'bottom', offset: 0 } }] },
    ] },
    { name: 'nose cone with a capped shoulder', room: 0.450, parts: [
      { type: 'nosecone', id: 'p2', length: 0.1, aftRadius: 0.03, thickness: 0.002,
        shoulderLength: 0.05, shoulderRadius: 0.028, shoulderThickness: 0.002, shoulderCapped: true },
      { type: 'bodytube', id: 'p3', length: 0.5, outerRadius: 0.03, children: [
        { type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.010, thickness: 0.001, position: { method: 'bottom', offset: 0 } }] },
    ] },
    { name: 'capped fore shoulder reaching into the overhang', room: 0.018, parts: [
      { type: 'bodytube', id: 'p4', length: 0.5, outerRadius: 0.03, children: [
        { type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.010, thickness: 0.001, motorOverhang: 0.04,
          position: { method: 'bottom', offset: 0 } }] },
      { type: 'bodytube', id: 'p5', length: 0.05, outerRadius: 0.03, thickness: 0.001 },
      { type: 'transition', id: 'p6', length: 0.1, foreRadius: 0.03, aftRadius: 0.02, thickness: 0.001,
        foreShoulderLength: 0.03, foreShoulderRadius: 0.029, foreShoulderThickness: 0.002, foreShoulderCapped: true },
    ] },
  ] satisfies { name: string; room: number; parts: ComponentNode[] }[])('W3G r3 stops at the shoulder of a $name', ({ parts, room }) => {
    const t: RocketTree = { components: [{ type: 'stage', children: parts }] };
    expect(measureMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(room, 10);
  });

  it.each([
    { name: 'narrow tube spans the seated face', section: { type: 'bodytube', outerRadius: 0.009, thickness: 0.002 }, length: 0.05, room: 0.54 },
    { name: 'solid tube ends within the overhang', section: { type: 'bodytube', outerRadius: 0.03, filled: true }, length: 0.03, room: 0.01 },
    { name: 'narrow transition spans the seated face', section: { type: 'transition', foreRadius: 0.007, aftRadius: 0.009, thickness: 0.001 }, length: 0.05, room: 0.54 },
    { name: 'filled transition ends within the overhang', section: { type: 'transition', foreRadius: 0.03, aftRadius: 0.02, filled: true }, length: 0.03, room: 0.01 },
    { name: 'transition closes at its aft tip', section: { type: 'transition', shape: 'conical', foreRadius: 0.028, aftRadius: 0, thickness: 0.001 }, length: 0.03, room: 0.01 },
    { name: 'open transition spans the seated face', section: { type: 'transition', foreRadius: 0.025, aftRadius: 0.02, thickness: 0.001 }, length: 0.05, room: 0.54 },
    { name: 'open tube spans the seated face', section: { type: 'bodytube', outerRadius: 0.03, thickness: 0.001 }, length: 0.05, room: 0.54 },
    { name: 'narrowing cone closes only behind the seated face', section: { type: 'transition', shape: 'conical', foreRadius: 0.014, aftRadius: 0, thickness: 0.001 }, length: 0.08, room: 0.54 },
    // The bore reaches the 9 mm motor radius 18 mm into the 40 mm band.
    { name: 'widening cone opens inside the band', section: { type: 'transition', shape: 'conical', foreRadius: 0.001, aftRadius: 0.021, thickness: 0.001 }, length: 0.04, room: 0.022 },
    { name: 'zero-wall base cone spans the seated face', section: { type: 'nosecone', shape: 'conical', aftRadius: 0.0381, thickness: 0 }, length: 0.23876, room: 0.54 },
    { name: 'base cone with a wall spans the seated face', section: { type: 'nosecone', shape: 'conical', aftRadius: 0.0381, thickness: 0.001 }, length: 0.23876, room: 0 },
  ] as const)('S4a-b1 checks airframe contact in the exposed overhang when a $name', ({ section, length, room }) => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'b1', length: 0.5, outerRadius: 0.03, children: [
        { type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.010, thickness: 0.001,
          motorOverhang: 0.04, position: { method: 'bottom', offset: 0 } },
      ] },
      { ...section, id: 'aft', name: 'Aft section', length },
    ] }] };
    const expected = { lengthM: expect.closeTo(room, 10), limitedBy: room === 0.54 ? 'the front of the airframe' : 'Aft section' };
    expect.soft(measureMotorRoom(t, 'mt')).toMatchObject(expected);
    const motor = balanceMotor();
    motor.spec.diameter = 0.018;
    motor.spec.length = 0.1;
    expect(measureMotorRoom(t, 'mt', motor.spec.diameter)).toMatchObject(expected);
    const warning = motorFitWarnings(t, [['mt', motor]]).find(w => w.key === 'MOTOR_TOO_LONG');
    if (room < motor.spec.length) {
      expect(warning).toMatchObject({ motorFit: { kind: 'estimated-room', limitM: expect.closeTo(room, 10) } });
    } else {
      expect(warning).toBeUndefined();
    }
  });

  it('stops at a clipped power transition that closes just inside its aft end', () => {
    const t = treeWith([], { outerRadius: 0.01, thickness: 0.001, motorOverhang: 0.05 });
    findIn(t, 'b1')['length'] = 0.3;
    t.components[0]!.children!.push({
      type: 'transition', id: 'aft', name: 'Clipped transition', length: 0.015,
      foreRadius: 0.019, aftRadius: 0.00202, thickness: 0.002, shape: 'power', shapeParameter: 0.5, clipped: true,
    });
    expect(measureMotorRoom(t, 'mt', 0.018)).toMatchObject({
      lengthM: expect.closeTo(0.035, 10), limitedBy: 'Clipped transition',
    });
  });

  it('keeps a closed sample when a clipped transition reopens at its stated aft radius', () => {
    // agy closure review: the clipped solver closes just inside the end while
    // the stated end radius (wider than the motor) passes the endpoint test.
    const t = treeWith([], { outerRadius: 0.01, thickness: 0.001, motorOverhang: 0.05 });
    findIn(t, 'b1')['length'] = 0.3;
    findIn(t, 'b1')['outerRadius'] = 0.1;
    t.components[0]!.children!.push({
      type: 'transition', id: 'aft', name: 'Clipped ellipsoid', length: 0.001,
      foreRadius: 0.1, aftRadius: 0.0337, thickness: 0.0245, shape: 'ellipsoid', clipped: true,
    });
    for (const diameter of [undefined, 0.018]) {
      expect(measureMotorRoom(t, 'mt', diameter)).toMatchObject({
        lengthM: expect.closeTo(0.049, 6), limitedBy: 'Clipped ellipsoid',
      });
    }
  });

  it('keeps the closed sample on Codex\'s 3 mm clipped ellipsoid with both end bores wider than the motor', () => {
    const t = treeWith([], { outerRadius: 0.004, thickness: 0.0005, motorOverhang: 0.05 });
    findIn(t, 'b1')['length'] = 0.3;
    findIn(t, 'b1')['outerRadius'] = 0.055;
    t.components[0]!.children!.push({
      type: 'transition', id: 'aft', name: 'Clipped ellipsoid', length: 0.003,
      foreRadius: 0.055, aftRadius: 0.01342, thickness: 0.01, shape: 'ellipsoid', clipped: true,
    });
    expect(measureMotorRoom(t, 'mt', 0.006)).toMatchObject({
      lengthM: expect.closeTo(0.047, 6), limitedBy: 'Clipped ellipsoid',
    });
  });

  it.each([
    { part: { type: 'centeringring', holedBulkhead: true, innerRadius: 0.003 }, room: 0.285, limitedBy: 'Forward bulkhead' },
    { part: { type: 'engineblock', thickness: 0.002 }, room: 0.285, limitedBy: 'Forward bulkhead' },
    { part: { type: 'centeringring', holedBulkhead: true, innerRadius: 0 }, room: 0.03, limitedBy: 'Aft stop' },
  ])('applies the block and holed-bulkhead rule behind a body-tube mount: $part.type, bore $part.innerRadius', ({ part, room, limitedBy }) => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'mt', motorMount: true, length: 0.3, outerRadius: 0.01,
        thickness: 0.001, motorOverhang: 0.04, children: [
          { type: 'bulkhead', id: 'stop', name: 'Forward bulkhead', length: 0.005,
            position: { method: 'top', offset: 0.05 } },
          { ...part, id: 'aftstop', name: 'Aft stop', length: 0.005, outerRadius: 0.009,
            position: { method: 'bottom', offset: 0.01 } },
        ] },
    ] }] } as unknown as RocketTree;
    expect(measureMotorRoom(t, 'mt', 0.018)).toMatchObject({ lengthM: expect.closeTo(room, 10), limitedBy });
  });

  it('skips a narrow open ring behind a body-tube motor mount', () => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'mt', motorMount: true, length: 0.3, outerRadius: 0.01,
        thickness: 0.001, motorOverhang: 0.04, children: [
          { type: 'bulkhead', id: 'stop', name: 'Forward bulkhead', length: 0.005,
            position: { method: 'top', offset: 0.05 } },
        ] },
      { type: 'bodytube', id: 'ring', name: 'Retainer ring', length: 0.004, outerRadius: 0.01, thickness: 0.003 },
    ] }] };
    for (const diameter of [undefined, 0.018]) {
      expect(measureMotorRoom(t, 'mt', diameter)).toMatchObject({
        lengthM: expect.closeTo(0.285, 10), limitedBy: 'Forward bulkhead',
      });
    }
  });

  it.each([
    { type: 'bodytube', outerRadius: 0.03, filled: true },
    { type: 'bodytube', outerRadius: 0.01, thickness: 0.002 },
    { type: 'transition', foreRadius: 0.04, aftRadius: 0.03, filled: true },
  ] satisfies ComponentNode[])('S4a-g1 stops at a solid or undersized airframe section ahead (%j)', section => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { ...section, id: 'plug', name: 'Obstruction', length: 0.1 },
      { type: 'bodytube', id: 'b1', length: 0.5, outerRadius: 0.03, children: [{
        type: 'innertube', id: 'mt', length: 0.2, outerRadius: 0.010, thickness: 0.001,
        position: { method: 'bottom', offset: 0 },
      }] },
    ] }] };
    expect(estimateMotorRoom(t, 'mt')).toMatchObject({ lengthM: expect.closeTo(0.5, 10), limitedBy: 'Obstruction' });
  });

  it.each([
    { outerRadius: 0.03, filled: true },
    { outerRadius: 0.01, thickness: 0.002 },
  ])('S4a-g1 stops at the fore end of a mount overlapping an obstructing tube (%j)', plug => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { ...plug, type: 'bodytube', id: 'plug', name: 'Obstruction', length: 0.1 },
      { type: 'bodytube', id: 'b1', length: 0.5, outerRadius: 0.03, children: [{
        type: 'innertube', id: 'mt', length: 0.51, outerRadius: 0.010, thickness: 0.001,
        motorMount: true, position: { method: 'bottom', offset: 0 },
      }] },
    ] }] };
    expect.soft(estimateMotorRoom(t, 'mt')).toMatchObject({ lengthM: expect.closeTo(0.51, 10), limitedBy: 'Obstruction' });
    const motor = balanceMotor();
    motor.spec.length = 0.55;
    motor.spec.diameter = 0.018;
    expect(motorFitWarnings(t, [['mt', motor]])).toEqual([expect.objectContaining({
      key: 'MOTOR_TOO_LONG',
      motorFit: { kind: 'estimated-room', actualM: 0.55, limitM: expect.closeTo(0.51, 10), limitedBy: 'Obstruction' },
    })]);
  });

  it.each([-0.5e-9, 0, 0.5e-9])('ignores a bulkhead flush with the mount aft end (%s m)', delta => {
    const r = estimateMotorRoom(treeWith([
      { type: 'bulkhead', id: 'near', name: 'Aft bulkhead', length: 0.01,
        position: { method: 'bottom', offset: delta } },
      { type: 'bulkhead', id: 'far', name: 'Forward bulkhead', length: 0.01,
        position: { method: 'bottom', offset: -0.1 } },
    ], { motorOverhang: 0.02 }), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.12, 10);
    expect(r.limitedBy).toBe('Forward bulkhead');
  });

  it('still counts a bulkhead whose aft face is more than 1 nm forward of the mount aft end', () => {
    const r = estimateMotorRoom(treeWith([
      { type: 'bulkhead', id: 'block', name: 'Real stop', length: 0.01,
        position: { method: 'bottom', offset: -2e-9 } },
    ], { motorOverhang: 0.02 }), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.020000002, 11);
    expect(r.limitedBy).toBe('Real stop');
  });

  it.each(['bulkhead', 'centeringring'])('excludes a %s exactly 1 nm forward in station coordinates', type => {
    const r = estimateMotorRoom(treeWith([
      { type, id: 'near', length: 0.01, holedBulkhead: type === 'centeringring', innerRadius: 0.004,
        position: { method: 'bottom', offset: -1e-9 } },
    ], { position: { method: 'top', offset: 0 } }), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.30, 10);
    expect(r.limitedBy).toBe('the front of the airframe');
  });

  it('keeps a flush engine block as the stop, leaving just the overhang', () => {
    const r = estimateMotorRoom(treeWith([
      { type: 'engineblock', id: 'block', name: 'Thrust ring', length: 0.01,
        position: { method: 'bottom', offset: 0 } },
    ], { motorOverhang: 0.02 }), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.02, 10);
    expect(r.limitedBy).toBe('Thrust ring');
  });

  it('returns null for Estimate but warns when a recess leaves no motor room', () => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'mt', length: 0.6, outerRadius: 0.03, motorOverhang: -0.02, children: [
        { type: 'bulkhead', id: 'block', length: 0.01, position: { method: 'top', offset: 0.57 } },
      ] },
    ] }] };
    const r = estimateMotorRoom(t, 'mt');
    expect(r).toBeNull();
    const motor = balanceMotor();
    motor.spec.length = 0.2;
    expect(motorFitWarnings(t, [['mt', motor]])).toEqual([
      expect.objectContaining({ key: 'MOTOR_TOO_LONG', message: expect.stringContaining('estimated room') }),
    ]);
  });

  it.each(['bulkhead', 'centeringring'].flatMap(type => [0.1, -0.1].map(separation => ({ type, separation }))))(
    'checks every $type copy spaced $separation m when estimating from aft', ({ type, separation }) => {
    const r = estimateMotorRoom(treeWith([
      { type, id: 'block', name: 'Repeated bulkhead', length: 0.01, outerRadius: 0.014,
        holedBulkhead: type === 'centeringring', innerRadius: 0.004,
        position: { method: 'top', offset: separation > 0 ? 0.04 : 0.34 },
        instanceCount: 2, instanceSeparation: separation },
    ], { position: { method: 'top', offset: 0.15 } }), 'mt')!;
    expect(r.lengthM).toBeCloseTo(separation > 0 ? 0.15 : 0.05, 10);
    expect(r.limitedBy).toBe('Repeated bulkhead');
  });

  it('passes through a descendant bulkhead copy whose hole fits the motor', () => {
    const r = estimateMotorRoom(treeWith([
      { type: 'centeringring', id: 'block', length: 0.01, outerRadius: 0.014,
        holedBulkhead: true, innerRadius: 0.0137, instanceCount: 2, instanceSeparation: -0.1,
        position: { method: 'top', offset: 0.34 } },
    ], { position: { method: 'top', offset: 0.15 }, thickness: 0.001 }), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.45, 10);
    expect(r.limitedBy).toBe('the front of the airframe');
  });

  it('runs PAST the mount tube when nothing is in the way', () => {
    // Owner ruling 2026-09-01b: "motors are allowed to be longer than the
    // motor mount tube. The motor mount tube merely provides a framework for
    // the motor to sit in." The 300 mm mount sits at the aft end of a 600 mm
    // airframe with nothing modelled in it, so the honest answer is 600 mm --
    // and `limitedBy` says so, which is the cue to model the ebay bulkhead.
    const r = estimateMotorRoom(treeWith([]), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.60, 9);
    expect(r.limitedBy).toBe('the front of the airframe');
  });

  it('adds the overhang the mount allows', () => {
    const r = estimateMotorRoom(treeWith([], { motorOverhang: 0.006 }), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.606, 9);
  });

  /**
   * The overhang is SIGNED and both signs count. schema.ts gives
   * `motorOverhang` smin −50 mm on both mount types, and a negative one is the
   * ordinary min-diameter build: the motor is recessed so a retainer cap can
   * close over its aft face. The aft datum the search measures forward from is
   * `mountAft + overhang`, so a recess makes the room SMALLER.
   *
   * Until v0.104 the term was `Math.max(0, overhang)`, which threw the negative
   * away silently — a mount at −20 mm reported 20 mm more room than it has, and
   * that number is what the "Max motor length" ⌾ button writes and what gates
   * the motor browser, so a case too long for the airframe was offered as
   * fitting. Written as a PAIR because the asymmetry is the defect: the
   * positive case already passed.
   */
  it('subtracts a NEGATIVE overhang — a recessed motor has less room, not the same', () => {
    const recessed = estimateMotorRoom(treeWith([], { motorOverhang: -0.02 }), 'mt')!;
    expect(recessed.lengthM).toBeCloseTo(0.58, 9);
    const flush = estimateMotorRoom(treeWith([]), 'mt')!;
    expect(recessed.lengthM, 'a recessed motor was given the flush-mount room')
      .toBeLessThan(flush.lengthM);
  });

  it('reports zero room when the recessed motor seats inside an engine block', () => {
    const t = treeWith([
      { id: 'eb', type: 'engineblock', name: 'Recess stop', length: 0.003, outerRadius: 0.0145,
        position: { method: 'top', offset: 0.279 } },
    ], { motorOverhang: -0.020 });
    expect(estimateMotorRoom(t, 'mt')).toBeNull();
    expect(measureMotorRoom(t, 'mt')).toMatchObject({ lengthM: 0, limitedBy: 'Recess stop' });
    expect(motorFitWarnings(t, [['mt', balanceMotor()]])).toContainEqual(expect.objectContaining({
      key: 'MOTOR_TOO_LONG', motorFit: expect.objectContaining({ limitM: 0 }),
    }));
  });

  it('stops at an engine block, measured to its AFT face', () => {
    // A 3 mm block 100 mm down from the tube's fore end: its aft face is at
    // 103 mm, leaving 197 mm of tube behind it.
    const r = estimateMotorRoom(treeWith([
      { id: 'eb', type: 'engineblock', name: 'Thrust ring', length: 0.003, outerRadius: 0.0145,
        position: { method: 'top', offset: 0.1 } },
    ]), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.197, 9);
    expect(r.limitedBy).toBe('Thrust ring');
  });

  it('takes the aftmost of several blockers', () => {
    const r = estimateMotorRoom(treeWith([
      { id: 'eb', type: 'engineblock', length: 0.003, position: { method: 'top', offset: 0.1 } },
      { id: 'bh', type: 'bulkhead', name: 'Ebay floor', length: 0.005, position: { method: 'top', offset: 0.15 } },
    ]), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.145, 9); // 0.30 − 0.155
    expect(r.limitedBy).toBe('Ebay floor');
  });

  it('ignores a centering ring — the motor passes through its bore', () => {
    const r = estimateMotorRoom(treeWith([
      { id: 'cr', type: 'centeringring', length: 0.003, position: { method: 'top', offset: 0.05 } },
      { id: 'tc', type: 'tubecoupler', length: 0.02, position: { method: 'top', offset: 0.2 } },
    ]), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.60, 9);
  });

  /**
   * Owner ruling, 2026-09-01, reversing this: *"For motor length estimation,
   * mass components are probably not an obstruction … I modeled the motor
   * retainer near the aft end of the rocket as a mass component in order to
   * ensure my CG was accurate. A motor retainer is designed to keep a motor in
   * place, not block it from being installed."*
   *
   * This test used to assert the opposite, on the reasoning that a mass
   * component is how an altimeter sled gets modelled. A mass component has no
   * bore and no radius, so nothing about it says a motor cannot pass — and
   * guessing that it cannot is what broke a real design.
   */
  it('does NOT count a mass component — a retainer is not an obstruction', () => {
    const r = estimateMotorRoom(treeWith([
      { id: 'ms', type: 'masscomponent', name: 'Retainer', length: 0.04, position: { method: 'bottom', offset: 0 } },
    ]), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.60, 9);
    expect(r.limitedBy).toBe('the front of the airframe');
  });

  it('reproduces the 4in Wildman Extreme, the design that exposed this', () => {
    // His own geometry, read out of `4in WM Extreme.rkt`: a 380mm motor mount
    // with a ZERO-LENGTH "Retainer" mass object 15mm up from the aft end. That
    // file is not in the repo (docs/ is gitignored), so the numbers live here.
    //
    // Measured against the old rule: 15.5mm, "limited by Retainer". The app was
    // telling him a 380mm mount had room for a 15mm motor — on a rocket that
    // flies 75mm hardware. Now 380.5mm, the mount's own length plus overhang.
    //
    // The mount is the whole airframe here, so this fixture also pins the case
    // where nothing forward is modelled: `limitedBy` names the airframe, not a
    // bulkhead, which is what tells the reader nothing was in the way.
    const mount = {
      id: 'mmt', type: 'bodytube', name: 'MMT', length: 0.380, motorMount: true,
      motorOverhang: 0.0005,
      children: [{
        id: 'ret', type: 'masscomponent', name: 'Retainer', length: 0,
        position: { method: 'bottom', offset: -0.015 },
      }],
    };
    const tree = { name: 'WM', components: [{ id: 's1', type: 'stage', children: [mount] }] };
    const r = estimateMotorRoom(tree as never, 'mmt')!;
    expect(r.lengthM * 1000).toBeCloseTo(380.5, 6);
    expect(r.limitedBy).toBe('the front of the airframe');
  });

  it('does not count recovery gear, which moves aside when a motor is loaded', () => {
    // Owner, same ruling: "things like parachutes and shock cords are not
    // obstructions because they move out of the way when you load a motor."
    // They have never blocked; this is here so they cannot quietly start.
    for (const type of ['parachute', 'streamer', 'shockcord']) {
      const r = estimateMotorRoom(treeWith([
        { id: 'r1', type, name: 'Chute', length: 0.05, position: { method: 'top', offset: 0 } },
      ]), 'mt')!;
      expect(r.lengthM, `${type} blocked the motor`).toBeCloseTo(0.60, 9);
    }
  });

  it('still stops at an engine block or a bulkhead, which exist to stop a motor', () => {
    const block = estimateMotorRoom(treeWith([
      { id: 'eb', type: 'engineblock', name: 'Thrust ring', length: 0.01, position: { method: 'top', offset: 0 } },
    ]), 'mt')!;
    expect(block.lengthM).toBeCloseTo(0.29, 9);
    expect(block.limitedBy).toBe('Thrust ring');
  });

  it('returns null for an unknown mount, and for one with no room left', () => {
    expect(estimateMotorRoom(treeWith([]), 'nope')).toBeNull();
    expect(estimateMotorRoom(treeWith([
      { id: 'bh', type: 'bulkhead', length: 0.29, position: { method: 'top', offset: 0 } },
    ], { motorOverhang: -0.02 }), 'mt')).toBeNull();
  });

  /**
   * Owner ruling, 2026-09-01b: *"motors are allowed to be longer than the motor
   * mount tube. The motor mount tube merely provides a framework for the motor
   * to sit in — motors are frequently longer than the motor mount tube. In most
   * dual deploy rockets, the first real obstruction that stops a motor is the
   * aft bulkhead on the electronics bay."*
   */
  describe('walking forward out of the mount', () => {
    /** Nose cone, ebay tube, booster tube; the mount sits at the booster's tail. */
    const dualDeploy = (ebayChildren: Record<string, unknown>[] = []) => ({
      name: 'DD',
      components: [{
        id: 's1', type: 'stage',
        children: [
          { id: 'nc', type: 'nosecone', name: 'Nose cone', length: 0.30, aftRadius: 0.05 },
          { id: 'eb', type: 'bodytube', name: 'Ebay', length: 0.20, outerRadius: 0.05, children: ebayChildren },
          {
            id: 'bt', type: 'bodytube', name: 'Booster', length: 1.00, outerRadius: 0.05,
            children: [{
              id: 'mt', type: 'innertube', name: 'MMT', length: 0.30, outerRadius: 0.0387,
              position: { method: 'bottom', offset: 0 },
            }],
          },
        ],
      }],
    } as unknown as RocketTree);

    it("stops at the ebay's aft bulkhead, which is the real obstruction", () => {
      // The bulkhead sits at the ebay's aft end: station 0.30 + 0.20 = 0.50.
      // The mount's aft end is at the tail, 1.50. So 1.00 m of motor room —
      // more than three times the 300 mm mount, which is the point.
      const r = estimateMotorRoom(dualDeploy([
        { id: 'bh', type: 'bulkhead', name: 'Ebay floor', length: 0.006,
          position: { method: 'bottom', offset: 0 } },
      ]), 'mt')!;
      expect(r.lengthM).toBeCloseTo(1.00, 9);
      expect(r.limitedBy).toBe('Ebay floor');
    });

    it('a motor may be longer than its own mount tube', () => {
      const r = estimateMotorRoom(dualDeploy([
        { id: 'bh', type: 'bulkhead', name: 'Ebay floor', length: 0.006,
          position: { method: 'bottom', offset: 0 } },
      ]), 'mt')!;
      const mountLength = 0.30;
      expect(r.lengthM, 'the mount tube is still capping the answer')
        .toBeGreaterThan(mountLength);
    });

    it('stops at the nose cone when nothing inside is modelled', () => {
      // No bulkhead anywhere: the motor can reach the back of the nose cone,
      // which it cannot enter. 1.50 − 0.30 = 1.20.
      const r = estimateMotorRoom(dualDeploy(), 'mt')!;
      expect(r.lengthM).toBeCloseTo(1.20, 9);
      expect(r.limitedBy).toBe('Nose cone');
    });

    it('never crosses a stage boundary — a booster cannot load into the sustainer', () => {
      // Sustainer with a bulkhead of its own, then a booster stage. The
      // booster's motor must stop at its own stage's fore end, not run up
      // into the stage above it, because they separate in flight.
      const tree = {
        name: 'Two stage',
        components: [
          {
            id: 'sus', type: 'stage', name: 'Sustainer',
            children: [
              { id: 'nc', type: 'nosecone', name: 'Nose cone', length: 0.20, aftRadius: 0.04 },
              { id: 'st', type: 'bodytube', name: 'Sustainer tube', length: 0.50, outerRadius: 0.04 },
            ],
          },
          {
            id: 'boo', type: 'stage', name: 'Booster',
            children: [{
              id: 'bt', type: 'bodytube', name: 'Booster tube', length: 0.40, outerRadius: 0.04,
              children: [{
                id: 'mt', type: 'innertube', name: 'MMT', length: 0.20, outerRadius: 0.029,
                position: { method: 'bottom', offset: 0 },
              }],
            }],
          },
        ],
      } as unknown as RocketTree;
      const r = estimateMotorRoom(tree, 'mt')!;
      expect(r.lengthM, 'the walk ran up into the sustainer').toBeCloseTo(0.40, 9);
      expect(r.limitedBy).toBe('the front of the airframe');
    });

    it('stops at a transition that narrows going forward', () => {
      const tree = {
        name: 'Reducer',
        components: [{
          id: 's1', type: 'stage',
          children: [
            { id: 'up', type: 'bodytube', name: 'Upper', length: 0.30, outerRadius: 0.03 },
            { id: 'tr', type: 'transition', name: 'Reducer', length: 0.05, foreRadius: 0.03, aftRadius: 0.05 },
            {
              id: 'lo', type: 'bodytube', name: 'Lower', length: 0.50, outerRadius: 0.05,
              children: [{
                id: 'mt', type: 'innertube', name: 'MMT', length: 0.20, outerRadius: 0.0387,
                position: { method: 'bottom', offset: 0 },
              }],
            },
          ],
        }],
      } as unknown as RocketTree;
      const r = estimateMotorRoom(tree, 'mt')!;
      // A 38.2 mm case radius plus a 2 mm wall meets the profile 24.5 mm
      // forward of the aft opening, beyond the 500 mm lower tube.
      expect(r.lengthM).toBeCloseTo(0.5245, 9);
      expect(r.limitedBy).toBe('Reducer');
    });

    it('ignores a transition that OPENS going forward', () => {
      const tree = {
        name: 'Boat tail',
        components: [{
          id: 's1', type: 'stage',
          children: [
            { id: 'up', type: 'bodytube', name: 'Upper', length: 0.30, outerRadius: 0.05 },
            { id: 'tr', type: 'transition', name: 'Boat tail', length: 0.05, foreRadius: 0.05, aftRadius: 0.03 },
            {
              id: 'lo', type: 'bodytube', name: 'Lower', length: 0.50, outerRadius: 0.03,
              children: [{
                id: 'mt', type: 'innertube', name: 'MMT', length: 0.20, outerRadius: 0.028,
                position: { method: 'bottom', offset: 0 },
              }],
            },
          ],
        }],
      } as unknown as RocketTree;
      const r = estimateMotorRoom(tree, 'mt')!;
      expect(r.lengthM).toBeCloseTo(0.85, 9);
      expect(r.limitedBy).toBe('the front of the airframe');
    });

    it('ignores a bulkhead that is AFT of where the motor seats', () => {
      // A bulkhead behind the motor's own aft face cannot be in its way.
      const r = estimateMotorRoom({
        name: 'R',
        components: [{
          id: 's1', type: 'stage',
          children: [{
            id: 'bt', type: 'bodytube', length: 0.60, outerRadius: 0.05,
            children: [
              { id: 'mt', type: 'innertube', length: 0.30, outerRadius: 0.0387,
                position: { method: 'top', offset: 0 } },
              { id: 'bh', type: 'bulkhead', name: 'Tail plate', length: 0.005,
                position: { method: 'bottom', offset: 0 } },
            ],
          }],
        }],
      } as unknown as RocketTree, 'mt')!;
      expect(r.lengthM).toBeCloseTo(0.30, 9);
      expect(r.limitedBy).toBe('the front of the airframe');
    });
  });

  it('gives each mount in a stage its own room — a sibling mount is not in the way', () => {
    // Both mounts at the TOP of the tube, stated: an inner tube with no
    // position flies flush with the bottom (position.ts positionOf), where
    // either motor could reach the front of the airframe. Each figure is that
    // mount's own Max motor length estimate (v0.144); there is no stage figure.
    const top = { method: 'top', offset: 0 };
    const tree = {
      name: 'R',
      components: [{
        id: 's1', type: 'stage',
        children: [{
          id: 'b1', type: 'bodytube', length: 0.6, outerRadius: 0.05,
          children: [
            { id: 'm1', type: 'innertube', length: 0.30, outerRadius: 0.0145, position: top },
            { id: 'm2', type: 'innertube', length: 0.18, outerRadius: 0.0145, position: top },
          ],
        }],
      }],
    } as unknown as RocketTree;
    for (const [id, lengthM] of [['m1', 0.30], ['m2', 0.18]] as const) {
      const r = estimateMotorRoom(tree, id)!;
      expect(r.lengthM, id).toBeCloseTo(lengthM, 9);
      expect(r.limitedBy, id).toBe('the front of the airframe');
    }
  });
});

/**
 * PODS AND STRAP-ONS (audit 2026-09-22, rows 359 and 360). A pod set or a
 * strap-on ring is its own airframe beside the core: its nose cone and its
 * bulkheads cannot stop a core motor, and the core's cannot stop a pod's. The
 * search used to span every frame in the stage, so a pod's nose cone "limited"
 * the core motor — measured 1.00 m without the pod, 0.30 m with it — and since
 * the minimum over a stage's mounts then fed Room for and Estimate, the motor
 * browser was filtered by a stop no motor in the stage ever meets. And inside a
 * pod the chain did not stack, so a pod mount measured from the wrong place.
 *
 * Since v0.144 there is no stage figure: each mount has its own Max motor
 * length (motorLength.ts), and its own figure is its Room for and what its
 * Estimate writes. So the core and a pod each keep their own room, named by
 * their own stop.
 */
describe('a pod set or strap-on is its own airframe', () => {
  /** The dual-deploy core of the tests above, with a ring on the booster tube. */
  const withRing = (type: 'podset' | 'parallelstage', ebayBulkhead = true, podNose = true) => ({
    name: 'Pods',
    components: [{
      id: 's1', type: 'stage',
      children: [
        { id: 'nc', type: 'nosecone', name: 'Nose cone', length: 0.30, aftRadius: 0.05 },
        {
          id: 'eb', type: 'bodytube', name: 'Ebay', length: 0.20, outerRadius: 0.05,
          children: ebayBulkhead ? [{
            id: 'bh', type: 'bulkhead', name: 'Ebay floor', length: 0.006, position: { method: 'bottom', offset: 0 },
          }] : [],
        },
        {
          id: 'bt', type: 'bodytube', name: 'Booster', length: 1.00, outerRadius: 0.05,
          children: [
            {
              id: 'mt', type: 'innertube', name: 'MMT', length: 0.30, outerRadius: 0.0387,
              position: { method: 'bottom', offset: 0 },
            },
            {
              id: 'pods', type, name: type === 'podset' ? 'Pods' : 'Strap-ons', instanceCount: 2,
              position: { method: 'bottom', offset: 0 },
              children: [
                ...(podNose ? [{ id: 'pn', type: 'nosecone', name: 'Pod nose', length: 0.08, aftRadius: 0.02 }] : []),
                { id: 'pt1', type: 'bodytube', name: 'Pod tube 1', length: 0.20, outerRadius: 0.02, children: [
                  { id: 'pbh', type: 'bulkhead', name: 'Pod bulkhead', length: 0.005, position: { method: 'top', offset: 0 } },
                ] },
                { id: 'pt2', type: 'bodytube', name: 'Pod tube 2', length: 0.25, outerRadius: 0.02, children: [
                  { id: 'pm', type: 'innertube', name: 'Pod MMT', length: 0.10, outerRadius: 0.012,
                    position: { method: 'bottom', offset: 0 } },
                ] },
              ],
            },
          ],
        },
      ],
    }],
  } as unknown as RocketTree);

  for (const type of ['podset', 'parallelstage'] as const) {
    it(`a ${type}'s nose cone and bulkhead do not block the core motor`, () => {
      // Without the ring this core has 1.00 m to the ebay floor (above); the
      // pod's nose sits 0.47 m forward of the tail and its bulkhead 0.39 m.
      const r = estimateMotorRoom(withRing(type), 'mt')!;
      expect(r.lengthM).toBeCloseTo(1.00, 9);
      expect(r.limitedBy).toBe('Ebay floor');
    });

    it(`a ${type} mount stops at its own bulkhead, not the core's`, () => {
      // The pod is 0.08 + 0.20 + 0.25 = 0.53 m long, aft-flush with the core's
      // 1.50 m tail: it starts at 0.97. Its first tube starts at 1.05, so the
      // bulkhead at its top has its aft face at 1.055; the mount's aft end is
      // the pod's, 1.50. The core's ebay floor at 0.50 is not in this airframe.
      const r = estimateMotorRoom(withRing(type), 'pm')!;
      expect(r.lengthM).toBeCloseTo(0.445, 9);
      expect(r.limitedBy).toBe('Pod bulkhead');
    });
  }

  it('a pod mount runs to its own nose cone when nothing else is in the way', () => {
    // The chain STACKS inside the pod: the pod nose's aft end is at 0.97 + 0.08
    // = 1.05, not at the pod's start — 0.45 m of room, not 0.53 or less.
    const t = withRing('podset', true);
    const podTube1 = findIn(t, 'pt1');
    podTube1.children = [];
    const r = estimateMotorRoom(t, 'pm')!;
    expect(r.lengthM).toBeCloseTo(0.45, 9);
    expect(r.limitedBy).toBe('Pod nose');
  });

  it('a pod with no nose cone runs to its own front, never the core’s', () => {
    const t = withRing('podset', false, false);
    findIn(t, 'pt1').children = [];
    // The pod is 0.45 m long and aft-flush: it starts at 1.05.
    const r = estimateMotorRoom(t, 'pm')!;
    expect(r.lengthM).toBeCloseTo(0.45, 9);
    expect(r.limitedBy).toBe('the front of the pod');
  });
});

/**
 * A STOP HAS TO BE IN THIS MOTOR'S WAY (audit 2026-09-30). The search counted
 * every engine block in the mount's airframe, so a thrust ring inside a SHORTER
 * outboard tube beside the core mount stopped the core motor too: 0.175 m "to
 * engine block" on a 0.6 m airframe whose core has 0.6 m. That figure is the
 * core's Room for, what ⌾ Estimate writes into Max motor length, and what the
 * motor browser's "only motors that fit" filter and Batch read — so it hid
 * motors that fit, on a common high-power layout.
 *
 * A part inside a tube is confined to that tube's bore; a block or bulkhead
 * stops this motor only where its section covers part of the motor's.
 */
describe('a stop counts only where it is in this motor’s way', () => {
  /**
   * A 0.6 m airframe (48 mm bore) with a 0.30 m core mount on the axis and a
   * 0.18 m outboard mount 30 mm off it, both aft-flush. Each mount's bore is
   * 14 mm in radius, and the two tubes do not touch (30 mm apart, 29 mm of
   * tube between their centres).
   */
  const coreAndOutboard = (parts: {
    core?: Record<string, unknown>[];
    outboard?: Record<string, unknown>[];
    airframe?: Record<string, unknown>[];
  } = {}) => ({
    name: 'Core and outboard',
    components: [{
      id: 's1', type: 'stage',
      children: [{
        id: 'af', type: 'bodytube', name: 'Airframe', length: 0.6, outerRadius: 0.05, thickness: 0.002,
        children: [
          {
            id: 'core', type: 'innertube', name: 'Core MMT', length: 0.30, outerRadius: 0.0145, thickness: 0.0005,
            position: { method: 'bottom', offset: 0 }, children: parts.core ?? [],
          },
          {
            id: 'ob', type: 'innertube', name: 'Outboard MMT', length: 0.18, outerRadius: 0.0145, thickness: 0.0005,
            radialPosition: 0.03, radialDirection: 0,
            position: { method: 'bottom', offset: 0 }, children: parts.outboard ?? [],
          },
          ...(parts.airframe ?? []),
        ],
      }],
    }],
  } as unknown as RocketTree);

  /** A 5 mm engine block `offset` down from the front of whatever it sits in. */
  const block = (id: string, name: string, offset: number, thickness = 0.003) => ({
    id, type: 'engineblock', name, length: 0.005, thickness, position: { method: 'top', offset },
  });

  it('an engine block in the OUTBOARD mount does not stop the core motor — the audit case', () => {
    // The outboard block's aft face is at 0.42 + 0.005 = 0.425. The core's
    // motor never enters the outboard tube, so it runs the whole airframe.
    const tree = coreAndOutboard({ outboard: [block('obeb', 'Outboard thrust ring', 0)] });
    const core = estimateMotorRoom(tree, 'core')!;
    expect(core.lengthM, 'the outboard tube’s block stopped the core motor').toBeCloseTo(0.60, 9);
    expect(core.limitedBy).toBe('the front of the airframe');
    // …and the block still stops the motor it belongs to.
    const outboard = estimateMotorRoom(tree, 'ob')!;
    expect(outboard.lengthM).toBeCloseTo(0.175, 9);
    expect(outboard.limitedBy).toBe('Outboard thrust ring');
  });

  it('an engine block in the core mount still stops the core motor, and only that one', () => {
    // Its aft face is at 0.30 + 0.05 + 0.005 = 0.355: 0.245 m of room.
    const tree = coreAndOutboard({ core: [block('ceb', 'Core thrust ring', 0.05)] });
    const core = estimateMotorRoom(tree, 'core')!;
    expect(core.lengthM).toBeCloseTo(0.245, 9);
    expect(core.limitedBy).toBe('Core thrust ring');
    const outboard = estimateMotorRoom(tree, 'ob')!;
    expect(outboard.lengthM, 'the core tube’s block stopped the outboard motor').toBeCloseTo(0.60, 9);
    expect(outboard.limitedBy).toBe('the front of the airframe');
  });

  it('a ring on the airframe stops only the motors its section reaches', () => {
    // Hung on the airframe, the kernel sizes a block to the airframe's 48 mm
    // bore and makes it a ring `thickness` deep — here 12 mm, so its hole is
    // 36 mm in radius. The core motor (14 mm, on the axis) passes through it;
    // the outboard motor reaches 30 + 14 = 44 mm off the axis and hits it.
    // Its aft face is at 0.105.
    const tree = coreAndOutboard({ airframe: [block('ring', 'Forward ring', 0.1, 0.012)] });
    const core = estimateMotorRoom(tree, 'core')!;
    expect(core.lengthM, 'a motor that fits through the ring’s hole was stopped by it').toBeCloseTo(0.60, 9);
    expect(core.limitedBy).toBe('the front of the airframe');
    const outboard = estimateMotorRoom(tree, 'ob')!;
    expect(outboard.lengthM).toBeCloseTo(0.495, 9);
    expect(outboard.limitedBy).toBe('Forward ring');
  });

  it('a block on the airframe deep enough to cover the axis stops the core motor', () => {
    const tree = coreAndOutboard({ airframe: [block('plate', 'Thrust plate', 0.1, 0.048)] });
    const core = estimateMotorRoom(tree, 'core')!;
    expect(core.lengthM).toBeCloseTo(0.495, 9);
    expect(core.limitedBy).toBe('Thrust plate');
  });

  it('a bulkhead on the airframe still stops every motor in it', () => {
    const tree = coreAndOutboard({
      airframe: [{ id: 'bh', type: 'bulkhead', name: 'Ebay floor', length: 0.005, position: { method: 'top', offset: 0.1 } }],
    });
    for (const id of ['core', 'ob']) {
      const r = estimateMotorRoom(tree, id)!;
      expect(r.lengthM, id).toBeCloseTo(0.495, 9);
      expect(r.limitedBy, id).toBe('Ebay floor');
    }
  });

  /**
   * A BULKHEAD WITH A HOLE (format audit row 26). A `.rkt` bulkhead the file
   * gives a hole — an eyebolt's, a baffle's — opens as a centering ring with
   * that bore, so it weighs what RockSim weighs, and carries `holedBulkhead`
   * (rocksimFile.ts). It is still the wall it was: read as a plain ring, LifeProof
   * Rocket Upward.rkt's aft e-bay bulkhead, with a 6.35 mm eyebolt hole, let
   * the estimate run on to the nose cone, 2.397 m of room where 0.994 m is true.
   * Its hole counts as an engine block's does, so one wide enough for a motor
   * does not stop that motor.
   */
  it('a holed bulkhead stops the motors its hole is too small for, and only those', () => {
    const holed = (innerRadius: number, extra: Record<string, unknown> = { holedBulkhead: true }) => ({
      id: 'hb', type: 'centeringring', name: 'Aft e-bay bulkhead', length: 0.005, outerRadius: 0.048, innerRadius,
      position: { method: 'top', offset: 0.1 }, ...extra,
    });
    // An eyebolt's 6.35 mm hole: both 28 mm motors hit the plate.
    const eyebolt = coreAndOutboard({ airframe: [holed(0.003175)] });
    for (const id of ['core', 'ob']) {
      const r = estimateMotorRoom(eyebolt, id)!;
      expect(r.lengthM, `${id}: a bulkhead with an eyebolt hole let the motor through`).toBeCloseTo(0.495, 9);
      expect(r.limitedBy, id).toBe('Aft e-bay bulkhead');
    }
    // A 40 mm hole: the core motor (14 mm, on the axis) passes through it; the
    // outboard one reaches 30 + 14 = 44 mm off the axis and hits the plate.
    const wide = coreAndOutboard({ airframe: [holed(0.02)] });
    const core = estimateMotorRoom(wide, 'core')!;
    expect(core.lengthM, 'a motor that fits through the hole was stopped by it').toBeCloseTo(0.60, 9);
    expect(core.limitedBy).toBe('the front of the airframe');
    expect(estimateMotorRoom(wide, 'ob')!.lengthM).toBeCloseTo(0.495, 9);
    // A centering ring that never was a bulkhead is still not a stop, however
    // small its bore (owner ruling 2026-09-01b; motorRoom.ts).
    const ring = coreAndOutboard({ airframe: [holed(0.003175, {})] });
    for (const id of ['core', 'ob']) expect(estimateMotorRoom(ring, id)!.lengthM, id).toBeCloseTo(0.60, 9);
  });

  it('a block inside a tube IN LINE ahead of the mount still stops it — the section decides, not the parent', () => {
    // A second tube on the axis, ahead of the core mount: the core's motor
    // leaves its own tube at 0.30 and runs on into this one, whose block has
    // its aft face at 0.155 — 0.445 m of room. Counting only the mount's own
    // blocks would have run the motor straight through it.
    const tree = coreAndOutboard({
      airframe: [{
        id: 'ext', type: 'innertube', name: 'Extension', length: 0.10, outerRadius: 0.0145, thickness: 0.0005,
        position: { method: 'top', offset: 0.15 },
        children: [{ id: 'exteb', type: 'engineblock', name: 'Extension block', length: 0.005, position: { method: 'top', offset: 0 } }],
      }],
    });
    const core = estimateMotorRoom(tree, 'core')!;
    expect(core.lengthM).toBeCloseTo(0.445, 9);
    expect(core.limitedBy).toBe('Extension block');
    // The outboard tube is beside both, so neither block is in its way.
    expect(estimateMotorRoom(tree, 'ob')!.lengthM).toBeCloseTo(0.60, 9);
  });
});

/**
 * AN AUTOMATIC TRANSITION RADIUS (audit 2026-09-22, row 371). A transition's
 * absent radius is AUTOMATIC in the kernel: the fore end takes the previous
 * chain member's aft radius and the aft end the next member's fore radius
 * (`Transition.getAutoForeRadius` / `getAutoAftRadius`). `narrowsForward` read
 * an absent radius as 0, so a reducer whose aft radius follows the wider tube
 * behind it was read as opening forward — measured 1.05 m where 0.60 m is true.
 */
describe('a transition with an automatic radius', () => {
  const reducer = (tr: Record<string, unknown>) => ({
    name: 'Auto',
    components: [{
      id: 's1', type: 'stage',
      children: [
        { id: 'up', type: 'bodytube', name: 'Upper', length: 0.40, outerRadius: 0.02 },
        { id: 'tr', type: 'transition', name: 'Reducer', length: 0.05, ...tr },
        {
          id: 'lo', type: 'bodytube', name: 'Lower', length: 0.60, outerRadius: 0.03,
          children: [{
            id: 'mt', type: 'innertube', name: 'MMT', length: 0.20, outerRadius: 0.02,
            position: { method: 'bottom', offset: 0 },
          }],
        },
      ],
    }],
  } as unknown as RocketTree);

  it('reads an automatic aft radius from the tube behind it — a reducer still stops the motor', () => {
    const r = estimateMotorRoom(reducer({ foreRadius: 0.02 }), 'mt')!;
    expect(r.lengthM).toBeCloseTo(0.6425, 9);
    expect(r.limitedBy).toBe('Reducer');
  });

  it('reads an automatic fore radius from the tube in front of it', () => {
    // Fore automatic = the 20 mm upper tube, aft 30 mm: narrows going forward.
    expect(estimateMotorRoom(reducer({ aftRadius: 0.03 }), 'mt')!.limitedBy).toBe('Reducer');
    // Both automatic: 20 mm in front, 30 mm behind — still a reducer.
    expect(estimateMotorRoom(reducer({}), 'mt')!.lengthM).toBeCloseTo(0.6425, 9);
  });

  it('does not stop at a transition that really opens forward, radii automatic', () => {
    // Swap the tubes: 30 mm in front, 20 mm behind. The fore radius is
    // automatic (30 mm); read as 0 it looked like a reducer and cut the room.
    const t = reducer({ aftRadius: 0.02 });
    const [up, , lo] = t.components[0]!.children!;
    up!['outerRadius'] = 0.03;
    lo!['outerRadius'] = 0.02;
    findIn(t, 'mt')['outerRadius'] = 0.018;
    const r = estimateMotorRoom(t, 'mt')!;
    expect(r.lengthM).toBeCloseTo(1.05, 9);
    expect(r.limitedBy).toBe('the front of the airframe');
  });
});

/**
 * A SOLID minimum-diameter mount (Solid (filled)) has no bore — the kernel's
 * BodyTube.getMotorMountDiameter is 0 — so no motor goes in it and there is no
 * room to estimate. Measured through the wall it states it had a 28 mm motor
 * section; with no bore at all, a section of radius 0 slipped past a bulkhead
 * on the axis and the estimate ran on to the nose cone.
 */
describe('a solid mount has no room for a motor', () => {
  const rocket = (filled: boolean) => ({
    name: 'Rod',
    components: [{
      id: 's1', type: 'stage',
      children: [
        { id: 'nc', type: 'nosecone', name: 'Nose cone', length: 0.10, aftRadius: 0.015 },
        {
          id: 'fw', type: 'bodytube', name: 'Payload', length: 0.30, outerRadius: 0.015, thickness: 0.001,
          children: [{ id: 'bh', type: 'bulkhead', name: 'Floor', length: 0.005, position: { method: 'bottom', offset: 0 } }],
        },
        {
          id: 'mm', type: 'bodytube', name: 'Mount', length: 0.30, outerRadius: 0.015, thickness: 0.001,
          motorMount: true, ...(filled ? { filled: true } : {}),
        },
      ],
    }],
  } as unknown as RocketTree);

  it('hollow, the motor runs forward to the bulkhead ahead', () => {
    expect(estimateMotorRoom(rocket(false), 'mm')).toMatchObject({ lengthM: expect.closeTo(0.30, 9), limitedBy: 'Floor' });
  });

  it('solid, there is none', () => {
    expect(estimateMotorRoom(rocket(true), 'mm')).toBeNull();
  });

  it('and the field is told why: Solid (filled), or a wall that fills the tube', () => {
    // Both give no room, and the Max motor length field blamed the mount's
    // length, position and overhang for it.
    const mount = (extra: Record<string, unknown>) => ({
      id: 'mm', type: 'bodytube', length: 0.3, outerRadius: 0.015, thickness: 0.001, motorMount: true, ...extra,
    } as ComponentNode);
    expect(noBoreReason(mount({}))).toBeNull();
    expect(noBoreReason(mount({ filled: true }))).toBe('solid');
    expect(noBoreReason(mount({ thickness: 0.015 }))).toBe('wall');
    expect(noBoreReason({ ...mount({ thickness: 0.016 }), type: 'innertube' } as ComponentNode)).toBe('wall');
    // A case airframe's bore is its outside, whatever else it says.
    expect(noBoreReason(mount({ filled: true, caseAirframe: true }))).toBeNull();
  });
});

describe('resolved transition ends and enclosing shells', () => {
  it.each([false, true])('keeps room through a flush 54/29 mm boat tail (filled=%s)', filled => {
    const t: RocketTree = { components: [{ type: 'stage', children: [{
      type: 'bodytube', id: 'body', length: 0.6, outerRadius: 0.027, children: [{
        type: 'innertube', id: 'mt', length: 0.15, outerRadius: 0.0155, thickness: 0.0005,
        position: { method: 'bottom', offset: 0.05 },
        children: [{ type: 'engineblock', id: 'block', length: 0.0001, position: { method: 'top', offset: -0.15 } }],
      }],
    }, { type: 'transition', id: 'tail', shape: 'conical', length: 0.05, foreRadius: 0.027, aftRadius: 0.0155,
      thickness: 0.002, filled }] }] };
    expect(estimateMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(0.2999, 9);
  });
  it.each([0.07, 0.1, 0.2].flatMap(length => [0, -1e-7].map(offset => ({ length, offset }))))(
    'keeps room through the app-default boat-tail walls ($length m nose, $offset m recess)', ({ length, offset }) => {
    const t: RocketTree = { components: [{ type: 'stage', children: [
      { type: 'nosecone', id: 'nose', length, aftRadius: 0.0335 },
      { type: 'bodytube', id: 'body', length: 0.6, outerRadius: 0.0335 },
      { ...defaultParams('transition'), type: 'transition', id: 'tail', length: 0.08, foreRadius: 0.0335, aftRadius: 0.0205,
        children: [{ ...defaultParams('innertube'), type: 'innertube', id: 'mt', outerRadius: 0.0205,
          position: { method: 'bottom', offset } }] },
    ] }] };
    expect(estimateMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(0.68 + offset, 9);
  });
  it.each(['fore', 'aft'] as const)('refuses an enclosing transition with an unresolved %s radius', (side) => {
    const shell: ComponentNode = { type: 'transition', id: 'shell', length: 0.15,
      thickness: 0.002, ...(side === 'fore' ? { aftRadius: 0.045 } : { foreRadius: 0.045 }),
      children: [{ type: 'innertube', id: 'mt', length: 0.1, outerRadius: 0.01,
        thickness: 0.001, position: { method: 'bottom', offset: 0 } }] };
    const neighbour: ComponentNode = { type: 'transition', id: 'neighbour', length: 0.05,
      ...(side === 'fore' ? { foreRadius: 0.02 } : { aftRadius: 0.02 }) };
    const t: RocketTree = { name: 'Unknown shell', components: [{ type: 'stage',
      children: side === 'fore' ? [neighbour, shell] : [shell, neighbour] }] };
    expect(estimateMotorRoom(t, 'mt')).toBeNull();
    shell.children![0]!['motorOverhang'] = 0.005;
    expect(estimateMotorRoom(t, 'mt')).toBeNull();
  });

  it.each(['fore', 'aft'] as const)('uses a flush coaxial sleeve for the automatic %s radius', (side) => {
    const host: ComponentNode = { id: 'host', type: 'bodytube', length: 0.4,
      outerRadius: side === 'fore' ? 0.02 : 0.015, children: [{
        type: 'podset', radiusMethod: 'coaxial', instanceCount: 1,
        position: { method: side === 'fore' ? 'bottom' : 'top', offset: 0 },
        children: [{ type: 'bodytube', length: 0.1, outerRadius: side === 'fore' ? 0.05 : 0.038 }],
      }] };
    const tr: ComponentNode = { id: 'tr', type: 'transition', length: 0.05,
      ...(side === 'fore' ? { aftRadius: 0.03 } : { foreRadius: 0.02 }) };
    const mountTube: ComponentNode = { type: 'bodytube', length: 0.6, outerRadius: 0.03,
      children: [{ id: 'mt', type: 'innertube', length: 0.2, outerRadius: 0.01,
        position: { method: 'bottom', offset: 0 } }] };
    const t: RocketTree = { name: 'Sleeve', components: [{ type: 'stage',
      children: side === 'fore' ? [host, tr, mountTube] : [tr, { ...host, length: 0.6, children: [...host.children!, ...mountTube.children!] }] }] };
    const explicit = structuredClone(t);
    findIn(explicit, 'tr')[`${side}Radius`] = side === 'fore' ? 0.05 : 0.038;
    expect(estimateMotorRoom(t, 'mt')).toEqual(estimateMotorRoom(explicit, 'mt'));
    expect(estimateMotorRoom(t, 'mt')!.lengthM).toBeCloseTo(side === 'fore' ? 1.05 : 0.65, 9);
  });

  it('resolves an inline pod transition from its enclosing tube', () => {
    const t = treeWith([]);
    const host = findIn(t, 'b1');
    host['outerRadius'] = 0.015;
    host.children = [{ id: 'pod', type: 'podset', radiusMethod: 'coaxial',
      position: { method: 'top', offset: 0.1 }, children: [
        { id: 'tr', type: 'transition', length: 0.05, aftRadius: 0.02 },
        { type: 'bodytube', length: 0.3, outerRadius: 0.02,
          children: [{ id: 'mt', type: 'innertube', length: 0.1, outerRadius: 0.01,
            position: { method: 'bottom', offset: 0 } }] },
      ] }];
    const explicit = structuredClone(t);
    findIn(explicit, 'tr')['foreRadius'] = 0.015;
    expect(estimateMotorRoom(t, 'mt')).toEqual(estimateMotorRoom(explicit, 'mt'));
    expect(estimateMotorRoom(t, 'mt')!.lengthM).toBeCloseTo(0.35, 9);
  });

  it.each(['transition', 'nosecone'] as const)('bounds room at the mount fore end inside a filled enclosing %s', (type) => {
    const t = { components: [{ type, id: 'shell', filled: true, length: 0.15,
      foreRadius: 0.02, aftRadius: 0.045, shape: 'conical', children: [{
        type: 'innertube', id: 'mt', length: 0.1, outerRadius: 0.01,
        position: { method: 'bottom', offset: 0 }, motorOverhang: 0.005,
      }] }] } as RocketTree;
    expect(estimateMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(0.105, 9);
  });
  it.each(['transition', 'nosecone'] as const)('bounds motor room at the enclosing %s inner profile', (type) => {
    const t = { components: [{ type, id: 'shell', length: 0.15, thickness: 0.002,
      foreRadius: 0.02, aftRadius: 0.045, shape: 'conical', children: [{
        type: 'innertube', id: 'mt', length: 0.1, outerRadius: 0.028, thickness: 0.001,
        position: { method: 'bottom', offset: 0 },
      }] }] } as RocketTree;
    const room = estimateMotorRoom(t, 'mt')!;
    // Inner radius 27 mm occurs at outer radius 29 mm, measured from the aft base.
    const expected = Math.max(0.1, 0.15 * (0.045 - 0.029) / (0.045 - (type === 'nosecone' ? 0 : 0.02)));
    expect(room.lengthM).toBeCloseTo(expected, 9);
    expect(room.limitedBy).not.toBeNull();
  });
  it.each(['transition', 'nosecone'] as const)('does not mistake an enclosing %s base for a wall', (type) => {
    const t = { name: 'Skirt', components: [{ type: 'stage', children: [{
      id: 'shell', type, length: 0.15, foreRadius: 0.02, aftRadius: 0.045, shape: 'conical',
      children: [{ id: 'mt', type: 'innertube', length: 0.1, outerRadius: 0.01,
        position: { method: 'bottom', offset: 0 } }],
    }] }] } as RocketTree;
    const room = estimateMotorRoom(t, 'mt');
    expect(room).not.toBeNull();
    expect(room!.lengthM).toBeGreaterThan(0.1);
    findIn(t, 'mt')['motorOverhang'] = 0.005;
    expect(estimateMotorRoom(t, 'mt')!.lengthM).toBeCloseTo(room!.lengthM + 0.005, 9);
  });
});

/** The node with this id, for editing a fixture in place. */
function findIn(t: RocketTree, id: string): { children?: unknown[] } & Record<string, unknown> {
  const walk = (ns: readonly Record<string, unknown>[]): Record<string, unknown> | null => {
    for (const n of ns) {
      if (n['id'] === id) return n;
      const hit = walk((n['children'] as Record<string, unknown>[] | undefined) ?? []);
      if (hit) return hit;
    }
    return null;
  };
  return walk(t.components as unknown as Record<string, unknown>[])!;
}

it.each([[0.012, 0, 0.175], [0.0155, 0, 0.3], [0.012, 0.04, 0.3]])(
  'Dec26 S4b-b2 uses tube section ahead of the mount (outer radius %s, offset %s)', (outerRadius, radialPosition, expected) => {
    const t: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', id: 'body', length: 0.3,
      outerRadius: 0.06, children: [
        { type: 'innertube', id: 'ahead', length: 0.125, outerRadius, thickness: 0.001, radialPosition,
          position: { method: 'top', offset: 0 } },
        { type: 'innertube', id: 'mount', length: 0.1, outerRadius: 0.0155, thickness: 0.001,
          position: { method: 'bottom', offset: 0 } },
      ] }] }] };
    expect(measureMotorRoom(t, 'mount', 0.029)?.lengthM).toBeCloseTo(expected, 9);
    const motor = balanceMotor();
    motor.spec.diameter = 0.029;
    motor.spec.length = 0.2;
    expect(motorFitWarnings(t, [['mount', motor]]).some(w => w.key === 'MOTOR_TOO_LONG')).toBe(expected < 0.2);
  });

it('Dec26 S4a-g1 stops at a capped aft shoulder inside the same airframe as an inner mount', () => {
  const nose: ComponentNode = { type: 'nosecone', id: 'nose', length: 0.1, aftRadius: 0.03,
    shoulderRadius: 0.025, shoulderThickness: 0.002, shoulderLength: 0.06, shoulderCapped: true };
  const t: RocketTree = { components: [{ type: 'stage', children: [nose,
    { type: 'bodytube', id: 'body', length: 0.25, outerRadius: 0.03, children: [
      { type: 'innertube', id: 'mount', length: 0.22, outerRadius: 0.0155, thickness: 0.001,
        position: { method: 'bottom', offset: 0 } },
    ] },
  ] }] };
  expect(measureMotorRoom(t, 'mount', 0.029)?.lengthM).toBeCloseTo(0.19, 9);
  nose['shoulderCapped'] = false;
  expect(measureMotorRoom(t, 'mount', 0.029)?.lengthM).toBeCloseTo(0.25, 9);
});

it('Dec26 S4a-g2 checks the closed fore shoulder behind a body mount', () => {
  const tail: ComponentNode = { type: 'transition', id: 'tail', length: 0.05, foreRadius: 0.03,
    aftRadius: 0.022, foreShoulderLength: 0.04, foreShoulderRadius: 0.028, foreShoulderThickness: 0.002,
    foreShoulderCapped: true };
  const t: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', id: 'mount', motorMount: true, length: 0.3, outerRadius: 0.03, thickness: 0.002 }, tail,
  ] }] };
  expect(measureMotorRoom(t, 'mount', 0.038)?.lengthM).toBeCloseTo(0.038, 9);
  tail['foreShoulderCapped'] = false;
  expect(measureMotorRoom(t, 'mount', 0.038)?.lengthM).toBeCloseTo(0.3, 9);
});

it('Dec26 S4a-1 checks a measured reducer against the loaded case at an assumed mount', () => {
  const t: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', id: 'fore', length: 0.2, outerRadius: 0.03, thickness: 0.002 },
    { type: 'transition', id: 'reducer', name: 'Reducer', length: 0.05, shape: 'conical',
      foreRadius: 0.02, aftRadius: 0.02, thickness: 0.00125 },
    { type: 'bodytube', id: 'mount', motorMount: true, boreAssumed: true,
      length: 0.3, outerRadius: 0.02, thickness: 0.002 },
  ] }] };
  expect(measureMotorRoom(t, 'mount', 0.038)).toMatchObject({ lengthM: expect.closeTo(0.3, 9), limitedBy: 'Reducer' });
  const motor = balanceMotor();
  motor.spec.diameter = 0.038;
  motor.spec.length = 0.325;
  expect(motorFitWarnings(t, [['mount', motor]]).some(w => w.key === 'MOTOR_TOO_LONG')).toBe(true);
});

describe('D30 S6-1 a tube of the mount\'s own size ahead of a snug mount', () => {
  // LOC MMT-1.14: 28.956 mm bore. A 29.0 mm case fits it by the 1 mm rule.
  const tube = (id: string, bore: number, length: number, method: string, extra: Partial<ComponentNode> = {}): ComponentNode => ({
    type: 'innertube', id, length, outerRadius: bore / 2 + 0.0008, thickness: 0.0008, position: { method, offset: 0 }, ...extra } as ComponentNode);
  const rocket = (mountBoreM: number, aheadBoreM: number): RocketTree => ({ components: [{ type: 'stage', children: [{ type: 'bodytube',
    id: 'body', length: 0.3, outerRadius: 0.05, thickness: 0.002, children: [
      tube('ahead', aheadBoreM, 0.09, 'top'), tube('mount', mountBoreM, 0.2, 'bottom', { motorMount: true })] }] }] });
  const tooLong = (t: RocketTree, id = 'mount') => {
    const motor = balanceMotor();
    Object.assign(motor.spec, { diameter: 0.029, length: 0.24 });
    return motorFitWarnings(t, [[id, motor]]).some(w => w.key === 'MOTOR_TOO_LONG');
  };
  it('gives the loaded motor the room that Estimate gives', () => {
    const t = rocket(0.028956, 0.028956);
    expect(estimateMotorRoom(t, 'mount')?.lengthM).toBeCloseTo(0.3, 9);
    expect(measureMotorRoom(t, 'mount', 0.029)?.lengthM).toBeCloseTo(0.3, 9);
    expect(tooLong(t)).toBe(false);
  });
  it('still stops at a tube that is really narrower', () => {
    const t = rocket(0.028956, 0.024);
    expect(measureMotorRoom(t, 'mount', 0.029)?.lengthM).toBeCloseTo(0.21, 9);
    expect(tooLong(t)).toBe(true);
  });
  it.each([[false, 0.21], [true, 0.3]])('at a mount with a guessed bore, a tube ahead with boreAssumed %s gives %s m', (boreAssumed, room) => {
    const t: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', id: 'mount', motorMount: true, boreAssumed: true,
      length: 0.3, outerRadius: 0.0155, thickness: 0.0011, children: [tube('ahead', 0.0288, 0.09, 'top', { boreAssumed })] }] }] };
    expect(measureMotorRoom(t, 'mount', 0.029)?.lengthM).toBeCloseTo(room, 9);
  });
});

describe('round 2 motor room', () => {
  const mount: ComponentNode = { type: 'innertube', id: 'mt', motorMount: true, length: 0.2,
    outerRadius: 0.016, thickness: 0.0013, position: { method: 'bottom', offset: 0 } };
  const spacer: ComponentNode = { type: 'innertube', id: 'spacer', length: 0.2,
    outerRadius: 0.015, thickness: 0.003, position: { method: 'top', offset: 0 } };
  const tail: ComponentNode = { type: 'transition', id: 'tail', length: 0.05, shape: 'conical',
    foreRadius: 0.03, aftRadius: 0.018, foreShoulderLength: 0.04, foreShoulderRadius: 0.028,
    foreShoulderThickness: 0.002 };
  const build = (children: ComponentNode[], before: ComponentNode[] = [], after: ComponentNode[] = [],
    body: Partial<ComponentNode> = {}): RocketTree => ({ components: [{ type: 'stage', children: [
    ...before, { type: 'bodytube', id: 'body', length: 0.3, outerRadius: 0.06, children, ...body }, ...after,
  ] }] });
  const check = (t: RocketTree, room: number, warning: boolean, diameter = 0.029, length = 0.18, id = 'mt') => {
    const motor = balanceMotor();
    Object.assign(motor.spec, { diameter, length });
    expect.soft(measureMotorRoom(t, id, diameter)?.lengthM).toBeCloseTo(room, 9);
    const warnings = motorFitWarnings(t, [[id, motor]]);
    if (warning) expect(warnings.map(w => w.key)).toContain('MOTOR_TOO_LONG');
    else expect(warnings).toEqual([]);
  };

  it.each([
    ['flush mount and forward engine block', build([{ ...mount, children: [{ type: 'engineblock', id: 'block',
      length: 0.005, outerRadius: 0.0147, position: { method: 'top', offset: 0 } }] }]), 0.195, 'mt'],
    ['adapter sleeve in mount', build([{ ...mount, children: [{ ...spacer, outerRadius: 0.0147, thickness: 0.0002 }] }]), 0.3, 'mt'],
    ['cluster beside stuffer', build([{ ...mount, cluster: 'double', clusterScale: 2 }, spacer]), 0.3, 'mt'],
    ['stuffer with mount bore', build([mount, { ...spacer, outerRadius: 0.0177 }]), 0.3, 'mt'],
    ['minimum-diameter mount', build([], [], [], { outerRadius: 0.016, thickness: 0.0013, motorMount: true }), 0.3, 'body'],
    ['open tail cone', build([mount], [], [tail]), 0.3, 'mt'],
    ['coupler ahead', build([mount, { ...spacer, type: 'tubecoupler', length: 0.08 }]), 0.3, 'mt'],
    ['zero-length tube', build([mount, { ...spacer, length: 0, position: { method: 'top', offset: 0.05 } }]), 0.3, 'mt'],
  ] as const)('keeps the room and stays silent for %s', (_name, t, room, id) => {
    check(t, room, false, 0.029, 0.18, id);
    expect(estimateMotorRoom(t, id)?.lengthM).toBeCloseTo(room, 9);
  });

  it.each([
    ['overlapping mount', build([mount, spacer]), 0.1, 'mt'],
    ['inside mount', build([{ ...mount, children: [{ ...spacer, length: 0.07 }] }]), 0.13, 'mt'],
    ['inside minimum-diameter mount', build([{ ...spacer, length: 0.125 }], [], [],
      { outerRadius: 0.020, thickness: 0.001, motorMount: true }), 0.175, 'body'],
  ] as const)('measures to an unnamed narrow inner tube %s', (_name, t, room, id) => {
    const diameter = id === 'body' ? 0.038 : 0.029;
    check(t, room, true, diameter, 0.24, id);
    expect(estimateMotorRoom(t, id)).toMatchObject({ lengthM: expect.closeTo(room, 9), limitedBy: 'inner tube' });
  });

  it('uses the selected case for the estimate or the nearest common class without one', () => {
    const t = build([mount, { ...spacer, outerRadius: 0.0175 }]);
    expect(estimateMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(0.3, 9);
    expect(estimateMotorRoom(t, 'mt', 0.0293)?.lengthM).toBeCloseTo(0.1, 9);
    expect(estimateMotorRoom(t, 'mt', 0.029)?.lengthM).toBeCloseTo(0.3, 9);
  });

  it('estimates past a nominal 29 mm spacer ahead of a 29.4 mm mount', () => {
    const t = build([mount, { ...spacer, length: 0.09, outerRadius: 0.0175 }]);
    expect(estimateMotorRoom(t, 'mt')?.lengthM).toBeCloseTo(0.3, 9);
    check(t, 0.3, false);
  });

  it('passes a constant reducer bore within the radial fit tolerance', () => {
    const radius = 0.0147 + 0.002 - 0.5e-9;
    const t = build([mount], [{ type: 'transition', id: 'reducer', shape: 'conical', length: 0.05,
      foreRadius: radius, aftRadius: radius, thickness: 0.002 }]);
    check(t, 0.35, false, 0.0294, 0.325);
  });

  it.each([0, 0.04])('takes a tail cone as bored where the mount tube runs through its shoulder (%s m past the body)', past => {
    const t = (cone: ComponentNode) => build([{ ...mount, position: { method: 'bottom', offset: past } }], [], [cone]);
    for (const cone of [tail, { ...tail, foreShoulderCapped: true }, { ...tail, filled: true, foreShoulderThickness: 0.028 }]) {
      check(t(cone), 0.3 + past, false);
    }
  });

  it('stops a body-tube mount at a closed shoulder, and at a cap without a wall', () => {
    const body = { outerRadius: 0.016, thickness: 0.0013, motorMount: true };
    const nose = { type: 'transition', id: 'nose', length: 0.05, shape: 'conical', foreRadius: 0.01, aftRadius: 0.016,
      aftShoulderLength: 0.03, aftShoulderRadius: 0.0147, aftShoulderCapped: true } as ComponentNode;
    for (const wall of [undefined, 0, 0.002]) check(build([], [{ ...nose, aftShoulderThickness: wall }], [], body), 0.27, true, 0.029, 0.29, 'body');
  });

  it('checks an aft cap through the front of a long mount and clears a cap beside the motor', () => {
    const reducer: ComponentNode = { ...tail, id: 'head', aftRadius: 0.03,
      aftShoulderLength: 0.06, aftShoulderRadius: 0.02, aftShoulderThickness: 0.002, aftShoulderCapped: true };
    check(build([{ ...mount, length: 0.33 }], [reducer]), 0.24, true, 0.029, 0.25);
    check(build([{ ...mount, length: 0.3, radialPosition: 0.04 }], [reducer]), 0.3, false, 0.029, 0.25);
  });

  it('keeps the same reducer fit when its assumed walls scale together', () => {
    for (const factor of [1, 2]) {
      const t: RocketTree = { components: [{ type: 'stage', children: [
        { type: 'bodytube', id: 'fore', length: 0.4 * factor, outerRadius: 0.0275 * factor,
          thickness: 0.002 * factor, boreAssumed: true },
        { type: 'transition', id: 'reducer', length: 0.05 * factor, shape: 'conical',
          foreRadius: 0.025 * factor, aftRadius: 0.02 * factor, thickness: 0.002 * factor },
        { type: 'bodytube', id: 'mt', length: 0.3 * factor, outerRadius: 0.02 * factor,
          thickness: 0.002 * factor, boreAssumed: true, motorMount: true },
      ] }] };
      check(t, 0.75 * factor, false, 0.0375 * factor, 0.35 * factor);
      findIn(t, 'reducer')['boreAssumed'] = false;
      check(t, 0.3 * factor, true, 0.0375 * factor, 0.35 * factor);
    }
  });
});
