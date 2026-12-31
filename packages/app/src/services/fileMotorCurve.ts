import { INITIAL_UNITS, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import type { MotorSpec } from '@online-openrocket/engine';
import { curveQuarantineVersion } from './curveCuration.mjs';
import { looseDesignation } from './designationText.js';
import { boundedExId, exMotorTextRefusal, exToDbEntry, exToMotorSpec, parseRse, type ExMotor } from './exMotors.js';
import { displayNamedMotorManufacturer, namedMotorManufacturer } from './motorManufacturer.js';
import { manufacturerMatches, MOTOR_DB } from './motorDb.js';
import { baseDesignation, matchImportedMotor, MOTOR_LENGTH_TOLERANCE_MM, type MotorMatchResult } from './motorMatch.js';
import { noteField, noteText } from './noteField.js';
import type { OrkMotorRef } from './orkFile.js';
import { fileImpulseNs, scaledCurveFlightNote, specFileThrusts, type RepairedMotorSpec } from './thrustcurve.js';
import { XmlDoctypeRefused } from './xmlParse.js';
import { decodeXml } from './xmlUtil.js';
import { zipMembers } from './zipMember.js';

export type FileMotorCurves = ReadonlyMap<string, Uint8Array | Error>;

const memberName = (digest: string) => `thrustcurves/${digest}.rse`;
const MIB = 1024 * 1024;
const MAX_CURVE_POINTS = 100_000;
const withheldRows = MOTOR_DB.filter(row => curveQuarantineVersion(row.motorId));
const REASON_LIMIT = 300;
const FIGURE_DIGITS = 9;
// Built from a string: the Worker bundle must stay ASCII, and a regex literal keeps its raw characters.
const STORED_MEMBER = new RegExp('“thrustcurves/[0-9a-f]{32}[.]rse”');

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
    throw new Error('the motor case size in the curve differs from the size in the design');
  }
  const maker = namedMotorManufacturer(ref.manufacturer) ?? namedMotorManufacturer(ex.realManufacturer) ?? 'EX';
  const slug = `${maker} ${ref.designation}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return { ...ex, designation: ref.designation, realManufacturer: maker,
    motorId: boundedExId(`ex:file-${digest}-${slug}`), addedAt: 0, origin: 'design-file' };
}

type Figures = readonly [impulseNs: number, burnTimeS: number, loadedKg: number, propellantKg: number];

/** Impulse, burn time, loaded mass and propellant as flown, without floating-point residue. */
const figures = (ex: ExMotor, spec: MotorSpec, { totImpulseNs, burnTimeS } = exToDbEntry(ex)): Figures => {
  const round = (value: number) => Number(value.toPrecision(FIGURE_DIGITS));
  const loadedKg = spec.masses[0]!;
  return [round(totImpulseNs), round(burnTimeS), round(loadedKg), round(loadedKg - spec.masses.at(-1)!)];
};

const withinFileTolerance = (flown: number, file: number, tolerance = 0.01): boolean =>
  Math.abs(flown - file) <= file * tolerance * (1 + 1e-9);

function catalogueDifference(ref: OrkMotorRef, spec: MotorSpec, file: Figures, peakThrustN: number, units: UnitSelection): string | undefined {
  const thrusts = specFileThrusts(spec);
  const samples = spec.times.map((time, i) => ({ time, thrust: thrusts[i]! }));
  const describeDifference = (actual: number, expected: number, label: string, unit: string, tolerance = 0.01) => {
    const format = (value: number) => unit === 'kg' ? noticeQuantity('mass', value, units, { parenthesized: true })
      : `${Number(value.toPrecision(4))} ${unit}`;
    return !withinFileTolerance(actual, expected, tolerance)
      ? `${label} (${format(actual)} in the catalogue file, ${format(expected)} in the design file)`
      : undefined;
  };
  const loaded = spec.masses[0];
  const casing = spec.masses.at(-1);
  const differences = [
    describeDifference(fileImpulseNs({ samples }), file[0], 'total impulse', 'N·s'),
    describeDifference(spec.times.at(-1) ?? 0, file[1], 'burn time', 's'),
    describeDifference(thrusts.reduce((peak, thrust) => Math.max(peak, thrust), 0), peakThrustN, 'peak thrust', 'N', 0.10),
    loaded === undefined ? undefined : describeDifference(loaded, file[2], 'loaded mass', 'kg'),
    loaded === undefined || casing === undefined ? undefined : describeDifference(loaded - casing, file[3], 'propellant mass', 'kg'),
  ].filter(text => text !== undefined);
  const last = differences.pop();
  if (last === undefined) return;
  const list = differences.length ? `${differences.join(', ')} and ${last}` : last;
  return `Motor “${noteField(ref.designation)}”: the catalogue file differs from the design file in ${list}.`
    + scaledCurveFlightNote(spec);
}

function describeFigures([impulse, burnTime, loadedKg, propellantKg]: Figures, units: UnitSelection,
  { propellant = false, digits = 4, exactMass = false } = {}): string {
  const number = (value: number) => Number(value.toPrecision(digits));
  const mass = (kg: number) => exactMass ? `${Number((kg * 1000).toPrecision(FIGURE_DIGITS))} g`
    : noticeQuantity('mass', kg, units, { parenthesized: true });
  return `${number(impulse)} N·s, ${number(burnTime)} s, `
    + `${mass(loadedKg)} loaded` + (propellant ? `, ${mass(propellantKg)} propellant` : '');
}

/** All four figures, with as many digits as it takes to tell them from the others. */
function describeApart(values: Figures, others: readonly Figures[], units: UnitSelection): string {
  for (let digits = 4; digits <= FIGURE_DIGITS; digits++) {
    const text = describeFigures(values, units, { propellant: true, digits });
    if (others.every(other => describeFigures(other, units, { propellant: true, digits }) !== text)) return text;
  }
  return describeFigures(values, units, { propellant: true, digits: FIGURE_DIGITS, exactMass: true });
}

type ParsedCurve = { ex: ExMotor; cautions: string[]; points: number; figures: Figures; peakThrustN: number } | { reason: string };

/** One reason without its full stop. A cut one never ends inside an escape marker or an open quotation. */
function shortReason(message: string): string {
  const text = Array.from(noteText(message.trim().replace(/\.$/, '')));
  if (text.length <= REASON_LIMIT) return text.join('');
  const cut = text.slice(0, REASON_LIMIT).join('').replace(/\[(?:U(?:\+[0-9A-F]*)?)?$/, '');
  return `${cut}…${cut.split('“').length > cut.split('”').length ? '”' : ''}`;
}

function parseMember(member: Uint8Array | Error, units: UnitSelection): ParsedCurve {
  try {
    if (member instanceof Error) {
      const message = member.message.replace('Not a readable .ork archive — ', '')
        .replace(STORED_MEMBER, 'the stored curve')
        .replace('for these members', 'for stored curves')
        .replace(' — the archive is damaged or crafted, not a rocket design', '');
      return { reason: shortReason(message) };
    }
    const notes: string[] = [];
    const ex = parseRse(decodeXml(member).xml, notes, units, { designFile: true })[0]!;
    const textRefusal = exMotorTextRefusal(ex);
    if (textRefusal) return { reason: textRefusal };
    const prefix = `${noteField(ex.designation)}: `;
    const cautions = [...new Set(notes.map(note => shortReason(note.startsWith(prefix) ? note.slice(prefix.length) : note)))];
    const spec = exToMotorSpec(ex, Infinity);
    const dbEntry = exToDbEntry(ex);
    return { ex, cautions, points: Math.max(ex.samples.length, spec.times.length),
      figures: figures(ex, spec, dbEntry), peakThrustN: dbEntry.maxThrustN ?? 0 };
  } catch (error) {
    // Its own advice, to delete a line, is about the design file and not about the curve inside it.
    if (error instanceof XmlDoctypeRefused) return { reason: 'the stored curve starts with a DOCTYPE line, which the app does not read' };
    return { reason: shortReason(error instanceof Error ? error.message : String(error)) };
  }
}

/** Is this a motor whose curve the app withholds? `makers`: what the design and its curve state, stand-ins included. */
function withheld(designation: string, makers: readonly (string | undefined)[]): boolean {
  const base = looseDesignation(baseDesignation(designation));
  const named = makers.map(displayNamedMotorManufacturer).filter(maker => maker !== null);
  return withheldRows.some(row => {
    const fullName = looseDesignation(baseDesignation(row.designation)) === base;
    if (!fullName && looseDesignation(baseDesignation(row.commonName)) !== base) return false;
    if (named.some(maker => manufacturerMatches(maker, row.manufacturerAbbrev, row.designation))) return true;
    // No maker the catalogue knows ("N/A", "None"): the full designation decides.
    return fullName && !named.some(maker => MOTOR_DB.some(other => manufacturerMatches(maker, other.manufacturerAbbrev)));
  });
}

function refused(result: MotorMatchResult, reason: string): MotorMatchResult {
  if (result.motor) return result;
  return { ...result, note: `${result.note} The thrust curve stored in this file could not be used: ${reason}.` };
}

/** One cache and one point budget per import, including catalogue retries. */
export function fileCurveResolver(curves: FileMotorCurves | undefined, units: UnitSelection = INITIAL_UNITS) {
  const parsed = new Map<string, ParsedCurve>();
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
  return async (ref: OrkMotorRef, match: () => Promise<MotorMatchResult>, previous?: MotorMatchResult): Promise<MotorMatchResult> => {
    if (previous) used -= charges.get(previous) ?? 0;
    const result = await match();
    const { digest } = ref;
    if (ref.exMotorId !== undefined || !digest) return result;
    const member = curves?.get(digest);
    if (!member || result.missing === 'quarantined') return result;
    const ownMotor = result.motor?.meta.exMotorId ? result.motor : undefined;
    const catalogueMotor = !ownMotor && !result.otherMaker ? result.motor : undefined;
    if (!ownMotor && !result.motor && result.missing !== 'database' && result.missing !== 'curve') return result;
    let base = parsed.get(digest);
    if (!base) {
      base = parseMember(member, units);
      parsed.set(digest, base);
    }
    const textRefusal = exMotorTextRefusal({ designation: ref.designation, realManufacturer: ref.manufacturer });
    if (textRefusal) return refused(result, textRefusal);
    if (withheld(ref.designation, [ref.manufacturer, 'ex' in base ? base.ex.realManufacturer : undefined])) {
      return result.missing === 'curve' ? refused(result, "a file once published for this motor held another motor's data, so the app uses no stored copy") : result;
    }
    if ('reason' in base) return refused(result, base.reason);

    try {
      const ex = curveDefinition(base.ex, ref, digest);
      if (catalogueMotor) {
        const { digestNote, openNote: priorNote, ...rest } = result;
        const otherNotes = priorNote?.split('\n').filter(note => note !== digestNote) ?? [];
        const difference = catalogueDifference(ref, catalogueMotor.spec, base.figures, base.peakThrustN, units);
        const openNote = [...otherNotes, difference].filter(Boolean).join('\n') || undefined;
        return { ...rest, openNote, motor: { ...catalogueMotor, openNote } };
      }
      if (ownMotor) {
        const ownDefinition = (ownMotor.spec as RepairedMotorSpec).exDefinition;
        if (!ownDefinition) return result;
        const ownRow = exToDbEntry(ownDefinition);
        const own = figures(ownDefinition, ownMotor.spec, ownRow);
        const file = base.figures;
        const ownPeak = ownRow.maxThrustN ?? 0;
        const peakDiffers = !withinFileTolerance(ownPeak, base.peakThrustN, 0.10);
        if (!peakDiffers && own.every((value, i) => withinFileTolerance(value, file[i]!))) return result;
        const peakText = (peak: number) => peakDiffers ? `, ${Number(peak.toPrecision(4))} N peak thrust` : '';
        const openNote = (result.openNote ? `${result.openNote}\n` : '') + `Motor “${noteField(ref.designation)}”: your imported motor flies (${describeApart(own, [file], units)}${peakText(ownPeak)}). `
          + `This file carries a different curve for it (${describeApart(file, [own], units)}${peakText(base.peakThrustN)}). `
          + 'To fly the file’s curve, remove yours from the EX library and open the file again.';
        return { ...result, infoNote: undefined, openNote, motor: { ...ownMotor, openNote } };
      }
      if (exceedsBudget(base.points)) return refused(result, 'the design exceeds the 100,000 point limit for thrust curves stored in the file');
      const loaded = await matchImportedMotor({ ...ref, exMotorId: ex.motorId, exDefinition: ex });
      if (!loaded.motor) return refused(result, shortReason(loaded.note));
      if (!base.cautions.length) return charge(loaded, base.points);
      const openNote = [loaded.openNote, ...base.cautions.map(caution => `Motor “${noteField(ref.designation, 160)}”: ${caution}.`)]
        .filter(Boolean).join('\n');
      return charge({ ...loaded, openNote, motor: { ...loaded.motor, openNote } }, base.points);
    } catch (error) {
      return refused(result, shortReason(error instanceof Error ? error.message : String(error)));
    }
  };
}

export function fileCurveNote(definitions: Iterable<{ ex: ExMotor; spec: MotorSpec }>, units: UnitSelection): string | undefined {
  const names = new Set<string>();
  const rows = new Map<ExMotor, ReturnType<typeof exToDbEntry>>();
  const entries: { name: string; values: Figures; description: string }[] = [];
  for (const { ex, spec } of definitions) {
    const maker = displayNamedMotorManufacturer(ex.realManufacturer);
    let row = rows.get(ex);
    if (!row) rows.set(ex, row = exToDbEntry(ex));
    const values = figures(ex, spec, row);
    const key = JSON.stringify([maker, ex.designation, values]);
    if (names.has(key)) continue;
    names.add(key);
    if (entries.length < 6) {
      const name = (maker ? `${noteField(maker)} ` : '') + noteField(ex.designation);
      entries.push({ name, values, description: describeFigures(values, units) });
    }
  }
  if (!names.size) return undefined;
  const visible = names.size > 6 ? entries.slice(0, 5) : entries;
  const descriptions = visible.map(entry => {
    const sameDisplay = visible.filter(other => other.name === entry.name && other.description === entry.description);
    if (sameDisplay.length === 1) return `${entry.name} (${entry.description})`;
    return `${entry.name} (${describeApart(entry.values, sameDisplay.filter(other => other !== entry).map(other => other.values), units)})`;
  });
  const list = names.size > 6 ? `${descriptions.join(', ')} and ${names.size - 5} others` : descriptions.join(', ');
  const plural = names.size !== 1;
  return `Thrust ${plural ? 'curves' : 'curve'} taken from the design file: ${list}. `
    + `The app has not checked ${plural ? 'these curves' : 'this curve'}.`;
}
