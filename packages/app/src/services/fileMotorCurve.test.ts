// @vitest-environment happy-dom
import { strToU8, Zip, ZipPassThrough, zipSync } from 'fflate';
import { afterEach, expect, it, vi } from 'vitest';
import { motorMounts, defaultTree, updateNode } from '../tree/treeModel.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { API_XML_LIMITS } from '../../../api/src/xmlLimits.js';
import { curveQuarantineVersion } from './curveCuration.mjs';
import { parseDesignFile } from './designFile.js';
import { describeFile } from './describeFile.js';
import { loadExMotors, parseEng } from './exMotors.js';
import { withFlownNozzles } from './flownNozzles.js';
import { applyImportPlan, importMark, planConfigSwitch, planImport, resolveImportMotors, type ImportSinks } from './importApply.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay } from './motorDb.js';
import { matchImportedMotor, type resolveDbRow } from './motorMatch.js';
import { stageMotors } from './nozzleFollow.js';
import { collectOpenMotorIdentities } from './openMotorChoices.js';
import { exportOrk, type OrkExportMotor, type OrkMotorRef } from './orkFile.js';
import { planHeadlessImport, simulateFile } from './simulateFile.js';
import { bundledOnlyFetchSpec, type RepairedMotorSpec } from './thrustcurve.js';
import { statedWeightTextFor } from './unitText.js';
import { currentXmlParser, setXmlParser } from './xmlParse.js';
import { createJsXmlParser } from './xmlParseJs.js';
import { MAX_ZIP_MEMBER_BYTES } from './zipMember.js';

const digest = '1'.repeat(32);
const member = (key = digest) => `thrustcurves/${key}.rse`;
const curve = ({ diameter = 18, length = 70, thrust = 30, code = 'I32N', maker = 'Fixture maker' } = {}) =>
  `<engine mfg="${maker}" code="${code}" dia="${diameter}" len="${length}" initWt="25" propWt="10" delays="3,5,1000" exitDia="5">
    <comments>Private fixture comment</comments><data>
      <eng-data t="0" f="0"/><eng-data t="0.1" f="${thrust}"/><eng-data t="1" f="${thrust}"/><eng-data t="1.1" f="0"/>
    </data></engine>`;

const known = MOTOR_DB.find(row => row.designation === 'C6' && row.manufacturerAbbrev === 'Estes')!;
const knownMotor: OrkExportMotor = { designation: known.designation, manufacturer: known.manufacturerAbbrev,
  diameter: known.diameter / 1000, length: known.length / 1000, delay: 5, digest };
const unknownMotor: OrkExportMotor = { designation: 'ZQ333N', manufacturer: 'Fixture maker',
  diameter: 0.018, length: 0.07, delay: 3, digest, statedNozzleExitM: 0.00734 };
const fixtureBytes = strToU8(curve());
const ctx = { launch: DEFAULT_CONDITIONS, text: statedWeightTextFor(INITIAL_UNITS) };
const offline = (ref: OrkMotorRef, resolveRow: typeof resolveDbRow) =>
  matchImportedMotor(ref, { resolveRow, exMotors: [], fetchSpec: bundledOnlyFetchSpec });

afterEach(() => {
  localStorage.clear();
  setCatalogueOverlay(null);
});

function design(motor: OrkExportMotor, tree = defaultTree()): string {
  const mount = motorMounts(tree)[0]!.id!;
  return exportOrk({ name: 'Curve fixture', tree, motors: { [mount]: motor } }).replace('version="1.10"', 'version="1.11"');
}

function archive(xml: string, entries: Record<string, Uint8Array> = {}) {
  return zipSync({ 'rocket.ork': strToU8(xml), ...entries }).buffer as ArrayBuffer;
}

function configurations(motors: OrkExportMotor[]) {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const configs = motors.map((motor, i) => ({ id: `config-${i}`, name: `Config ${i}`,
    isDefault: i === 0, motors: { [mount]: motor } }));
  return exportOrk({ name: 'Curve configurations', tree, configs, activeConfigId: configs[0]!.id,
    motors: configs[0]!.motors }).replace('version="1.10"', 'version="1.11"');
}

const parse = (data: ArrayBuffer) => parseDesignFile(data, 'fixture.ork', { presets: [] });
const onlyMotor = (motors: Awaited<ReturnType<typeof planHeadlessImport>>['snapshot']['mountMotors']) =>
  Object.values(motors)[0];

it('2 preserves the catalogue snapshot, notes, references and fingerprint with a different file curve', async () => {
  const xml = design(knownMotor);
  const plain = await parse(archive(xml));
  const zipped = await parse(archive(xml, { [member()]: strToU8(curve({ diameter: known.diameter, length: known.length })) }));
  const before = await planHeadlessImport({ ...zipped, fileCurves: undefined });
  const after = await planHeadlessImport(zipped);
  expect(onlyMotor(before.snapshot.mountMotors)?.meta.motorId).toBe(known.motorId);
  expect(onlyMotor(after.snapshot.mountMotors)).toEqual(onlyMotor(before.snapshot.mountMotors));
  expect(Object.values(zipped.motors).map(({ mountId: _id, ...ref }) => ref))
    .toEqual(Object.values(plain.motors).map(({ mountId: _id, ...ref }) => ref));
  expect(after.note).toEqual(before.note);
  expect(importMark(after)).toBe(importMark(before));
  const flown = await simulateFile(archive(xml, { [member()]: fixtureBytes }), 'fixture.ork', { presets: [] });
  const baseline = await simulateFile(archive(xml), 'fixture.ork', { presets: [] });
  expect(flown.run.designFingerprint).toMatch(/^fp/);
  expect(flown.run.designFingerprint).toBe(baseline.run.designFingerprint);
});

it('1 uses the name, maker, ignition, delay and exit of each reference to one curve', async () => {
  const motors = [unknownMotor, { ...unknownMotor, designation: 'ZQ334N', manufacturer: 'Other fixture maker' },
    { ...unknownMotor, designation: 'ZQ335N', manufacturer: undefined, delay: 5, ignitionEvent: 'launch', ignitionDelay: 0.1 }];
  const parsed = await parse(archive(configurations(motors), { [member()]: fixtureBytes }));
  expect(parsed.fileCurves?.get(digest)).toEqual(fixtureBytes);
  const plan = await planHeadlessImport(parsed);
  const loaded = plan.snapshot.savedConfigs.map(c => onlyMotor(c.motors));
  expect(loaded.map(m => m?.spec.designation)).toEqual(motors.map(m => m.designation));
  expect(loaded.map(m => m?.meta.statedNozzleExitM)).toEqual(motors.map(m => m.statedNozzleExitM));
  expect(loaded[2]).toMatchObject({ ignition: { event: 'launch', delay: 0.1 }, spec: { ejectionDelay: 5 } });
  expect(plan.embeddedExMotors?.map(ex => ex.realManufacturer)).toEqual(['Fixture maker', 'Other fixture maker', 'Fixture maker']);
  expect(plan.embeddedExMotors?.map(ex => ex.addedAt)).toEqual([0, 0, 0]);
  expect(new Set(loaded.map(m => m?.meta.exMotorId)).size).toBe(3);
  expect(loaded.every(m => m?.meta.orkDigest === digest)).toBe(true);
  expect(JSON.stringify(plan)).not.toContain('Private fixture comment');
});

it('reads only exact lowercase digest members for references without an EX id', async () => {
  const upper = 'AB'.repeat(16);
  const unused = 'ab'.repeat(16);
  const prefixed = 'c'.repeat(32);
  const archived = 'd'.repeat(32);
  const xml = configurations([unknownMotor, { ...unknownMotor, digest: upper },
    { ...unknownMotor, digest: prefixed }, { ...unknownMotor, digest: archived, exMotorId: 'ex:missing', exMotorMissing: true }]);
  const parsed = await parse(archive(xml, { [member()]: fixtureBytes, [member(upper)]: fixtureBytes,
    [member(unused)]: fixtureBytes, [`nested/${member(prefixed)}`]: fixtureBytes, [member(archived)]: fixtureBytes }));
  expect([...parsed.fileCurves!.keys()]).toEqual([digest]);
});

it('3 uses the file curve when the catalogue knows the name in a different case size', async () => {
  const l540 = MOTOR_DB.find(row => row.designation.endsWith('-L540') && row.manufacturerAbbrev === 'Hypertek')!;
  const ref = { ...unknownMotor, designation: l540.designation, manufacturer: l540.manufacturerAbbrev,
    diameter: (l540.diameter + 36) / 1000, length: (l540.length - 511) / 1000 };
  const xml = design(ref);
  const plain = await planHeadlessImport(await parse(archive(xml)));
  expect(onlyMotor(plain.snapshot.mountMotors)).toBeUndefined();
  const embedded = strToU8(curve({ diameter: ref.diameter * 1000, length: ref.length * 1000 }));
  const plan = await planHeadlessImport(await parse(archive(xml, { [member()]: embedded })));
  expect(onlyMotor(plan.snapshot.mountMotors)?.spec.designation).toBe(l540.designation);
  expect(plan.note.text).toContain('Thrust curve taken from the design file');
  expect(plan.note.text).not.toContain('matched no motor');
  expect(plan.note.text).not.toContain('no thrust curve');
});

it.each([0, 10])('4 preserves the withheld result with a case widened by %s mm', async extra => {
  const row = MOTOR_DB.find(m => curveQuarantineVersion(m.motorId))!;
  const ref = { ...unknownMotor, designation: row.designation, manufacturer: row.manufacturerAbbrev,
    diameter: (row.diameter + extra) / 1000, length: row.length / 1000 };
  const plain = await planHeadlessImport(await parse(archive(design(ref))));
  const attached = strToU8(curve({ diameter: row.diameter + extra, length: row.length }));
  const plan = await planHeadlessImport(await parse(archive(design(ref), { [member()]: attached })));
  expect(onlyMotor(plan.snapshot.mountMotors)).toBeUndefined();
  expect(plan.note.text).toBe(plain.note.text);
  expect(plan.note.text).toContain(extra ? 'matched no motor' : 'withheld the published thrust curve');
});

it('5 uses a file curve for a known unpublished curve but preserves a temporary load failure', async () => {
  const row = MOTOR_DB.find(m => m.designation === 'N1100W-PS' && m.manufacturerAbbrev === 'AeroTech')!;
  const motor = { ...unknownMotor, designation: row.designation, manufacturer: row.manufacturerAbbrev,
    diameter: row.diameter / 1000, length: row.length / 1000 };
  const parsed = await parse(archive(design(motor), { [member()]: strToU8(curve({ diameter: row.diameter, length: row.length })) }));
  const loaded = await planHeadlessImport(parsed);
  expect(onlyMotor(loaded.snapshot.mountMotors)?.meta.exMotorId).toMatch(/^ex:file-/);
  const failed = { note: 'Temporary load failure.' };
  const result = await resolveImportMotors(parsed, async () => failed);
  expect(Object.values(result.working)).toEqual([failed]);
});

it('6 uses a usable file curve before another maker and preserves the old question on refusal', async () => {
  const row = MOTOR_DB.find(m => m.designation === '2245K1075-P' && m.manufacturerAbbrev === 'AMW')!;
  const ref = { ...unknownMotor, designation: 'K1075-SK', manufacturer: 'Cesaroni Technology Inc.',
    diameter: row.diameter / 1000, length: row.length / 1000 };
  const xml = design(ref);
  const base = await parse(archive(xml));
  const original = Object.values((await resolveImportMotors(base, offline)).working)[0]!;
  expect(original.otherMaker).toBeDefined();
  for (const attached of [strToU8('bad curve'), strToU8(curve({ diameter: row.diameter, length: row.length }))]) {
    const parsed = await parse(archive(xml, { [member()]: attached }));
    const resolved = await resolveImportMotors(parsed, offline);
    const result = Object.values(resolved.working)[0]!;
    const plan = planImport(parsed, resolved, ctx);
    const questions = collectOpenMotorIdentities(parsed, resolved, plan.snapshot);
    if (attached.length < 20) {
      expect(result.motor).toEqual(original.motor);
      expect(result.openNote).toBe(original.openNote);
      expect(result.otherMakerNote).toBe(original.otherMakerNote);
      expect(questions).toHaveLength(1);
    } else {
      expect(result.otherMaker).toBeUndefined();
      expect(questions).toHaveLength(0);
      expect(result.motor?.spec.designation).toBe(ref.designation);
    }
  }
});

it('7 compares the flown figures of the one library match and uses the file when two match', async () => {
  const eng = (thrust: number) => parseEng(`ZQ333N 18 70 3-5 0.010 0.025 Fixture maker\n0.1 ${thrust}\n1 ${thrust}\n1.1 0`)[0]!;
  const own = eng(30);
  const weaker = { ...eng(27), motorId: 'ex:weaker' };
  const parsed = await parse(archive(configurations([knownMotor, unknownMotor]), { [member()]: fixtureBytes }));
  for (const library of [[own], [weaker], [own, weaker]]) {
    const resolved = await resolveImportMotors(parsed, (ref, resolveRow) => matchImportedMotor(ref,
      { resolveRow, exMotors: library, fetchSpec: bundledOnlyFetchSpec }));
    const plan = planImport(parsed, resolved, ctx);
    const applied = planConfigSwitch({ ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs }, plan.snapshot.savedConfigs[1]!, ctx.text);
    const motor = onlyMotor(applied.mountMotors);
    if (library.length === 2) {
      expect(motor?.meta.exMotorId).toMatch(/^ex:file-/);
      expect(applied.note.text).not.toContain('different curve');
    } else {
      expect(motor?.meta.exMotorId).toBe(library[0]!.motorId);
      if (library[0] === weaker) {
        expect(motor?.openNote).toContain('27 N·s, 1.1 s, 25 g [0.882 oz] loaded');
        expect(applied.note.text).toContain('30 N·s, 1.1 s, 25 g [0.882 oz] loaded');
        expect(applied.note.group.lines.some(line => line.tier === 'caution' && line.kind === 'I12.motor-unconfirmed')).toBe(true);
      } else expect(applied.note.text).not.toContain('different curve');
    }
  }
});

it('8 reports one information line for motors only in other configurations and flies those curves on apply', async () => {
  const alternatives = Array.from({ length: 7 }, (_, i) => ({ ...unknownMotor, designation: `ZQ33${i}N` }));
  const parsed = await parse(archive(configurations([knownMotor, ...alternatives, alternatives[0]!]), { [member()]: fixtureBytes }));
  const plan = await planHeadlessImport(parsed);
  expect(onlyMotor(plan.snapshot.mountMotors)?.meta.motorId).toBe(known.motorId);
  const notes = plan.note.group.lines.filter(line => line.kind === 'I12.file-curve');
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({ tier: 'information' });
  expect(notes[0]?.text).toContain('Fixture maker ZQ330N (30 N·s, 1.1 s, 25 g [0.882 oz] loaded)');
  expect(notes[0]?.text).toContain('and 2 others. The app has not checked these curves.');
  const applied = planConfigSwitch({ ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs }, plan.snapshot.savedConfigs[1]!, ctx.text);
  expect(onlyMotor(applied.mountMotors)?.meta.exMotorId).toMatch(/^ex:file-/);
});

const secondDigest = '2'.repeat(32);
const secondMotor = { ...unknownMotor, designation: 'ZQ334N', digest: secondDigest };
const mib = 1024 * 1024;

function storedArchive(entries: [string, Uint8Array][]): ArrayBuffer {
  const parts: Uint8Array[] = [];
  const zip = new Zip((error, data) => { if (error) throw error; parts.push(data); });
  for (const [name, bytes] of entries) {
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    entry.push(bytes, true);
  }
  zip.end();
  const all = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.length;
  }
  return all.buffer;
}

it.each([
  ['non-XML', () => strToU8('invalid xml'), 'Not valid XML (.rse)'],
  ['no engine', () => strToU8('<engine-database/>'), 'No <engine> entries in .rse file'],
  ['two engines', () => strToU8(`<engine-database>${curve()}${curve()}</engine-database>`), 'exactly one motor'],
  ['wrong size', () => strToU8(curve({ length: 76 })), 'case size differs'],
  ['too large', () => new Uint8Array(mib + 1), 'size limit is 1 MiB'],
  ['DOCTYPE', () => strToU8(`<!DOCTYPE engine>${curve()}`), 'DOCTYPE'],
  ['bad CRC', () => fixtureBytes, 'does not match its own checksum'],
  ['duplicate', () => fixtureBytes, 'occurs twice'],
] as const)('9 isolates a %s member and keeps the other configuration’s curve', async (kind, contents, reason) => {
  const xml = configurations([unknownMotor, secondMotor]);
  const base = await planHeadlessImport(await parse(archive(xml)));
  const entries: [string, Uint8Array][] = [['rocket.ork', strToU8(xml)], [member(), contents()], [member(secondDigest), fixtureBytes]];
  if (kind === 'duplicate') entries.push([member(), fixtureBytes]);
  const data = storedArchive(entries);
  if (kind === 'bad CRC') {
    const bytes = new Uint8Array(data);
    const marker = strToU8('Private fixture comment');
    const at = bytes.findIndex((value, i) => value === marker[0] && marker.every((byte, j) => bytes[i + j] === byte));
    expect(at).toBeGreaterThan(0);
    bytes[at] = 0x58;
  }
  const plan = await planHeadlessImport(await parse(data));
  expect(onlyMotor(plan.snapshot.mountMotors)).toBeUndefined();
  expect(onlyMotor(plan.snapshot.savedConfigs[1]!.motors)?.meta.exMotorId).toMatch(/^ex:file-/);
  const failure = plan.note.group.lines.filter(line => line.kind === 'I12.motor-not-loaded');
  expect(failure).toHaveLength(1);
  expect(failure[0]?.text).toContain(base.note.group.lines.find(line => line.kind === 'I12.motor-not-loaded')?.text);
  expect(failure[0]?.text).toContain('The thrust curve stored in this file could not be used:');
  expect(failure[0]?.text).toContain(reason);
  expect(failure[0]?.text).toMatch(/[^.]\.$/);
});

it('9 leaves an absent exact member on the original missing-motor note', async () => {
  const xml = design(unknownMotor);
  const plain = await planHeadlessImport(await parse(archive(xml)));
  const prefixed = await planHeadlessImport(await parse(archive(xml, { [`nested/${member()}`]: fixtureBytes })));
  expect(prefixed.note).toEqual(plain.note);
  expect(plain.note.text).not.toContain('could not be used');
});

it('9 uses the combined ZIP budget before inflating members', async () => {
  const refs = Array.from({ length: 5 }, (_, i) => ({ ...unknownMotor, digest: (i + 1).toString().repeat(32) }));
  const xml = configurations(refs);
  const padded = strToU8(curve().padEnd(mib));
  const entries = Object.fromEntries(refs.map(ref => [member(ref.digest), padded]));
  const parsed = await parse(archive(xml, entries));
  const plan = await planHeadlessImport(parsed);
  expect(plan.snapshot.savedConfigs.slice(0, 4).every(c => onlyMotor(c.motors)?.meta.exMotorId?.startsWith('ex:file-'))).toBe(true);
  expect(Object.values(plan.snapshot.savedConfigs[4]!.motorLoadNotes ?? {})[0]).toMatch(/combined 4 MiB.*[^.]\.$/);
});

it('12 does not put design-file motors in the library at open or after save and reopen', async () => {
  const noop = vi.fn();
  const sinks: ImportSinks = { history: { reset: noop }, setMountMotors: noop, setUnmatchedRefs: noop,
    setSavedConfigs: noop, setActiveConfigId: noop, setLaunch: noop, setMeasured: noop, setMachAlt: noop,
    setNote: noop, setShroudPrompt: noop, markSaved: noop };
  const opened = await planHeadlessImport(await parse(archive(design(unknownMotor), { [member()]: fixtureBytes })));
  applyImportPlan(opened, sinks);
  expect(loadExMotors()).toEqual([]);
  const ex = opened.embeddedExMotors![0]!;
  const ordinary = { ...ex, motorId: 'ex:ordinary', designation: 'ZQ991', origin: undefined };
  const xml = configurations([{ ...unknownMotor, exMotorId: ex.motorId, exDefinition: ex },
    { ...unknownMotor, designation: ordinary.designation, exMotorId: ordinary.motorId, exDefinition: ordinary }]).replace('version="1.11"', 'version="1.10"');
  const saved = await planHeadlessImport(await parse(strToU8(xml).buffer as ArrayBuffer));
  expect(saved.note.group.lines.some(line => line.kind === 'I12.file-curve')).toBe(true);
  applyImportPlan(saved, sinks);
  expect(loadExMotors().map(m => m.motorId)).toEqual([ordinary.motorId]);
});

it('17 keeps the mount exit and gives stage overrides priority while discarding the RSE exit', async () => {
  const data = archive(design(unknownMotor), { [member()]: fixtureBytes });
  const parsed = await parse(data);
  const headless = await planHeadlessImport(parsed);
  const browser = planImport(parsed, await resolveImportMotors(parsed, offline), ctx);
  for (const plan of [headless, browser]) {
    const { tree, mountMotors } = plan.snapshot;
    const mount = onlyMotor(mountMotors)!;
    expect(mount.meta.statedNozzleExitM).toBe(unknownMotor.statedNozzleExitM);
    expect((mount.spec as RepairedMotorSpec).exDefinition?.exitDiameterM).toBeUndefined();
    const stage = tree.components[0]!;
    const mounts = stageMotors(tree, Object.entries(mountMotors));
    for (const [input, expected] of [[undefined, unknownMotor.statedNozzleExitM], [0.012, 0.012], [0, 0]] as const) {
      const design = updateNode(tree, stage.id!, { nozzleExitDiameter: input });
      const flown = withFlownNozzles(design, mounts, () => 0.005);
      expect(flown.tree.components[0]?.['nozzleExitDiameter']).toBeCloseTo(expected!, 10);
    }
  }
});

it.each([true, false])('18 rechecks file-curve precedence when catalogue availability changes to %s', async arrives => {
  const parsed = await parse(archive(configurations([unknownMotor, knownMotor]), { [member()]: fixtureBytes }));
  const available = { ...known, motorId: 'catalogue-retry-fixture', manufacturerAbbrev: unknownMotor.manufacturer!,
    designation: unknownMotor.designation, commonName: unknownMotor.designation };
  const overlay = { baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length + 1,
    added: [available], changed: [], removed: [], rejected: [] };
  if (!arrives) setCatalogueOverlay(overlay);
  const match = vi.fn(async (ref: OrkMotorRef, resolveRow: typeof resolveDbRow) => {
    const result = await matchImportedMotor(ref, { resolveRow, exMotors: [],
      fetchSpec: (row, delay, savedDigest) => bundledOnlyFetchSpec(row === available ? known : row, delay, savedDigest) });
    if (ref.designation === known.designation) setCatalogueOverlay(arrives ? overlay : null);
    return result;
  });
  const resolved = await resolveImportMotors(parsed, match);
  expect(match.mock.calls.map(([ref]) => ref.designation)).toEqual([unknownMotor.designation, known.designation, unknownMotor.designation]);
  const motor = Object.values(resolved.working)[0]?.motor;
  const note = planImport(parsed, resolved, ctx).note.text;
  if (arrives) {
    expect(motor?.meta.motorId).toBe(available.motorId);
    expect(note).not.toContain('Thrust curve taken from the design file');
  } else {
    expect(motor?.meta.exMotorId).toMatch(/^ex:file-/);
    expect(note).toContain('Thrust curve taken from the design file');
  }
});

it('18 gives fly and describe the same fingerprint when the motor comes from the design', async () => {
  const data = archive(design(unknownMotor), { [member()]: fixtureBytes });
  const flown = await simulateFile(data, 'fixture.ork', { presets: [] });
  const described = await describeFile(data, 'fixture.ork');
  expect(flown.run.designFingerprint).toMatch(/^fp/);
  expect(described.designFingerprint).toBe(flown.run.designFingerprint);
});

it('18 isolates the Worker parser budget error to the affected member', async () => {
  const prior = currentXmlParser();
  setXmlParser(createJsXmlParser(API_XML_LIMITS));
  try {
    const oversized = strToU8(curve().replace('</data>', '<eng-data/>'.repeat(API_XML_LIMITS.maxElements) + '</data>'));
    const data = archive(configurations([knownMotor, secondMotor]), { [member(secondDigest)]: oversized });
    const flown = await simulateFile(data, 'fixture.ork', { presets: [] });
    expect(onlyMotor(flown.plan.snapshot.mountMotors)?.meta.motorId).toBe(known.motorId);
    expect(onlyMotor(flown.plan.snapshot.savedConfigs[1]!.motors)).toBeUndefined();
    expect(Object.values(flown.plan.snapshot.savedConfigs[1]!.motorLoadNotes ?? {})[0]).toMatch(/could not be used: .*limit/i);
  } finally {
    setXmlParser(prior);
  }
});

it('20 reads a curve after streaming over 64 MiB of stored flight XML', async () => {
  const flightData = '<flightdata><databranch name="Stage" types="Time"><datapoint>'
    + '1'.repeat(MAX_ZIP_MEMBER_BYTES) + '</datapoint></databranch></flightdata>';
  const xml = design(unknownMotor).replace('</openrocket>', `<simulations><simulation status="notsimulated">${flightData}</simulation></simulations></openrocket>`);
  expect(xml.length).toBeGreaterThan(MAX_ZIP_MEMBER_BYTES);
  const parsed = await parse(archive(xml, { [member()]: fixtureBytes }));
  expect(parsed.noteTiers?.some(line => line.kind === 'I03.stored-flight-size')).toBe(true);
  const plan = await planHeadlessImport(parsed);
  expect(onlyMotor(plan.snapshot.mountMotors)?.meta.exMotorId).toMatch(/^ex:file-/);
}, 30_000);
