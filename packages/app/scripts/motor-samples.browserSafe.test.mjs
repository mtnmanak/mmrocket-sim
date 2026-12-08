import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import * as samples from './motor-samples.mjs';

const impl = readFileSync(new URL('./motor-samples.mjs', import.meta.url), 'utf8');
const decl = readFileSync(new URL('./motor-samples.d.mts', import.meta.url), 'utf8');

it('declares exactly the motor sample helper runtime exports', () => {
  const declared = [...decl.matchAll(/^export\s+(?:declare\s+)?(?:const|function)\s+(\w+)/gm)]
    .map(m => m[1]).sort();
  expect(declared).toEqual(Object.keys(samples).sort());
});

it('validates and repairs samples without Node imports or globals', () => {
  const code = impl.replace(/^export /gm, '');
  expect(code).not.toMatch(/\b(?:import|require)\s*\(/);
  const result = runInNewContext(`${code}\n({
    valid: sampleListProblem([{ time: 0, thrust: 1 }, { time: 0, thrust: 2 }]),
    invalid: sampleListProblem([{ time: -1, thrust: 1 }, { time: 1, thrust: 0 }]),
    times: flownCurve([{ time: 1, thrust: 1 }, { time: 1, thrust: 1 }]).samples.map(p => p.time)
  })`, {});
  expect(result.valid).toBeNull();
  expect(result.invalid).toMatch(/negative/);
  expect(result.times).toEqual([0, 1]);
});

it('keeps the zero-thrust plateau before an ignition step after time zero', () => {
  const source = [{ time: 0.05, thrust: 0 }, { time: 0.05, thrust: 100 }, { time: 1, thrust: 0 }];
  const { samples: flown, repairs } = samples.flownCurve(source);
  expect(flown.slice(0, 2)).toEqual([{ time: 0, thrust: 0 }, source[0]]);
  expect(flown[2].time).toBeCloseTo(0.050001, 10);
  expect(flown[2].thrust).toBe(100);
  expect(repairs).toEqual(['separated 1 sample sharing t=0.05 s']);
  expect(samples.repairSamples(source).keptIndices).toEqual([0, 1, 2]);
});

it.each([0, 1])('drops a zero-thrust reading at time zero in position %i', zeroIndex => {
  const start = [{ time: 0, thrust: 100 }, { time: 0, thrust: 100 }];
  start[zeroIndex] = { time: 0, thrust: 0 };
  const source = [...start, { time: 1, thrust: 0 }];
  expect(samples.repairSamples(source)).toEqual({
    samples: [source[1 - zeroIndex], source[2]],
    repairs: ['dropped a zero-thrust sample sharing t=0 s'],
    keptIndices: [1 - zeroIndex, 2],
  });
});
