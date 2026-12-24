import type { MotorSpec } from '@online-openrocket/engine';
import type { UnitSelection } from '../prefs/units.js';
import { isHighPower, motorLabel } from './motorDb.js';
import type { MotorMeta } from './simReport.js';
import { fetchMotorSpec, type TcMotor } from './thrustcurve.js';
import { delayPolicy, motorDelayFacts, policyDelayOptions } from './motorDelayPolicy.js';
import { exToMotorSpec, type ExMotor } from './exMotors.js';

export type MotorSelection = (() => boolean) & {
  settled?: () => void;
  ended?: Promise<'cancelled' | 'timeout'>;
};

export const MOTOR_PICK_TIMEOUT = 'The motor curve did not load. Check the connection and try again. If it happens again, reload the page.';

/** Shared curve choice and metadata for the Motors tab and motor links. */
export async function loadMotorForMount(motor: TcMotor, delay: number, opts: {
  units: UnitSelection; signal?: AbortSignal; autoDelay?: boolean; exDefinition?: ExMotor;
}): Promise<{ label: string; spec: MotorSpec; meta: MotorMeta }> {
  const spec = opts.exDefinition ? exToMotorSpec(opts.exDefinition, delay)
    : await fetchMotorSpec(motor, delay, opts.signal, { units: opts.units });
  const label = motorLabel(motor, delay, { autoDelay: opts.autoDelay === true });
  return { label, spec, meta: {
    label, manufacturer: motor.manufacturerAbbrev,
    ...(motor.motorId.startsWith('ex:') ? { exMotorId: motor.motorId } : { motorId: motor.motorId }),
    availableDelays: policyDelayOptions(motor), autoDelay: opts.autoDelay === true,
    ...(delayPolicy(motor).kind !== 'unknown' ? { delayPolicyMotor: motorDelayFacts(motor) } : {}),
    type: 'type' in motor && typeof motor.type === 'string' ? motor.type : undefined,
    propellant: motor.propInfo, motorCase: motor.caseInfo, highPower: isHighPower(motor),
  } };
}
