import { expect, it } from 'vitest';
import { rasaeroMotorNameRows } from './build-rasaero-motor-names.mjs';

it('CDX1-NAMES-1 keeps only the four motor name and case fields', () => {
  const input = [
    '; comment',
    ' Test-7P 29 123.5 7-P 0.009 0.080 AT ; inline comment',
    '0.1 56.2',
    '0.2 0',
    'Test-7P 29 123.5 7-P 0.009 0.080 AT',
    'Test-7P 29 123.5 7-P 0.009 0.080 LR',
    'Test-7P 29 140 7-P 0.009 0.080 AT',
    'Invalid 0 140 P 0.009 0.080 AT',
    'Invalid 29 140 P 0.090 0.080 AT',
  ].join('\r\n');
  expect(rasaeroMotorNameRows(input)).toEqual([
    ['AT', 'Test-7P', 29, 123.5], ['LR', 'Test-7P', 29, 123.5], ['AT', 'Test-7P', 29, 140],
  ]);
});
