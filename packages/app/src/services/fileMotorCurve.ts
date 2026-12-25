import { INITIAL_UNITS, noticeNumber, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { curveQuarantineVersion } from './curveCuration.mjs';
import { boundedExId, exToDbEntry, parseRse, type ExMotor } from './exMotors.js';
import { namedMotorManufacturer } from './motorManufacturer.js';
import { manufacturerMatches, MOTOR_DB } from './motorDb.js';
import { baseDesignation, matchImportedMotor, MOTOR_LENGTH_TOLERANCE_MM, type MotorMatchResult } from './motorMatch.js';
import { noteField, noteText } from './noteField.js';
import type { OrkMotorRef } from './orkFile.js';
import type { RepairedMotorSpec } from './thrustcurve.js';
import { decodeXml } from './xmlUtil.js';
import { zipMembers } from './zipMember.js';

export type FileMotorCurves = ReadonlyMap<string, Uint8Array | Error>;

const memberName = (digest: string) => `thrustcurves/${digest}.rse`;
const MIB = 1024 * 1024;
const withheldRows = MOTOR_DB.filter(row => curveQuarantineVersion(row.motorId));

export function readFileCurves(bytes: Uint8Array, refs: Iterable<OrkMotorRef>): FileMotorCurves {
  const names = new Map<string, string>();
  for (const ref of refs) {
    if (ref.exMotorId === undefined && ref.digest && /^[0-9a-f]{32}$/.test(ref.digest)) {
      names.set(memberName(ref.digest), ref.digest);
    }
  }
  const entries = zipMembers(bytes, new Set(names.keys()), '.ork', MIB, 4 * MIB);
  return new Map(Array.from(entries, ([name, data]) => [names.get(name)!, data]));
}

function curveDefinition(bytes: Uint8Array, ref: OrkMotorRef, digest: string): ExMotor {
  const motors = parseRse(decodeXml(bytes).xml);
  if (motors.length !== 1) throw new Error('The curve member must contain exactly one motor');
  const ex = motors[0]!;
  if ((ref.diameter > 0 && Math.abs(ex.diameter - ref.diameter * 1000) > 0.5)
      || (ref.length > 0 && Math.abs(ex.length - ref.length * 1000) > MOTOR_LENGTH_TOLERANCE_MM)) {
    throw new Error('The curve member’s case size differs from the motor reference');
  }
  const maker = namedMotorManufacturer(ref.manufacturer) ?? ex.realManufacturer;
  const slug = `${maker} ${ref.designation}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  delete ex.exitDiameterM;
  return { ...ex, designation: ref.designation, realManufacturer: maker,
    motorId: boundedExId(`ex:file-${digest}-${slug}`), addedAt: 0, origin: 'design-file' };
}

const figures = (ex: ExMotor) => {
  const { totImpulseNs, burnTimeS, totalWeightG } = exToDbEntry(ex);
  return [totImpulseNs, burnTimeS, totalWeightG] as const;
};

function describeFigures([impulse, burnTime, massG]: ReturnType<typeof figures>, units: UnitSelection): string {
  return `${noticeNumber(impulse, 1)} N·s, ${noticeNumber(burnTime, 1)} s, `
    + `${noticeQuantity('mass', massG / 1000, units, { parenthesized: true })} loaded`;
}

export async function withFileCurve(curves: FileMotorCurves | undefined, ref: OrkMotorRef, result: MotorMatchResult): Promise<MotorMatchResult> {
  const { digest } = ref;
  if (ref.exMotorId !== undefined || !digest) return result;
  const member = curves?.get(digest);
  if (!member || result.missing === 'quarantined') return result;
  const ownMotor = result.motor?.meta.exMotorId ? result.motor : undefined;
  if (!ownMotor && !(result.motor && result.otherMaker) && result.missing !== 'database' && result.missing !== 'curve') return result;
  if (withheldRows.some(row => baseDesignation(row.designation) === baseDesignation(ref.designation)
      && manufacturerMatches(ref.manufacturer, row.manufacturerAbbrev, row.designation))) return result;

  try {
    if (member instanceof Error) throw member;
    const ex = curveDefinition(member, ref, digest);
    if (ownMotor) {
      const ownDefinition = (ownMotor.spec as RepairedMotorSpec).exDefinition;
      if (!ownDefinition) return result;
      const own = figures(ownDefinition);
      const file = figures(ex);
      if (own.every((value, i) => Math.abs(value - file[i]!) <= file[i]! * 0.01)) return result;
      const openNote = `Motor “${noteField(ref.designation)}”: your imported motor flies (${describeFigures(own, INITIAL_UNITS)}). `
        + `This file carries a different curve for it (${describeFigures(file, INITIAL_UNITS)}). `
        + 'To fly the file’s curve, remove yours from the EX library and open the file again.';
      return { ...result, openNote, motor: { ...ownMotor, openNote } };
    }
    const loaded = await matchImportedMotor({ ...ref, exMotorId: ex.motorId, exDefinition: ex });
    if (loaded.motor) return loaded;
    throw new Error(loaded.note);
  } catch (error) {
    if (result.motor) return result;
    const reason = noteText(error instanceof Error ? error.message : String(error)).trim().replace(/\.$/, '');
    return { ...result, note: `${result.note} The thrust curve stored in this file could not be used: ${reason}.` };
  }
}

export function fileCurveNote(definitions: Iterable<ExMotor>, units: UnitSelection): string | undefined {
  const names = new Set<string>();
  const descriptions: string[] = [];
  for (const ex of definitions) {
    const key = JSON.stringify([ex.realManufacturer, ex.designation]);
    if (names.has(key)) continue;
    names.add(key);
    if (descriptions.length < 6) descriptions.push(`${noteField(ex.realManufacturer)} ${noteField(ex.designation)} (${describeFigures(figures(ex), units)})`);
  }
  if (!names.size) return undefined;
  const list = names.size > 6 ? `${descriptions.slice(0, 5).join(', ')} and ${names.size - 5} others` : descriptions.join(', ');
  return `Thrust curve taken from the design file, not from the motor database: ${list}. `
    + `The app has not checked ${names.size === 1 ? 'this curve' : 'these curves'}.`;
}
