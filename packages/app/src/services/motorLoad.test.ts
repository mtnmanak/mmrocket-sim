import { afterEach, expect, it, vi } from 'vitest';
import { isHighPower, motorLabel } from './motorDb.js';
import * as thrustcurve from './thrustcurve.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { loadMotorForMount } from './motorLoad.js';
import { labelMotor } from './motorLabels.testSupport.js';

afterEach(() => vi.restoreAllMocks());
it('loads through the Motors tab curve path with its complete metadata and cancellation', async () => {
  const motor = { ...labelMotor('F25W', 'AeroTech'), diameter: 29, delays: '4,6,7,9', delayAdjustable: false };
  const delay = thrustcurve.defaultDelay(motor)!;
  const spec = { designation: motor.designation } as Awaited<ReturnType<typeof thrustcurve.fetchMotorSpec>>;
  const fetch = vi.spyOn(thrustcurve, 'fetchMotorSpec').mockResolvedValue(spec);
  const ctrl = new AbortController();
  const out = await loadMotorForMount(motor, delay, { units: INITIAL_UNITS, signal: ctrl.signal });
  expect(fetch).toHaveBeenCalledWith(motor, delay, ctrl.signal, { units: INITIAL_UNITS });
  expect(out).toEqual({ label: motorLabel(motor, delay), spec, meta: {
    label: motorLabel(motor, delay), manufacturer: motor.manufacturerAbbrev, motorId: motor.motorId,
    availableDelays: [4, 6, 9], autoDelay: false, type: motor.type,
    delayPolicyMotor: {
      designation: 'F25W', manufacturerAbbrev: 'AeroTech', motorId: motor.motorId,
      delayAdjustable: false, delays: '4,6,7,9', diameter: 29, type: 'SU',
    },
    propellant: motor.propInfo, motorCase: motor.caseInfo, highPower: isHighPower(motor),
  } });
  expect((await loadMotorForMount({ ...motor, motorId: 'ex:test' }, delay, { units: INITIAL_UNITS })).meta)
    .toMatchObject({ exMotorId: 'ex:test' });
  const auto = await loadMotorForMount(motor, delay, { units: INITIAL_UNITS, autoDelay: true });
  expect(auto.label).toBe(motorLabel(motor, delay, { autoDelay: true }));
  expect(auto.meta.autoDelay).toBe(true);
});

it('keeps the checked factory-plugged policy on a browser pick for offline Custom handling', async () => {
  const motor = { ...labelMotor('HP-I65W', 'AeroTech'), diameter: 54, delays: 'P' };
  const spec = { designation: motor.designation, ejectionDelay: Infinity } as Awaited<ReturnType<typeof thrustcurve.fetchMotorSpec>>;
  vi.spyOn(thrustcurve, 'fetchMotorSpec').mockResolvedValue(spec);
  const out = await loadMotorForMount(motor, Infinity, { units: INITIAL_UNITS });
  expect(out).toMatchObject({ spec, label: 'I65W-PS', meta: { availableDelays: [Infinity],
    delayPolicyMotor: { designation: 'HP-I65W', manufacturerAbbrev: 'AeroTech', type: 'SU', delays: 'P' } } });
});
