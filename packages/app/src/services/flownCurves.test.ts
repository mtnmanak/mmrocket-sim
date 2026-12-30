import { expect, it } from 'vitest';
import { probeFlight, testMotor } from './autoDelay.testSupport.js';
import { firingMotors, flownCurveReports } from './flownCurves.js';
import { flownCurveDisplay } from './runDisplay.js';
import { labelMotor } from './motorLabels.testSupport.js';
import type { RepairedMotorSpec } from './thrustcurve.js';
import { exToMotorSpec, parseEng, type ExMotor } from './exMotors.js';

it('OR2611-EXIT-1 labels a design-file curve separately from an imported .rse', () => {
  const ex = { ...parseEng('X77 18 70 5 0.01 0.025 Fixture\n0 0\n0.1 60\n0.8 0')[0]!, source: 'rse' as const };
  const fromFile = { ...ex, motorId: 'ex:file-fixture', origin: 'design-file' as const };
  const motor = testMotor(false, 5);
  const reports = flownCurveReports([['file', { ...motor, spec: exToMotorSpec(fromFile, 5) }],
    ['library', { ...motor, spec: exToMotorSpec(ex, 5) }]], {}, []);
  expect(reports.map(report => report.source)).toEqual(['Thrust curve stored in the design file', 'Imported .rse curve']);
});

it('Dec21:S7a-b1 excludes ignition after the carrying branch landed', () => {
  const result = probeFlight();
  result.events = [
    { type: 'IGNITION', time: 0, motorMountId: 'early' },
    { type: 'GROUND_HIT', time: 10 },
    { type: 'IGNITION', time: 12, motorMountId: 'late' },
  ];
  const installed = [['early', testMotor()], ['late', testMotor()]] as const;
  expect(firingMotors(result, { components: [] }, installed).map(([id]) => id)).toEqual(['early']);
  expect(firingMotors({ ...result, events: result.events.slice(1) }, { components: [] }, installed)).toEqual([]);
  const detached = { ...result, branches: [{ name: 'Main', events: result.events, series: result.series },
    { name: 'Booster', series: result.series, events: [
      { type: 'IGNITION' as const, time: 12, motorMountId: 'late' }, { type: 'GROUND_HIT' as const, time: 15 },
    ] }] };
  expect(firingMotors(detached, { components: [] }, installed).map(([id]) => id)).toEqual(['early', 'late']);
});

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

it('keeps the original impulse in the saved report and the Results and print description', () => {
  const motor = testMotor(false, 5);
  const scale = { fileNs: 95, listedNs: 100, factor: 100 / 95 };
  const spec: RepairedMotorSpec = { ...motor.spec, catalogueImpulseNs: 100, curveScale: scale };
  const [curve] = flownCurveReports([['mount', { ...motor, spec }]], {}, []);
  expect(curve?.impulseNs).toBeCloseTo(100, 8);
  expect(curve?.curveScale).toEqual(scale);
  expect(flownCurveDisplay(curve!).detail).toContain('Scaled from 95.00 N·s to the listed 100.00 N·s');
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

it('ORK111-EXIT recognizes a stated exit when the motor has no published exit', () => {
  const motor = testMotor(false, 5);
  const meta = { ...motor.meta, motorId: 'fixture' };
  const [unknown, stated] = flownCurveReports([['a', { ...motor, meta }],
    ['b', { ...motor, meta: { ...meta, statedNozzleExitM: 0.008 } }]], {}, [], () => null);
  expect(unknown?.missingPublishedExit).toBe(true);
  expect(stated).not.toHaveProperty('missingPublishedExit');
});

it('ignores a non-string file ID carried by a stored motor spec', () => {
  const motor = testMotor(false, 5);
  const spec = { ...motor.spec, curveSource: { origin: 'bundle', file: { simfileId: { toString: null }, format: 'RASP' } } };
  const [curve] = flownCurveReports([['mount', { ...motor, spec }]], {}, []);
  expect(curve?.source).toBe('App’s ThrustCurve bundle · RASP');
});
