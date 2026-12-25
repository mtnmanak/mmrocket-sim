import { INITIAL_UNITS, noticeNumber, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import type { MotorSpec } from '@online-openrocket/engine';
import { curveQuarantineVersion } from './curveCuration.mjs';
import { looseDesignation } from './designationText.js';
import { boundedExId, exToDbEntry, exToMotorSpec, isDesignFileMotor, parseRse, type ExMotor } from './exMotors.js';
import { displayNamedMotorManufacturer, namedMotorManufacturer } from './motorManufacturer.js';
import { manufacturerMatches, MOTOR_DB } from './motorDb.js';
import { baseDesignation, matchImportedMotor, MOTOR_LENGTH_TOLERANCE_MM, type MotorMatchResult } from './motorMatch.js';
import { noteField } from './noteField.js';
import type { OrkMotorRef } from './orkFile.js';
import type { RepairedMotorSpec } from './thrustcurve.js';
import { decodeXml } from './xmlUtil.js';
import { zipMembers } from './zipMember.js';

export type FileMotorCurves = ReadonlyMap<string, Uint8Array | Error>;

const memberName = (digest: string) => `thrustcurves/${digest}.rse`;
const MIB = 1024 * 1024;
const MAX_CURVE_POINTS = 100_000;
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

function curveDefinition(ex: ExMotor, ref: OrkMotorRef, digest: string): ExMotor {
  if ((ref.diameter > 0 && Math.abs(ex.diameter - ref.diameter * 1000) > 0.5)
      || (ref.length > 0 && Math.abs(ex.length - ref.length * 1000) > MOTOR_LENGTH_TOLERANCE_MM)) {
    throw new Error('The curve member’s case size differs from the motor reference');
  }
  const maker = namedMotorManufacturer(ref.manufacturer) ?? namedMotorManufacturer(ex.realManufacturer) ?? 'EX';
  const slug = `${maker} ${ref.designation}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return { ...ex, designation: ref.designation, realManufacturer: maker,
    motorId: boundedExId(`ex:file-${digest}-${slug}`), addedAt: 0, origin: 'design-file' };
}

const figures = (ex: ExMotor, spec: MotorSpec) => {
  const { totImpulseNs, burnTimeS, propWeightG } = exToDbEntry(ex);
  return [totImpulseNs, burnTimeS, spec.masses[0]!, propWeightG / 1000] as const;
};

function describeFigures([impulse, burnTime, loadedKg, propellantKg]: ReturnType<typeof figures>, units: UnitSelection, includePropellant = false): string {
  const mass = (kg: number) => noticeQuantity('mass', kg, units, { parenthesized: true });
  return `${noticeNumber(impulse, 1)} N·s, ${noticeNumber(burnTime, 1)} s, `
    + `${mass(loadedKg)} loaded` + (includePropellant ? `, ${mass(propellantKg)} propellant` : '');
}

type ParsedCurve = { ex: ExMotor; cautions: string[]; points: number; figures: ReturnType<typeof figures> } | { reason: string };
const shortReason = (message: string) => noteField(message.trim().replace(/\.$/, ''), 300);

function parseMember(member: Uint8Array | Error, units: UnitSelection): ParsedCurve {
  try {
    if (member instanceof Error) throw member;
    const notes: string[] = [];
    const ex = parseRse(decodeXml(member).xml, notes, units, { designFile: true })[0]!;
    const prefix = `${noteField(ex.designation)}: `;
    const cautions = [...new Set(notes.map(note => shortReason(note.startsWith(prefix) ? note.slice(prefix.length) : note)))];
    const spec = exToMotorSpec(ex, Infinity);
    return { ex, cautions, points: Math.max(ex.samples.length, spec.times.length), figures: figures(ex, spec) };
  } catch (error) {
    return { reason: shortReason(error instanceof Error ? error.message : String(error)) };
  }
}

function withheld(designation: string, maker: string | undefined): boolean {
  const base = looseDesignation(baseDesignation(designation));
  return withheldRows.some(row => [row.designation, row.commonName].some(name =>
    looseDesignation(baseDesignation(name)) === base)
    && manufacturerMatches(maker, row.manufacturerAbbrev, row.designation));
}

function refused(result: MotorMatchResult, reason: string): MotorMatchResult {
  if (result.motor) return result;
  return { ...result, note: `${result.note} The thrust curve stored in this file could not be used: ${reason}.` };
}

/** One cache and one point budget per import, including catalogue retries. */
export function fileCurveResolver(curves: FileMotorCurves | undefined, units: UnitSelection = INITIAL_UNITS) {
  const parsed = new Map<string, ParsedCurve>();
  const archivedCounts = new WeakMap<ExMotor, number>();
  const charges = new WeakMap<MotorMatchResult, number>();
  let used = 0;
  const charge = (result: MotorMatchResult, points: number) => {
    if (result.motor) {
      charges.set(result, points);
      used += points;
    }
    return result;
  };
  const exceedsBudget = (points: number) => used + points > MAX_CURVE_POINTS;
  const overBudget = (ref: OrkMotorRef, result?: MotorMatchResult) =>
    refused(result && !result.motor ? result : { missing: 'curve', note: `Motor “${noteField(ref.designation)}” was left unloaded.` },
      'the design exceeds the 100,000 point limit for file curves');

  return async (ref: OrkMotorRef, match: () => Promise<MotorMatchResult>, previous?: MotorMatchResult): Promise<MotorMatchResult> => {
    if (previous) used -= charges.get(previous) ?? 0;
    const archived = ref.exDefinition;
    if (ref.exMotorId !== undefined && archived && isDesignFileMotor(archived) && !ref.exMotorMissing) {
      let count = archivedCounts.get(archived);
      if (count === undefined) {
        try {
          count = Math.max(archived.samples.length, exToMotorSpec(archived, ref.delay).times.length);
        } catch {
          return match();
        }
        archivedCounts.set(archived, count);
      }
      return exceedsBudget(count) ? overBudget(ref) : charge(await match(), count);
    }

    const result = await match();
    const { digest } = ref;
    if (ref.exMotorId !== undefined || !digest) return result;
    const member = curves?.get(digest);
    if (!member || result.missing === 'quarantined') return result;
    const ownMotor = result.motor?.meta.exMotorId ? result.motor : undefined;
    if (!ownMotor && !(result.motor && result.otherMaker) && result.missing !== 'database' && result.missing !== 'curve') return result;
    let base = parsed.get(digest);
    if (!base) {
      base = parseMember(member, units);
      parsed.set(digest, base);
    }
    const maker = namedMotorManufacturer(ref.manufacturer)
      ?? ('ex' in base ? namedMotorManufacturer(base.ex.realManufacturer) : null);
    if (withheld(ref.designation, maker ?? undefined)) return result;
    if ('reason' in base) return refused(result, base.reason);

    try {
      const ex = curveDefinition(base.ex, ref, digest);
      if (ownMotor) {
        const ownDefinition = (ownMotor.spec as RepairedMotorSpec).exDefinition;
        if (!ownDefinition) return result;
        const own = figures(ownDefinition, ownMotor.spec);
        const file = base.figures;
        if (own.every((value, i) => Math.abs(value - file[i]!) <= file[i]! * 0.01)) return result;
        const openNote = `Motor “${noteField(ref.designation)}”: your imported motor flies (${describeFigures(own, units, true)}). `
          + `This file carries a different curve for it (${describeFigures(file, units, true)}). `
          + 'To fly the file’s curve, remove yours from the EX library and open the file again.';
        return { ...result, infoNote: undefined, openNote, motor: { ...ownMotor, openNote } };
      }
      if (exceedsBudget(base.points)) return overBudget(ref, result);
      const loaded = await matchImportedMotor({ ...ref, exMotorId: ex.motorId, exDefinition: ex });
      if (!loaded.motor) return refused(result, shortReason(loaded.note));
      if (!base.cautions.length) return charge(loaded, base.points);
      const cautions = `Motor “${noteField(ref.designation, 160)}”: ${base.cautions.join('. ')}.`;
      const openNote = [loaded.openNote, cautions].filter(Boolean).join(' ');
      return charge({ ...loaded, openNote, motor: { ...loaded.motor, openNote } }, base.points);
    } catch (error) {
      return refused(result, shortReason(error instanceof Error ? error.message : String(error)));
    }
  };
}

export function fileCurveNote(definitions: Iterable<{ ex: ExMotor; spec: MotorSpec }>, units: UnitSelection): string | undefined {
  const names = new Set<string>();
  const descriptions: string[] = [];
  for (const { ex, spec } of definitions) {
    const maker = displayNamedMotorManufacturer(ex.realManufacturer);
    const values = figures(ex, spec);
    const key = JSON.stringify([maker, ex.designation, values]);
    if (names.has(key)) continue;
    names.add(key);
    if (descriptions.length < 6) {
      const name = (maker ? `${noteField(maker)} ` : '') + noteField(ex.designation);
      descriptions.push(`${name} (${describeFigures(values, units)})`);
    }
  }
  if (!names.size) return undefined;
  const list = names.size > 6 ? `${descriptions.slice(0, 5).join(', ')} and ${names.size - 5} others` : descriptions.join(', ');
  return `Thrust curve taken from the design file, not from the motor database: ${list}. `
    + `The app has not checked ${names.size === 1 ? 'this curve' : 'these curves'}.`;
}
