import { describe, expect, it } from 'vitest';
import type { MotorSpec } from '@online-openrocket/engine';
import { savedConfigLabel, type MountMotor, type SavedConfig } from './design.js';
import { MOTOR_DB } from '../services/motorDb.js';

/**
 * The configuration label the Flight configurations panel and the run's
 * "Flight config" column both print. It moved here from App.tsx with the
 * domain types (audit 2026-09-22, row 497); these pin what it said there.
 */

const SPEC = { designation: 'H128' } as MotorSpec;
const mm = (label: string): MountMotor => ({
  label, spec: SPEC, meta: { label }, ignition: { event: 'automatic', delay: 0 },
});
const config = (over: Partial<SavedConfig>): SavedConfig => ({
  id: 'cfg', name: null, isDefault: false, motors: {}, ...over,
});

describe('savedConfigLabel', () => {
  it('J1 counts clustered motors and enclosing pods in unnamed configurations', () => {
    const c = config({ motors: { a: mm('H128-10') } });
    expect(savedConfigLabel(c, { components: [{ type: 'stage', children: [{ type: 'podset', instanceCount: 3,
      children: [{ type: 'innertube', id: 'a', cluster: '4-ring', motorMount: true }] }] }] }))
      .toBe('[12× H128-10]');
  });

  it('identifies a restored clustered motor with a blank label in an unnamed configuration', () => {
    const c = config({ motors: { a: mm(' \u0001 ') } });
    expect(savedConfigLabel(c, { components: [{ type: 'stage', children: [
      { type: 'innertube', id: 'a', cluster: '4-ring', motorMount: true },
    ] }] })).toBe('[4× Unknown motor]');
    expect(savedConfigLabel(c)).toBe('[Unknown motor]');
  });

  it('J1 counts unresolved motors when their configuration still records mount ids', () => {
    const c = config({ unmatched: ['K550W'], unmatchedRefs: { a: { designation: 'K550W', manufacturer: 'AeroTech',
      diameter: 0.054, length: 0.3, delay: 10 } } });
    expect(savedConfigLabel(c, { components: [{ type: 'stage', children: [
      { type: 'innertube', id: 'a', cluster: '4-ring', motorMount: true },
    ] }] })).toBe('[4× K550W]');
  });
  it('a named configuration reads as its name', () => {
    expect(savedConfigLabel(config({ name: 'Windy day', motors: { a: mm('H128-10') } }))).toBe('Windy day');
  });

  it('a nameless one reads as its motor set, never as its id', () => {
    expect(savedConfigLabel(config({ motors: { a: mm('H128-10'), b: mm('F39-6') } }))).toBe('[H128-10, F39-6]');
  });

  it('uses the same bare adjustable model in the picker as in a flown configuration', () => {
    const row = MOTOR_DB.find(m => m.designation === 'H128W' && m.manufacturerAbbrev === 'AeroTech')!;
    const motor = mm('H128W-6');
    motor.spec = { ...motor.spec, designation: row.designation, ejectionDelay: 6 };
    motor.meta = { ...motor.meta, motorId: row.motorId, manufacturer: row.manufacturerAbbrev };
    expect(savedConfigLabel(config({ motors: { a: motor } }))).toBe('[H128W]');
  });

  it('names the motors the import could not match too, or an unmatched-only set reads "No motors"', () => {
    expect(savedConfigLabel(config({ motors: { a: mm('H128-10') }, unmatched: ['K550W-L'] })))
      .toBe('[H128-10, K550W-L]');
    expect(savedConfigLabel(config({ unmatched: ['K550W-L'] }))).toBe('[K550W-L]');
  });

  it('says "No motors" only when there are none of either', () => {
    expect(savedConfigLabel(config({}))).toBe('No motors');
    expect(savedConfigLabel(config({ motors: { a: mm('') } }))).toBe('[Unknown motor]');
  });
});
