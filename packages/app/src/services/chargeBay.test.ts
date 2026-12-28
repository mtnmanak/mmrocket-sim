// @vitest-environment happy-dom
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { referenceDir } from '../../../../scripts/reference-docs.mjs';
import { num } from '../tree/nodeNum.js';
import { absoluteStations, type AbsoluteStation } from '../tree/position.js';
import { DISPLAY_NAME } from '../tree/schema.js';
import { nameOr } from '../tree/treeModel.js';
import { chargeBay } from './chargeBay.js';
import { resolveDbRow } from './motorMatch.js';
import { importOrk, type OrkMotorRef } from './orkFile.js';
import { importCdx1 } from './rasaeroFile.js';
import { importRkt } from './rocksimFile.js';

const part = (type: ComponentNode['type'], id: string, fields: Partial<ComponentNode> = {}): ComponentNode =>
  ({ type, id, ...fields });
const placed = (type: ComponentNode['type'], id: string, offset: number, length: number, fields: Partial<ComponentNode> = {}) =>
  part(type, id, { length, position: { method: 'top', offset }, ...fields });
const chute = (offset = 0.3, fields: Partial<ComponentNode> = {}) =>
  part('parachute', 'chute', { packedLength: 0.02, position: { method: 'top', offset }, ...fields });
const nose = (fields: Partial<ComponentNode> = {}) => part('nosecone', 'nose', { length: 0.2, ...fields });
const tube = (children: ComponentNode[], fields: Partial<ComponentNode> = {}) =>
  part('bodytube', 'bay', { length: 1, outerRadius: 0.05, thickness: 0.002, children, ...fields });
const stage = (id: string, ...children: ComponentNode[]) => part('stage', id, { children });
const rocket = (...children: ComponentNode[]): RocketTree => ({ name: 'Test rocket', components: [stage('stage', ...children)] });
const empty = () => null;

describe('RECOVERY-CHARGES-1: bay geometry from the design', () => {
  it.each(['bodytube', 'innertube', 'tubecoupler'] as const)('reads a %s parent and its explicit bore', type => {
    const device = chute();
    const bay = tube([device, placed('bulkhead', 'a', 0.10, 0.05), placed('bulkhead', 'b', 0.85, 0.05)], { type });
    const design = type === 'bodytube' ? rocket(bay) : rocket(tube([bay], { id: 'host' }));
    // 0.85 - (0.10 + 0.05) = 0.70 m; bore is 96 mm.
    expect(chargeBay(design, device, empty)).toMatchObject({ boreM: expect.closeTo(0.096, 10),
      lengthM: expect.closeTo(0.7, 10), front: 'Bulkhead', back: 'Bulkhead', nose: null });
  });

  it.each([
    ['solid tube', { filled: true }], ['missing wall', { thickness: undefined }],
    ['assumed wall', { boreAssumed: true }], ['bad wall', { thickness: -0.002 }],
    ['bad radius', { outerRadius: NaN }], ['missing radius', { outerRadius: undefined }],
    ['automatic coupler with a bad wall', { type: 'tubecoupler', outerRadius: undefined, thickness: undefined }],
  ] satisfies [string, Partial<ComponentNode>][])('requires a measured bore for a %s', (_label, fields) => {
    const device = chute();
    const bay = tube([device], fields);
    // A 1 m axial span alone cannot establish a usable bore.
    const result = chargeBay(rocket(tube([bay], { id: 'host' })), device, empty);
    expect(result.boreM).toBeNull();
    expect(result.note).toContain('inner diameter');
    if ('filled' in fields) expect(result.lengthM).toBeNull();
  });

  it('reads a case airframe without a wall', () => {
    const device = chute();
    const bay = tube([device], { caseAirframe: true, thickness: undefined });
    // The case airframe bore is the full 100 mm; the open span is 1 m.
    expect(chargeBay(rocket(bay), device, empty)).toMatchObject({ boreM: 0.1, lengthM: 1 });
  });

  it.each([
    ['nosecone', { aftRadius: 0.05, thickness: 0.002 }, 0.096],
    ['transition', { foreRadius: 0.02, aftRadius: 0.05, thickness: 0.002 }, 0.096],
    ['stage', {}, 0.096],
  ] as const)('asks for a length for a device in a %s', (type, fields, boreM) => {
    const device = chute();
    const otherBay = tube([]);
    const design = type === 'stage' ? rocket(otherBay, device)
      : rocket(part(type, 'taper', { ...fields, length: 0.2, children: [device] }), otherBay);
    // No cylindrical span can be read here. For the stage recoveryBayBore uses the 96 mm tube.
    expect(chargeBay(design, device, empty)).toMatchObject({ boreM: expect.closeTo(boreM, 10), lengthM: null,
      note: expect.stringContaining('Enter the bay length') });
  });

  it('uses closing faces and ignores packed parts, a hollow coupler and external hardware', () => {
    const device = chute();
    const bay = tube([device,
      placed('bulkhead', 'front', 0.1, 0.02), placed('engineblock', 'back', 0.9, 0.02),
      ...(['parachute', 'streamer', 'shockcord', 'masscomponent', 'railbutton', 'launchlug', 'trapezoidfinset', 'tubecoupler'] as const)
        .map(type => placed(type, type, 0.33, 0.2)),
    ]);
    // 0.90 - 0.12 = 0.78 m.
    expect(chargeBay(rocket(nose(), bay), device, empty)).toMatchObject({ lengthM: expect.closeTo(0.78, 10),
      front: 'Bulkhead', back: 'Engine block', nose: null });
  });

  it.each([true, false])('uses the joint for a forward shoulder (capped: %s)', shoulderCapped => {
    const device = chute();
    const tip = nose({ shoulderLength: 0.2, shoulderRadius: 0.045, shoulderCapped });
    const bay = tube([device, placed('bulkhead', 'rear', 0.8, 0.02)]);
    // 0.80 - 0 = 0.80 m from the bay's forward joint, regardless of the shoulder tip.
    const result = chargeBay(rocket(tip, bay), device, empty);
    expect(result).toMatchObject({ lengthM: expect.closeTo(0.8, 10), front: 'Nose cone', back: 'Bulkhead', nose: tip });
    expect(result.note).toBe(shoulderCapped ? undefined : 'The gas also fills the hollow front part, which the length does not count, so the charge can come out too small. Close it off, or type a longer bay.');
  });

  it('uses the rear joint for the fore shoulder of a transition across a stage boundary', () => {
    const device = chute();
    const front = placed('bulkhead', 'front', 0.10, 0.05);
    const taper = part('transition', 'booster', { length: 0.2, foreShoulderLength: 0.25, foreShoulderRadius: 0.04,
      foreShoulderCapped: true, name: 'Booster transition' });
    const design = { name: 'Staged', components: [stage('top', tube([device, front])), stage('lower', taper, tube([], { id: 'lowerTube' }))] };
    // 1.00 - 0.15 = 0.85 m, ending at the joint. The shoulder reaches 0.25 m forward.
    expect(chargeBay(design, device, empty)).toMatchObject({ lengthM: expect.closeTo(0.85, 10), back: 'Booster transition' });
  });

  it('uses a bulkhead nearer than a shoulder and names a solid booster tube reaching the joint', () => {
    const device = chute();
    const front = placed('bulkhead', 'front', 0.04, 0.02);
    const tip = nose({ shoulderLength: 0.15, shoulderRadius: 0.045, shoulderCapped: true });
    const design = { name: 'Staged', components: [stage('top', tip, tube([device, front])),
      stage('lower', tube([], { id: 'lowerTube', name: 'Solid booster', filled: true }))] };
    // 1.00 - 0.06 = 0.94 m; the bulkhead is inside the shoulder's axial reach.
    expect(chargeBay(design, device, empty)).toMatchObject({ lengthM: expect.closeTo(0.94, 10), front: 'Bulkhead',
      back: 'Solid booster', nose: null });
  });

  it('uses an uncapped transition at the front joint and excludes its cavity', () => {
    const device = chute();
    const taper = part('transition', 'fore', { length: 0.2, aftShoulderLength: 0.15, aftShoulderRadius: 0.04 });
    const bay = tube([device, placed('bulkhead', 'back', 0.8, 0.02)]);
    // 0.80 m from the tube joint to the plate. The 0.20 m transition is excluded.
    expect(chargeBay(rocket(taper, bay), device, empty)).toMatchObject({ lengthM: expect.closeTo(0.8, 10),
      front: 'Transition', back: 'Bulkhead', nose: null, note: expect.stringContaining('hollow front part') });
  });

  it.each([true, false])('uses the first bulkhead seen in a reaching coupler (front: %s)', forward => {
    const device = chute(0.48);
    const coupler = placed('tubecoupler', 'coupler', forward ? -0.20 : 0.65, 0.55, { children: [
      placed('bulkhead', 'coupler-front', 0.25, 0.02, { name: 'Forward plate' }),
      placed('bulkhead', 'coupler-back', 0.45, 0.02, { name: 'Aft plate' }),
    ] });
    const bay = tube([device, coupler, placed('bulkhead', 'other', forward ? 0.9 : 0.1, 0.02)]);
    // Front coupler: 0.90 - 0.27 = 0.63 m. Rear coupler: (0.65 + 0.25) - 0.12 = 0.78 m.
    expect(chargeBay(rocket(bay), device, empty)).toMatchObject({ lengthM: expect.closeTo(forward ? 0.63 : 0.78, 10),
      front: forward ? 'Aft plate' : 'Bulkhead', back: forward ? 'Bulkhead' : 'Forward plate' });
  });

  it.each(['open', 'filled', 'wall as thick as its radius', 'wall as thick, radius from the tube', 'closed far side'])('closes at a coupler only if it is solid (%s)', kind => {
    const device = chute();
    const solidOne = kind === 'filled' || kind.startsWith('wall');
    const reach = placed('tubecoupler', 'coupler', 0.9, 0.4, { name: 'Electronics bay', filled: kind === 'filled',
      ...(kind.startsWith('wall') ? { thickness: 0.048, ...(kind.includes('from the tube') ? {} : { outerRadius: 0.048 }) } : {}) });
    const foreTube = tube([reach, ...(kind === 'closed far side' ? [placed('engineblock', 'cap', 0.88, 0.02)] : [])], { id: 'fore' });
    const bay = tube([device, placed('bulkhead', 'other', 0.9, 0.02)]);
    // The coupler reaches 0.30 m into the bay. Solid: 0.90 - 0.30. Hollow: 0.90 m from the joint, with a note, whatever
    // closes its far side (a stage's motor can sit there: an interstage coupler).
    const result = chargeBay(rocket(foreTube, bay), device, empty);
    expect(result).toMatchObject({ lengthM: expect.closeTo(solidOne ? 0.6 : 0.9, 10), front: solidOne ? 'Electronics bay' : null });
    if (!solidOne) expect(result.note).toContain('A coupler (Electronics bay) crosses the front end of this tube, and the design shows no bulkhead in it.');
  });

  it.each([true, false])('runs on into a coupler to a bulkhead past the joint (front: %s)', forward => {
    const device = chute(0.48);
    const coupler = placed('tubecoupler', 'coupler', forward ? -0.20 : 0.90, 0.30, { children: [
      placed('bulkhead', 'plate', forward ? 0.03 : 0.25, 0.02, { name: 'Outside plate' })] });
    const bay = tube([device, coupler, placed('bulkhead', 'other', forward ? 0.8 : 0.18, 0.02)]);
    // Front: 0.80 - (-0.20 + 0.05) = 0.95 m. Rear: (0.90 + 0.25) - 0.20 = 0.95 m.
    const result = chargeBay(rocket(bay), device, empty);
    expect(result).toMatchObject({ lengthM: expect.closeTo(0.95, 10), front: forward ? 'Outside plate' : 'Bulkhead', back: forward ? 'Bulkhead' : 'Outside plate' });
    expect(result.note).toBeUndefined();
  });

  it('keeps the joint when the nose cone itself holds a bulkhead in its shoulder, and passes a longer one', () => {
    const device = chute(0.4);
    const tip = (offset: number) => nose({ shoulderLength: 0.1, shoulderRadius: 0.045, children: [placed('bulkhead', 'own', offset, 0.005)] });
    const bay = tube([device, placed('bulkhead', 'rear', 0.7, 0.02)]);
    // The nose is 0.2 m long: a plate ending at 0.30 sits at the tip of its shoulder and leaves with it. Still 0.70 m.
    const result = chargeBay(rocket(tip(0.295), bay), device, empty);
    expect(result).toMatchObject({ lengthM: expect.closeTo(0.7, 10), front: 'Nose cone', nose: { id: 'nose' } });
    expect(result.note).toBeUndefined(); // that plate keeps the gas out of the nose
    // A plate that the nose holds 0.15 m inside the tube, past its shoulder, is where the bay ends: 0.70 - 0.155.
    expect(chargeBay(rocket(tip(0.35), bay), device, empty)).toMatchObject({ lengthM: expect.closeTo(0.545, 10), front: 'Bulkhead' });
  });

  it('keeps the joint over an inner tube that a transition holds within its capped shoulder', () => {
    const device = chute(0.4);
    const taper = part('transition', 'fore', { length: 0.2, aftShoulderLength: 0.08, aftShoulderRadius: 0.045, aftShoulderCapped: true,
      children: [placed('innertube', 'mount', 0.0, 0.26, { motorMount: true, outerRadius: 0.02, thickness: 0.001 })] });
    // "two stage L2.ork": the tube ends 0.06 m inside, short of the shoulder's 0.08 m. 0.70 m, not 0.64.
    expect(chargeBay(rocket(taper, tube([device, placed('bulkhead', 'rear', 0.7, 0.02)])), device, empty))
      .toMatchObject({ lengthM: expect.closeTo(0.7, 10), front: 'Transition' });
  });

  const tip = () => nose({ shoulderLength: 0.05, shoulderRadius: 0.045, shoulderCapped: true });

  it('finds an avionics bay that reaches in through a switch band', () => {
    const device = part('parachute', 'chute', { packedLength: 0.02, position: { method: 'top', offset: 0.2 } });
    for (const holder of ['payload', 'band']) {
      // Stations: nose 0 to 0.2, payload 0.2 to 0.7, band 0.70 to 0.73, booster 0.73 to 1.33; avionics bay 0.60 to 0.85.
      const avbay = placed('tubecoupler', 'avbay', holder === 'payload' ? 0.4 : -0.1, 0.25, { children: [
        placed('bulkhead', 'av-aft', 0.245, 0.005, { name: 'Aft bulkhead' })] });
      const design = rocket(tip(), tube(holder === 'payload' ? [avbay] : [], { id: 'payload', length: 0.5 }),
        tube(holder === 'band' ? [avbay] : [], { id: 'band', length: 0.03 }),
        tube([device, placed('innertube', 'mmt', 0.35, 0.25, { outerRadius: 0.0275, motorMount: true })], { length: 0.6 }));
      // 1.08 - 0.85 = 0.23 m, not 0.35 m to the open joint.
      const result = chargeBay(design, device, () => 0.2);
      expect(result, holder).toMatchObject({ lengthM: expect.closeTo(0.23, 10), front: 'Aft bulkhead', back: 'Inner tube' });
      expect(result.note, holder).toBeUndefined();
    }
  });

  it('asks for the bay of a device drawn between the lids of the avionics bay', () => {
    // "CT-Concep98": a streamer listed under the aft tube and drawn 16 mm behind the joint, inside the coupler.
    const device = chute(0.05);
    const avbay = placed('tubecoupler', 'av', 0.9, 0.25, { children: [placed('bulkhead', 'f', 0, 0.005), placed('bulkhead', 'a', 0.245, 0.005)] });
    const design = (at: ComponentNode) => rocket(tip(), tube([avbay], { id: 'front' }), tube([at, placed('bulkhead', 'rear', 0.8, 0.02)]));
    expect(chargeBay(design(device), device, empty)).toMatchObject({ lengthM: null, note: expect.stringContaining('inside the coupler') });
    // Behind the aft lid (0.15 m into the tube) it reads the bay: 0.80 - 0.15.
    const behind = chute(0.3);
    expect(chargeBay(design(behind), behind, empty)).toMatchObject({ lengthM: expect.closeTo(0.65, 10) });
  });

  it('does not take a hollow sleeve flush with an end of the tube for a closure', () => {
    const device = chute(0.5);
    const rear = placed('bulkhead', 'rear', 0.9, 0.02);
    for (const [offset, length] of [[0, 0.2], [0, 1], [0.85, 0.15]] as const) {
      const design = rocket(nose({ filled: true }), tube([device, rear, placed('tubecoupler', 'sleeve', offset, length)]));
      expect(chargeBay(design, device, empty), `${offset}, ${length}`).toMatchObject({ lengthM: expect.closeTo(0.9, 10), front: 'Nose cone', back: 'Bulkhead' });
    }
  });

  it('closes at a solid coupler that also has a plate, and at a plate beside an open one', () => {
    const device = chute(0.5);
    const rear = placed('bulkhead', 'rear', 0.9, 0.02);
    const solidOne = placed('tubecoupler', 'av', -0.15, 0.45, { filled: true, children: [placed('bulkhead', 'far', 0, 0.02)] });
    expect(chargeBay(rocket(tube([device, solidOne, rear])), device, empty)).toMatchObject({ lengthM: expect.closeTo(0.6, 10), front: 'Tube coupler' });
    // Front tube 0 to 0.5 with a coupler 0.35 to 0.65 and, beside it in the design, a plate 0.36 to 0.37. Bay 0.5 to 1.5: 1.40 - 0.37.
    const front = tube([placed('tubecoupler', 'av', 0.35, 0.3), placed('bulkhead', 'plate', 0.36, 0.01, { name: 'Recessed plate' })], { id: 'front', length: 0.5 });
    expect(chargeBay(rocket(front, tube([device, rear])), device, empty)).toMatchObject({ lengthM: expect.closeTo(1.03, 10), front: 'Recessed plate' });
  });

  it('ends at a motor that reaches in from the next tube', () => {
    const device = chute(0.15);
    const design = rocket(tip(), tube([device], { length: 0.5 }), tube([], { id: 'fincan', length: 0.3, motorMount: true }));
    // Fin can 0.70 to 1.00 with a 0.45 m motor from 0.55: 0.55 - 0.20 = 0.35 m.
    expect(chargeBay(design, device, () => 0.45)).toMatchObject({ lengthM: expect.closeTo(0.35, 10), front: 'Nose cone', back: 'Motor' });
    expect(chargeBay(design, device, () => 0.25)).toMatchObject({ lengthM: expect.closeTo(0.5, 10), back: null });
  });

  it('reads the bore of a coupler that takes its size from the tube around it', () => {
    const device = chute();
    const inner = tube([device], { type: 'tubecoupler', outerRadius: undefined });
    // 96 mm in the tube less two walls of 2 mm.
    expect(chargeBay(rocket(tube([inner], { id: 'host' })), device, empty).boreM).toBeCloseTo(0.092, 10);
    const zero = chargeBay(rocket(tube([device], { thickness: 0.05 })), device, empty);
    expect(zero).toMatchObject({ boreM: null, lengthM: null, note: expect.stringContaining('bay length and inner diameter') });
  });

  it('reads an avionics bay drawn as an inner tube that fills the airframe', () => {
    const device = chute(0.55);
    const avbay = (outerRadius: number) => placed('innertube', 'avbay', 0.1, 0.3, { outerRadius, thickness: 0.002, children: [
      placed('bulkhead', 'f', 0, 0.01, { name: 'Forward plate' }), placed('bulkhead', 'a', 0.29, 0.01, { name: 'Aft plate' })] });
    const design = (radius: number) => rocket(nose({ shoulderLength: 0.05, shoulderRadius: 0.045, shoulderCapped: true }),
      tube([device, avbay(radius), placed('bulkhead', 'rear', 0.7, 0.02)]));
    // The bore is 48 mm in radius. 0.70 - (0.10 + 0.30) = 0.30 m behind the bay, not 0.70 m through it.
    expect(chargeBay(design(0.0478), device, empty)).toMatchObject({ lengthM: expect.closeTo(0.3, 10), front: 'Aft plate' });
    // A thin tube of the same length does not close the airframe.
    expect(chargeBay(design(0.02), device, empty)).toMatchObject({ lengthM: expect.closeTo(0.7, 10), front: 'Nose cone' });
  });

  it('does not take a rod through a ring for the end of the bay, and says when the mount is empty', () => {
    const device = chute(0.2);
    const design = (rod: number, hole?: number) => rocket(nose({ shoulderLength: 0.05, shoulderRadius: 0.045, shoulderCapped: true }),
      tube([device, placed('innertube', 'rod', 0.4, 0.5, { outerRadius: rod }), placed('centeringring', 'ring', 0.7, 0.01, { outerRadius: 0.048, ...(hole ? { innerRadius: hole } : {}) })]));
    expect(chargeBay(design(0.003, 0.02), device, empty)).toMatchObject({ lengthM: expect.closeTo(0.7, 10), back: 'Centering ring' });
    expect(chargeBay(design(0.003), device, empty)).toMatchObject({ lengthM: expect.closeTo(0.7, 10), back: 'Centering ring' });
    const mount = rocket(nose({ shoulderLength: 0.05, shoulderRadius: 0.045, shoulderCapped: true }),
      tube([device, placed('innertube', 'mmt', 0.7, 0.3, { outerRadius: 0.047, thickness: 0.001, motorMount: true })]));
    expect(chargeBay(mount, device, empty)).toMatchObject({ lengthM: expect.closeTo(0.7, 10), note: expect.stringContaining('No motor is loaded there.') });
    expect(chargeBay(mount, device, () => 0.3).note).toBeUndefined();
    expect(chargeBay(mount, device, () => 0.5)).toMatchObject({ lengthM: expect.closeTo(0.5, 10), back: 'Motor' });
  });

  it('bounds open ends at the tube joints and reports both missing closures', () => {
    const device = chute();
    const bay = tube([device]);
    // The open fore tube and the free aft end contribute no extra span: 1.00 - 0 = 1.00 m.
    expect(chargeBay(rocket(tube([], { id: 'fore' }), bay), device, empty)).toMatchObject({ lengthM: 1, front: null, back: null,
      note: expect.stringContaining('open to the next tube') });
  });

  it('uses a loaded motor in a minimum-diameter bay and asks for an unloaded motor', () => {
    const device = chute();
    const bay = tube([device], { motorMount: true, motorOverhang: 0.05 });
    const design = rocket(nose({ filled: true }), bay);
    // 1.00 + 0.05 - 0.30 = 0.75 m inside the tube.
    expect(chargeBay(design, device, id => id === 'bay' ? 0.3 : null)).toMatchObject({
      lengthM: expect.closeTo(0.75, 10), back: 'Motor' });
    expect(chargeBay(design, device, empty)).toMatchObject({ lengthM: null, note: expect.stringContaining('Load the motor') });
  });

  it('runs to the ring that holds a narrower tube, also when the ring is drawn on that tube', () => {
    const device = chute();
    const tip = nose({ filled: true });
    const mount = (rings: ComponentNode[]) => placed('innertube', 'mount', 0.6, 0.4, { motorMount: true, outerRadius: 0.0275, thickness: 0.001, children: rings });
    const ring = (offset: number) => placed('centeringring', 'ring', offset, 0.01, { outerRadius: 0.048, innerRadius: 0.0276 });
    // The tube starts at 0.60 m, the ring at 0.80 m (0.20 m along the tube): the gas goes around the tube to the ring.
    const drawn = { beside: tube([device, mount([]), ring(0.8)]), 'on the tube': tube([device, mount([ring(0.2)])]) };
    for (const [how, bay] of Object.entries(drawn)) {
      expect(chargeBay(rocket(tip, bay), device, () => 0.4), how).toMatchObject({ lengthM: expect.closeTo(0.8, 10), back: 'Centering ring' });
    }
  });

  it('names the space that a motor tube adds or takes', () => {
    const device = chute(0.2);
    const design = (offset: number) => rocket(nose({ filled: true }), tube([device,
      placed('innertube', 'mount', offset, 0.45, { motorMount: true, outerRadius: 0.0375, thickness: 0.001 }),
      placed('centeringring', 'ring', 0.6, 0.01, { outerRadius: 0.048, innerRadius: 0.038 })]));
    // A 75 mm tube in a 96 mm bore has 58 % of its area. Tube 0.55 to 1.00, ring at 0.60, bay 0.60 m.
    const note = (offset: number, motor: number | null) => chargeBay(design(offset), device, () => motor).note ?? '';
    expect(note(0.55, 0.4)).toBe(''); // motor front at the ring
    expect(note(0.55, 0.2)).toContain('empty ahead of the motor'); // 0.20 m of tube: 19 %
    expect(note(0.55, 0.33)).toBe(''); // 0.07 m: 7 %
    expect(note(0.55, 0.6)).toContain('takes some of its space'); // 0.20 m into the bay
    expect(note(0.55, null)).toContain('No motor is loaded');
    expect(chargeBay(design(0.55), device, () => 0.6)).toMatchObject({ lengthM: expect.closeTo(0.6, 10), back: 'Centering ring' });
    // As a length of this bay: (36.5 / 48)^2 = 57.8 % of 0.20 m, either way.
    expect(chargeBay(design(0.55), device, () => 0.2).motorSpaceM).toBeCloseTo(0.2 * (0.0365 / 0.048) ** 2, 10);
    expect(chargeBay(design(0.55), device, () => 0.6).motorSpaceM).toBeCloseTo(-0.2 * (0.0365 / 0.048) ** 2, 10);
    expect(chargeBay(design(0.55), device, () => 0.4).motorSpaceM).toBeUndefined();
  });

  it('keeps the front of a mount whose ring does not fit it or is drawn just ahead of it', () => {
    const device = chute(0.2);
    // A 54 mm mount from 0.50 m. Its ring has the hole of a 75 mm tube, so nothing closes there: the mount's front does.
    const design = (offset: number, innerRadius: number) => rocket(nose({ filled: true }), tube([device,
      placed('innertube', 'mount', 0.5, 0.5, { motorMount: true, outerRadius: 0.0285, thickness: 0.001 }),
      placed('centeringring', 'ring', offset, 0.005, { outerRadius: 0.048, innerRadius })]));
    expect(chargeBay(design(0.493, 0.0385), device, () => 0.5)).toMatchObject({ lengthM: expect.closeTo(0.5, 10), back: 'Inner tube' });
    // Around the tube it is its ring, whatever hole was typed; an aft ring that fits does not let the bay run past it.
    const two = design(0.52, 0.0385);
    two.components[0]!.children![1]!.children!.push(placed('centeringring', 'aft', 0.9, 0.005, { outerRadius: 0.048, innerRadius: 0.0286 }));
    for (const tree of [design(0.52, 0.0385), two]) {
      expect(chargeBay(tree, device, () => 0.5)).toMatchObject({ lengthM: expect.closeTo(0.52, 10), back: 'Centering ring' });
    }
    // With a fitting hole the ring counts, also 2 mm ahead of the tube.
    expect(chargeBay(design(0.493, 0.0286), device, () => 0.5)).toMatchObject({ lengthM: expect.closeTo(0.493, 10), back: 'Centering ring' });
  });

  it('does not close at a ring with a wide open hole', () => {
    const device = chute(0.2);
    const design = (innerRadius: number, inside: ComponentNode[] = []) => rocket(nose({ filled: true }),
      tube([device, placed('centeringring', 'ring', 0.4, 0.01, { outerRadius: 0.048, innerRadius }), ...inside, placed('bulkhead', 'rear', 0.8, 0.02)]));
    expect(chargeBay(design(0.036), device, empty)).toMatchObject({ lengthM: expect.closeTo(0.8, 10), back: 'Bulkhead' });
    expect(chargeBay(design(0.01), device, empty)).toMatchObject({ lengthM: expect.closeTo(0.4, 10), back: 'Centering ring' });
    // A stuffer tube in the hole: the gas side of it is the ring.
    expect(chargeBay(design(0.036, [placed('innertube', 'stuffer', 0.4, 0.4, { outerRadius: 0.0355, thickness: 0.001 })]), device, empty))
      .toMatchObject({ lengthM: expect.closeTo(0.4, 10), back: 'Centering ring' });
  });

  it('says how much of the length a closed shoulder fills, and only then', () => {
    const device = chute();
    const bay = () => tube([device, placed('bulkhead', 'rear', 0.8, 0.02)]);
    const got = (fields: Partial<ComponentNode>) => chargeBay(rocket(nose({ shoulderLength: 0.07, shoulderRadius: 0.045, ...fields }), bay()), device, empty);
    expect(got({ shoulderCapped: true }).closedShoulderM).toBeCloseTo(0.07, 10);
    expect(got({ filled: true }).closedShoulderM).toBeCloseTo(0.07, 10);
    expect(got({}).closedShoulderM).toBeUndefined();
    const capped = nose({ shoulderLength: 0.07, shoulderRadius: 0.045, shoulderCapped: true });
    expect(chargeBay(rocket(capped, tube([device, placed('bulkhead', 'near', 0.1, 0.02), placed('bulkhead', 'rear', 0.8, 0.02)])), device, empty).closedShoulderM).toBeUndefined();
  });

  it('asks for the bay of a device listed in the avionics bay coupler', () => {
    // "SS Wild Bash": both main parachutes are children of the coupler that joins two sections.
    const device = chute(0.1);
    const avbay = placed('tubecoupler', 'av', 0.9, 0.3, { outerRadius: 0.048, thickness: 0.002, children: [device,
      placed('bulkhead', 'f', 0, 0.005), placed('bulkhead', 'a', 0.295, 0.005)] });
    expect(chargeBay(rocket(tube([avbay], { id: 'front' }), tube([], { id: 'rear' })), device, empty)).toMatchObject({
      lengthM: null, boreM: expect.closeTo(0.092, 10), note: expect.stringContaining('inside the coupler') });
  });

  it('does not treat an inner tube that merely touches a ring as held by that ring', () => {
    const device = chute();
    const liner = placed('innertube', 'liner', 0.6, 0.4);
    const ring = placed('centeringring', 'ring', 1, 0.1);
    // The ring at 1.00 m is at the aft joint and never surrounds the tube in [0.60, 1.00].
    expect(chargeBay(rocket(nose({ filled: true }), tube([device, liner, ring])), device, empty)).toMatchObject({
      lengthM: expect.closeTo(1, 10), back: 'Centering ring' });
  });

  it('uses a motor that protrudes from a mount only when that mount fills the airframe', () => {
    const device = chute();
    const design = (outerRadius: number) => rocket(nose({ filled: true }),
      tube([device, placed('innertube', 'mount', 0.8, 0.2, { motorMount: true, motorOverhang: 0.05, outerRadius, thickness: 0.001 })]));
    // The 0.40 m motor starts 1.00 + 0.05 - 0.40 = 0.65 m in, before the mount's 0.80 m front.
    expect(chargeBay(design(0.047), device, () => 0.4)).toMatchObject({ lengthM: expect.closeTo(0.65, 10), back: 'Motor' });
    expect(chargeBay(design(0.047), device, () => 0.1)).toMatchObject({ lengthM: expect.closeTo(0.8, 10), back: 'Inner tube' });
    // "WM 5 in Goblin": a 75 mm motor sticks out of a short mount in a 127 mm tube. The gas goes around it.
    expect(chargeBay(design(0.02), device, () => 0.4)).toMatchObject({ lengthM: expect.closeTo(0.8, 10), back: 'Inner tube' });
  });

  it('keeps pod and strap-on closures in their own columns', () => {
    const device = chute();
    const branches = (['podset', 'parallelstage'] as const).map(type => placed(type, type, 0, 1, { children: [
      tube([placed('bulkhead', `${type}-plug`, 0.5, 0.04)], { id: `${type}-tube` }),
    ] }));
    // The isolated branches' plugs at 0.50 m do not shrink the core's 0.90 m span.
    expect(chargeBay(rocket(nose({ filled: true }), tube([device, ...branches, placed('bulkhead', 'rear', 0.9, 0.02)])),
      device, empty)).toMatchObject({ lengthM: expect.closeTo(0.9, 10), back: 'Bulkhead' });
  });

  it('ignores a bulkhead in the host outside a nested recovery tube', () => {
    const device = chute();
    const bay = tube([device, placed('bulkhead', 'rear', 0.9, 0.02)], { type: 'tubecoupler' });
    const host = tube([bay, placed('bulkhead', 'outside', 0.5, 0.04)], { id: 'host' });
    // The host plug does not intrude into the coupler. Its rear plate is 0.90 m from its own front.
    expect(chargeBay(rocket(nose({ filled: true }), host), device, empty)).toMatchObject({
      lengthM: expect.closeTo(0.9, 10), front: 'Nose cone', back: 'Bulkhead' });
  });

  it.each([[-0.1, 0.4], [0.43, 0.4], [0.53, 0.4], [1.05, 0.4]])('uses the nearest span for a misplaced device at %s m', (offset, lengthM) => {
    const device = chute(offset);
    const bay = tube([device, placed('bulkhead', 'wall', 0.4, 0.2)]);
    // [0, 0.40] and [0.60, 1.00] are both 0.40 m. The midpoint of the chute picks a side.
    const result = chargeBay(rocket(bay), device, empty);
    expect(result).toMatchObject({ lengthM: expect.closeTo(lengthM, 10), note: expect.stringContaining('only next to it') });
    expect(result.front).toBe(offset >= 0.53 ? 'Bulkhead' : null);
  });

  it.each([-0.2, 1.2])('asks for the bay of a device drawn outside its tube (%s m)', offset => {
    const device = chute(offset);
    // A 1 m tube of 100 mm; the centre is 0.19 m ahead of it or 0.21 m behind it.
    expect(chargeBay(rocket(nose(), tube([device, placed('bulkhead', 'rear', 0.9, 0.02)])), device, empty)).toMatchObject({
      lengthM: null, boreM: expect.closeTo(0.096, 10), note: expect.stringContaining('outside its tube') });
  });

  it('returns raw part names for the caller to quote', () => {
    const device = chute();
    const tip = nose({ name: 'Tip <tag>', filled: true });
    const rear = placed('bulkhead', 'rear', 0.8, 0.02, { name: 'Rear — plate' });
    // The joint at 0 and the named plate at 0.80 m bound the bay.
    expect(chargeBay(rocket(tip, tube([device, rear])), device, empty)).toMatchObject({
      lengthM: expect.closeTo(0.8, 10), front: 'Tip <tag>', back: 'Rear — plate', nose: tip });
  });

  it.each([NaN, -1, 0])('refuses a broken tube length (%s)', length => {
    const device = chute();
    expect(chargeBay(rocket(tube([device], { length })), device, empty)).toMatchObject({
      boreM: null, lengthM: null, front: null, back: null, note: expect.any(String) });
  });

  it.each([NaN, -1, 0])('refuses a broken loaded motor length (%s)', length => {
    const device = chute();
    // A broken motor does not establish a rear closure or a length.
    expect(chargeBay(rocket(tube([device], { motorMount: true })), device, () => length)).toMatchObject({
      boreM: null, lengthM: null, front: null, back: null, note: expect.any(String) });
  });

  it('refuses a broken shoulder dimension rather than treating it as shoulderless', () => {
    const device = chute();
    // A broken shoulder does not establish a measured bay.
    const tip = nose({ shoulderLength: NaN, shoulderRadius: 0.045, shoulderCapped: true });
    expect(chargeBay(rocket(tip, tube([device])), device, empty)).toMatchObject({
      boreM: null, lengthM: null, note: expect.any(String) });
  });

  it('refuses a broken position, missing bay or closure ID, or device absent from the tree', () => {
    const device = chute();
    const broken = chute(NaN);
    const withoutId = chute(0.2, { id: undefined });
    const noBayId = tube([device], { id: undefined });
    const noClosureId = placed('bulkhead', '', 0.9, 0.05);
    const badClosure = placed('bulkhead', 'bad', 0.9, NaN);
    for (const [bay, selected] of [[tube([]), device], [tube([broken]), broken], [tube([withoutId]), withoutId],
      [noBayId, device], [tube([device, noClosureId]), device], [tube([device, badClosure]), device]] as const) {
      expect(chargeBay(rocket(bay), selected, empty)).toMatchObject({ boreM: null, lengthM: null, note: expect.any(String) });
    }
  });
});

const userFiles = referenceDir('User files');
const corpusRoots = [
  ['User files', userFiles], ['testing', resolve('../../docs/testing')], ['Flight Data', referenceDir('Flight Data')],
] as const;
const designSuffix = /\.(ork|rkt|cdx1)$/i;

function* corpusFiles(dir: string, prefix: string): Generator<{ file: string; bytes: Uint8Array }> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const file = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) yield* corpusFiles(path, file);
    else if (entry.isFile() && designSuffix.test(file)) yield { file, bytes: readFileSync(path) };
    else if (entry.isFile() && /\.zip$/i.test(file)) {
      let members: Record<string, Uint8Array>;
      try { members = unzipSync(readFileSync(path)); }
      catch { continue; } // The XML corpus test skips unreadable archives too.
      for (const [name, bytes] of Object.entries(members)) {
        if (designSuffix.test(name)) yield { file: `${file}!${name}`, bytes };
      }
    }
  }
}

function corpusMotorLength(ref: OrkMotorRef | undefined): number | null {
  if (!ref) return null;
  if (ref.exMotorId !== undefined) return ref.exDefinition ? ref.exDefinition.length / 1000 : null;
  const row = resolveDbRow(ref).dbMatch;
  return row ? row.length / 1000 : ref.length > 0 ? ref.length : null;
}

function possibleEnds(
  stations: Iterable<AbsoluteStation>, joint: number, name: string | null, fore: boolean,
  motorLengthM: (id: string) => number | null,
): number[] {
  return [...stations].flatMap(station => {
    const { node, start, end } = station;
    const edges: number[] = [];
    if (name === nameOr(node, DISPLAY_NAME[node.type] ?? node.type)) {
      if (node.type === 'nosecone' || node.type === 'transition') edges.push(joint);
      else edges.push(fore ? end : start);
    }
    if (name === 'Motor' && node['motorMount'] === true && node.id) {
      const length = motorLengthM(node.id);
      const motorEnd = end + num(node, 'motorOverhang', 0);
      if (length !== null) edges.push(fore ? motorEnd : motorEnd - length);
    }
    return edges;
  });
}

it.skipIf(!userFiles)('RECOVERY-CHARGES-1: measures every parachute and streamer in the design corpus', () => {
  const started = performance.now();
  let files = 0;
  let devices = 0;
  let measured = 0;
  const byRoot: Record<string, { files: number; devices: number; measured: number }> = {};
  const rejected: string[] = [];
  const rows = [['file', 'device', 'bore_m', 'tube_length_m', 'bay_length_m', 'front', 'back', 'note']];
  const noteCounts = new Map<string, number>();
  for (const [prefix, root] of corpusRoots) {
    if (!root || !existsSync(root)) continue;
    const totals = { files: 0, devices: 0, measured: 0 };
    byRoot[prefix] = totals;
    for (const { file, bytes } of corpusFiles(root, prefix)) {
      files++;
      totals.files++;
      let design: ReturnType<typeof importOrk>;
      try {
        design = /\.ork$/i.test(file) ? importOrk(bytes) : /\.rkt$/i.test(file) ? importRkt(bytes) : importCdx1(bytes);
      } catch (error) {
        rejected.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const stations = absoluteStations(design.tree);
      const lengths = new Map<string, number | null>();
      const motorLengthM = (id: string) => {
        if (!lengths.has(id)) lengths.set(id, corpusMotorLength(design.motors[id]));
        return lengths.get(id) ?? null;
      };
      for (const { node, start, end, parent } of stations.values()) {
        if (node.type !== 'parachute' && node.type !== 'streamer') continue;
        devices++;
        totals.devices++;
        const bay = chargeBay(design.tree, node, motorLengthM);
        const tube = parent?.id && ['bodytube', 'innertube', 'tubecoupler'].includes(parent.type)
          ? stations.get(parent.id) : undefined;
        const tubeLength = tube && tube.end - tube.start;
        if (bay.lengthM !== null) {
          measured++;
          totals.measured++;
          expect(bay.lengthM, file).toBeGreaterThan(0);
          // A bay can run on into a coupler; no coupler in these files reaches further than half its tube or 0.3 m.
          expect(bay.lengthM, file).toBeLessThanOrEqual((tubeLength ?? 0) + Math.max(0.3, 0.5 * (tubeLength ?? 0)));
          if (!bay.note) {
            const center = start + (end - start) / 2;
            const front = possibleEnds(stations.values(), tube!.start, bay.front, true, motorLengthM);
            const back = possibleEnds(stations.values(), tube!.end, bay.back, false, motorLengthM);
            expect(front.some(a => a <= center + 1e-9 && back.some(b => b >= center - 1e-9
              && Math.abs(b - a - bay.lengthM!) <= 1e-9)), `${file}: ${node.name} (${bay.front}, ${bay.back})`).toBe(true);
          }
        }
        for (const note of bay.note?.split(/(?<=\.) (?=Nothing|The (?:design|device)|No |Load |The gas )/) ?? []) {
          noteCounts.set(note, (noteCounts.get(note) ?? 0) + 1);
        }
        rows.push([file, nameOr(node, DISPLAY_NAME[node.type]!), bay.boreM, tubeLength, bay.lengthM, bay.front, bay.back, bay.note]
          .map(value => String(value ?? '').replace(/[\t\r\n]/g, ' ')));
      }
    }
  }
  const output = process.env['CHARGE_BAY_EVIDENCE'];
  if (output) writeFileSync(resolve('../../.lane/evidence/bays.tsv'), `${rows.map(row => row.join('\t')).join('\n')}\n`, 'utf8');
  console.log(JSON.stringify({ files, rejected, devices, measured, byRoot, notes: Object.fromEntries(noteCounts),
    ms: Math.round(performance.now() - started) }));
  expect(devices, 'the available corpus must exercise the geometry reader').toBeGreaterThan(0);
  // 92 of 174 on 28 December 2026: the 65 devices of RASAero files have no inside to read, the other 17 are drawn
  // outside their bay or miss a motor.
  expect(measured / devices, 'most devices of designs with an inside have a bay that can be read').toBeGreaterThan(0.45);
}, 60_000);
