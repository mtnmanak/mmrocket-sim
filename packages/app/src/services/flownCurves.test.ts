import { expect, it } from 'vitest';
import { testMotor } from './autoDelay.testSupport.js';
import { flownCurveReports } from './flownCurves.js';
import { labelMotor } from './motorLabels.testSupport.js';
import type { RepairedMotorSpec } from './thrustcurve.js';
import { exToMotorSpec, type ExMotor } from './exMotors.js';

it('integrates the selected curve at its own points and freezes the file and catalogue ratio below the old warning threshold', () => {
  const motor = testMotor(false, 5);
  const spec: RepairedMotorSpec = { ...motor.spec, times: [0, 0.4, 1.6, 2],
    thrusts: [0, 50, 70, 0], catalogueImpulseNs: 100,
    curveSource: { origin: 'cache', cachedFrom: 'download', file: { simfileId: 'file-7', source: 'cert', format: 'RASP' } } };
  const row = { ...labelMotor('test', 'Estes', 'id'), totImpulseNs: 70 };
  const [curve] = flownCurveReports([['mnt', { ...motor, spec, meta: { ...motor.meta, motorId: 'id' } }]],
    { mnt: 'Centre mount' }, [row]);
  expect(curve).toMatchObject({ mount: 'Centre mount', motor: 'test', catalogueImpulseNs: 100,
    source: 'Browser curve cache · ThrustCurve download · cert · RASP · file file-7' });
  expect(curve?.impulseNs).toBeCloseTo(96, 10);
  expect(curve?.catalogueRatio).toBeCloseTo(0.96, 10);
});

it('falls back to the catalogue for legacy curves and leaves EX and invalid references without a ratio', () => {
  const motor = testMotor(false, 5);
  const row = { ...labelMotor('test', 'Estes', 'id'), totImpulseNs: 80 };
  const entry = { ...motor, meta: { ...motor.meta, motorId: 'id' } };
  const [legacy, imported] = flownCurveReports([['old', entry],
    ['ex', { ...entry, meta: { ...entry.meta, exMotorId: 'ex:test' } }]], {}, [row]);
  expect(legacy).toMatchObject({ catalogueRatio: 1.25, source: 'Stored curve (source unavailable)' });
  expect(imported).toMatchObject({ catalogueImpulseNs: null, catalogueRatio: null, source: 'Imported motor curve' });
  expect(flownCurveReports([['old', entry]], {}, [{ ...row, totImpulseNs: 0 }])[0]?.catalogueRatio).toBeNull();
});

it('identifies an exact EX flight snapshot even when the original motor came from an .eng', () => {
  const motor = testMotor(false, 5);
  const ex: ExMotor = {
    motorId: 'ex:test', realManufacturer: 'Fixture', designation: motor.spec.designation, source: 'eng',
    diameter: 29, length: 100, totalWeightG: 200, propWeightG: 100, delays: '5', addedAt: 0,
    samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 90 }, { time: 2, thrust: 0 }],
    flightSnapshot: motor.spec,
  };
  const spec = exToMotorSpec(ex, 5);
  const [record] = flownCurveReports([['mount', { ...motor, spec }]], {}, []);
  expect(record).toMatchObject({ source: 'Recorded motor curve from a design file', impulseNs: 100, catalogueRatio: null });
});

it('ignores a non-string file ID carried by a stored motor spec', () => {
  const motor = testMotor(false, 5);
  const spec = { ...motor.spec, curveSource: { origin: 'bundle', file: { simfileId: { toString: null }, format: 'RASP' } } };
  const [curve] = flownCurveReports([['mount', { ...motor, spec }]], {}, []);
  expect(curve?.source).toBe('App’s ThrustCurve bundle · RASP');
});
