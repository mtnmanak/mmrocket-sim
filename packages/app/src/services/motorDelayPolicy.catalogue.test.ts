import { expect, it } from 'vitest';
import { AEROTECH_RMS_SHIPPED_DELAYS } from '../../scripts/aerotech-delay-policy.mjs';
import { MOTOR_DB } from './motorDb.js';
import { delayConstraint } from './motorDelayPolicy.js';
import { defaultDelay } from './thrustcurve.js';

it('keeps shipped AeroTech RMS delays and defaults aligned with the matrix', () => {
  let checked = 0;
  const mismatches: string[] = [];
  for (const motor of MOTOR_DB) {
    if (motor.manufacturerAbbrev !== 'AeroTech' || motor.type !== 'reload') continue;
    const expected = AEROTECH_RMS_SHIPPED_DELAYS.get(motor.designation.replace(/-\d+A$/i, ''));
    if (expected === undefined) continue;

    checked++;
    const constraint = delayConstraint(motor);
    const shipped = constraint?.kind === 'adjustable' ? constraint.shippedDelay : undefined;
    const actualDefault = defaultDelay(motor);
    if (shipped !== expected || actualDefault !== expected) {
      mismatches.push(`${motor.motorId} (${motor.designation}): matrix ${expected} s, `
        + `policy shipped ${shipped === undefined ? 'unavailable' : `${shipped} s`}, `
        + `default ${actualDefault === null ? 'unavailable' : `${actualDefault} s`}`);
    }
  }

  expect(checked, 'No shipped AeroTech RMS reloads matched the delay matrix').toBeGreaterThan(0);
  expect(mismatches, `AeroTech RMS delay mismatches:\n${mismatches.join('\n')}`).toHaveLength(0);
});
