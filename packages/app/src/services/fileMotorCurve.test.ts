// @vitest-environment happy-dom
import { strToU8, Zip, ZipPassThrough, zipSync } from 'fflate';
import { afterEach, expect, it, vi } from 'vitest';
import type { MotorSpec } from '@online-openrocket/engine';
import { motorMounts, defaultTree, updateNode } from '../tree/treeModel.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { API_XML_LIMITS } from '../../../api/src/xmlLimits.js';
import { curveQuarantineVersion } from './curveCuration.mjs';
import { stripDelay } from './designationText.js';
import * as digestCurveNotes from './digestCurveNote.js';
import { parseDesignFile } from './designFile.js';
import { describeFile } from './describeFile.js';
import * as exMotorService from './exMotors.js';
import { loadExMotors, parseEng, parseRse } from './exMotors.js';
import { fileCurveResolver } from './fileMotorCurve.js';
import { withFlownNozzles } from './flownNozzles.js';
import { applyImportPlan, planConfigSwitch, planImport, resolveImportMotors, type ImportSinks } from './importApply.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay } from './motorDb.js';
import { matchImportedMotor, type resolveDbRow } from './motorMatch.js';
import { stageMotors } from './nozzleFollow.js';
import { collectOpenMotorIdentities } from './openMotorChoices.js';
import { exportOrk, type OrkExportMotor, type OrkMotorRef } from './orkFile.js';
import { planHeadlessImport, simulateFile, simulateImported } from './simulateFile.js';
import { applyCatalogueCurveChoice, bundledOnlyFetchSpec, NoPublishedCurveError, type RepairedMotorSpec } from './thrustcurve.js';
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

it.each([[30.15, 1.105, undefined], [33, 1.1, 'total impulse'], [30, 1.2, 'burn time']] as const)(
  'compares a stored curve to the catalogue source file even when it is flown scaled (%s N, %s s)', async (thrust, end, difference) => {
    const embedded = curve({ diameter: known.diameter, length: known.length, thrust }).replace('t="1.1"', `t="${end}"`);
    const imported = await parse(archive(design(knownMotor), { [member()]: strToU8(embedded) }));
    const match = (ref: OrkMotorRef, resolveRow: typeof resolveDbRow) => matchImportedMotor(ref, {
      resolveRow, exMotors: [], fetchSpec: async (row, delay) => applyCatalogueCurveChoice({
        designation: row.designation, diameter: row.diameter / 1000, length: row.length / 1000, ejectionDelay: delay,
        times: [0, 0.1, 1, 1.1], thrusts: [0, 30, 30, 0], masses: [0.025, 0.02, 0.017, 0.015], cgX: 0.035,
      }, row.motorId, 32.4),
    });
    const result = Object.values((await resolveImportMotors(imported, match)).working)[0]!;
    expect(result.motor?.meta.motorId).toBe(known.motorId);
    expect((result.motor?.spec as RepairedMotorSpec).curveScale).toBeDefined();
    expect(result.openNote ?? '').not.toContain('bundled curves');
    if (difference) {
      expect(result.openNote).toContain(difference);
      expect(result.openNote).toContain('The app scales the selected file and flies 32.4 N·s.');
    } else expect(result.openNote).toBeUndefined();
  },
);

it.each([33, 33.33, 40])('compares a %s N stored peak at equal impulse and burn time', async peak => {
  const embedded = curve({ diameter: known.diameter, length: known.length, thrust: 60 - peak })
    .replace(`<eng-data t="0.1" f="${60 - peak}"`, `<eng-data t="0.1" f="${peak}"`);
  const imported = await parse(archive(design(knownMotor), { [member()]: strToU8(embedded) }));
  const result = Object.values((await resolveImportMotors(imported, (ref, resolveRow) => matchImportedMotor(ref, {
    resolveRow, exMotors: [], fetchSpec: async (row, delay) => ({
      designation: row.designation, diameter: row.diameter / 1000, length: row.length / 1000, ejectionDelay: delay,
      times: [0, 0.1, 1, 1.1], thrusts: [0, 30, 30, 0], masses: [0.025, 0.02, 0.017, 0.015], cgX: 0.035,
    }),
  }))).working)[0]!;
  expect(result.motor?.meta.motorId).toBe(known.motorId);
  expect(result.openNote).toBe(peak === 40
    ? 'Motor “C6”: the catalogue file differs from the design file in peak thrust (30 N in the catalogue file, 40 N in the design file).'
    : undefined);
});

it('codes a nozzle exit rejected by the loaded case at open and on switch', async () => {
  const tooWide = { ...knownMotor, diameter: 0.032, statedNozzleExitM: 0.025 };
  const parsed = await parse(archive(configurations([tooWide, tooWide, { ...knownMotor, statedNozzleExitM: 0.05 }])));
  const resolved = await resolveImportMotors(parsed, (ref, resolveRow) => matchImportedMotor(ref, {
    resolveRow, exMotors: [], fetchSpec: bundledOnlyFetchSpec, findDb: () => known,
  }));
  const plan = planImport(parsed, resolved, ctx);
  expect(plan.note.group.lines.filter(line => line.kind === 'I11.motor-nozzle-exits').map(line => line.text))
    .toEqual(['The design file states a nozzle exit for 3 of 3 motor entries across flight configurations.']);
  expect(onlyMotor(plan.snapshot.mountMotors)?.meta.statedNozzleExitM).toBeUndefined();
  const switched = planConfigSwitch({ ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs }, plan.snapshot.savedConfigs[1]!, ctx.text);
  const wideLines = [plan.note, switched.note].map(note => note.group.lines.filter(line => line.text.includes('states a 25 mm nozzle exit')));
  expect(wideLines.map(lines => lines.map(line => [line.kind, line.tier]))).toEqual([
    [['I11.motor-nozzle-exit-too-wide', 'caution']], [['I11.motor-nozzle-exit-too-wide', 'caution']],
  ]);
  expect(wideLines[0]![0]?.text).toBe(wideLines[1]![0]?.text);
});

it('keeps the note that the design flies its own desktop curve, and checks a stated exit against the loaded case', async () => {
  const imported = await parse(archive(design(knownMotor), { [member()]: strToU8(curve({ diameter: known.diameter, length: known.length })) }));
  for (const ref of Object.values(imported.motors)) ref.statedNozzleExitM = 0.5;
  const spec: MotorSpec = { designation: known.designation, diameter: known.diameter / 1000, length: known.length / 1000, ejectionDelay: 0,
    times: [0, 0.1, 1, 1.1], thrusts: [0, 30, 30, 0], masses: [0.025, 0.02, 0.017, 0.015], cgX: 0.035 };
  const own = 'Motor “X”: uses the thrust-curve file this design was saved with in desktop OR (a), not the curve the app picks (b).';
  const note = vi.spyOn(digestCurveNotes, 'digestCurveNote').mockResolvedValue(own);
  try {
    const result = Object.values((await resolveImportMotors(imported, (ref, resolveRow) => matchImportedMotor(ref, {
      resolveRow, exMotors: [], fetchSpec: async () => spec }))).working)[0]!;
    expect(result.openNote).toContain(own);
    expect(result.openNote).toContain('states a 500 mm nozzle exit');
    expect(result.motor?.meta.statedNozzleExitM).toBeUndefined();
  } finally { note.mockRestore(); }
});

it('keeps the note on a too wide exit beside the note on the reader’s own motor', async () => {
  const imported = await parse(archive(design(unknownMotor), { [member()]: strToU8(curve({ thrust: 40 })) }));
  for (const ref of Object.values(imported.motors)) { ref.diameter = 0; ref.statedNozzleExitM = 0.05; }
  const own = parseRse(`<engine-database><engine-list>${curve()}</engine-list></engine-database>`)[0]!;
  const result = Object.values((await resolveImportMotors(imported, (ref, resolveRow) => matchImportedMotor(ref, { resolveRow, exMotors: [{ ...own, designation: 'ZQ333N' }] }))).working)[0]!;
  expect(result.openNote).toContain('your imported motor flies');
  expect(result.openNote).toContain('states a 50 mm nozzle exit');
});

it('checks a stated exit against the case of a motor that flies the curve from the file', async () => {
  const imported = await parse(archive(design(unknownMotor), { [member()]: strToU8(curve()) }));
  for (const ref of Object.values(imported.motors)) { ref.diameter = 0; ref.statedNozzleExitM = 0.05; }
  const result = Object.values((await resolveImportMotors(imported, offline)).working)[0]!;
  expect(result.motor?.spec.diameter).toBeCloseTo(0.018, 9);
  expect(result.motor?.meta.statedNozzleExitM).toBeUndefined();
  expect(result.openNote).toContain('states a 50 mm nozzle exit, but the case is 18 mm wide');
});

it('Dec26:S1c-g1 refuses a file curve when the design motor reference has oversized text', async () => {
  const resolve = fileCurveResolver(new Map([[digest, fixtureBytes]]));
  const ref: OrkMotorRef = { ...unknownMotor, manufacturer: 'x'.repeat(1025), digest };
  const result = await resolve(ref, async () => ({ missing: 'database', note: 'Motor unavailable.' }));
  expect(result.motor).toBeUndefined();
  expect(result.note).toContain('The thrust curve stored in this file could not be used: its name, maker or delay list is longer than 1,024 characters.');
});

it.each([true, false])('round 2 #1, #2, #5 parses a shared member once (valid: %s) and releases the archive members', async valid => {
  const xml = configurations([unknownMotor, { ...unknownMotor, designation: 'ZQ334N' }]);
  const contents = valid ? curve() : curve().replace('initWt="25"', '').replace('code="I32N"', `code="${'z'.repeat(500)}"`);
  const imported = await parse(archive(xml, { [member()]: strToU8(contents) }));
  const parser = vi.fn(createJsXmlParser());
  const prior = currentXmlParser();
  setXmlParser(parser);
  try {
    const plan = planImport(imported, await resolveImportMotors(imported, offline), ctx);
    expect(parser).toHaveBeenCalledTimes(1);
    expect(imported.fileCurves).toBeUndefined();
    if (!valid) {
      expect(plan.note.text).toContain('could not be used: initial mass');
      expect(plan.note.text).not.toContain('zzzz');
    }
  } finally {
    setXmlParser(prior);
  }
});

it('round 2 #2 bounds a long shared parser refusal before display', async () => {
  const contents = curve().replace('propWt="10"', `propWt="${'🚀'.repeat(700)}"`);
  const xml = configurations([unknownMotor, { ...unknownMotor, designation: 'ZQ334N' }]);
  const plan = await planHeadlessImport(await parse(archive(xml, { [member()]: strToU8(contents) })));
  for (const cfg of plan.snapshot.savedConfigs) {
    const note = Object.values(cfg.motorLoadNotes ?? {})[0]!;
    const reason = note.split('could not be used: ')[1]!;
    expect(reason).toMatch(/^propellant mass/);
    expect(note).not.toContain('[U+201');
    expect(reason).toContain('“🚀');
    expect(reason).toMatch(/” is not a finite number\.$/);
  }
});

it.each([false, true])('round 3 #6 charges only attached curves against the 100,000 point limit (app archive: %s)', async saved => {
  const samples = Array.from({ length: 1000 }, (_, i) => `<eng-data t="${i / 1000}" f="${i > 0 && i < 999 ? 30 : 0}"/>`).join('');
  const contents = curve().replace(/<data>[\s\S]*<\/data>/, `<data>${samples}</data>`);
  const exDefinition = saved ? { ...parseRse(contents)[0]!, designation: unknownMotor.designation,
    motorId: `ex:file-${digest}-fixture`, origin: 'design-file' as const } : undefined;
  const ref = exDefinition ? { ...unknownMotor, exMotorId: exDefinition.motorId, exDefinition } : unknownMotor;
  const xml = configurations(Array.from({ length: 101 }, () => ref));
  const plan = await planHeadlessImport(await parse(archive(xml, saved ? {} : { [member()]: strToU8(contents) })));
  expect(plan.snapshot.savedConfigs.filter(cfg => onlyMotor(cfg.motors))).toHaveLength(saved ? 101 : 100);
  const notes = Object.values(plan.snapshot.savedConfigs[100]!.motorLoadNotes ?? {});
  if (saved) expect(notes.join(' ')).not.toContain('could not be used:');
  else expect(notes[0]).toContain('could not be used:');
});

it.each(['K600', 'K600 TR'])('round 2 #9 blocks a makerless reference to the withheld %s curve', async designation => {
  const row = MOTOR_DB.find(m => curveQuarantineVersion(m.motorId))!;
  const motor = { ...unknownMotor, designation, manufacturer: undefined,
    diameter: (row.diameter + 10) / 1000, length: row.length / 1000 };
  const attached = strToU8(curve({ maker: row.manufacturerAbbrev, diameter: row.diameter + 10, length: row.length }));
  const plan = await planHeadlessImport(await parse(archive(design(motor), { [member()]: attached })),
    { match: async () => ({ missing: 'database', note: 'No match' }) });
  expect(onlyMotor(plan.snapshot.mountMotors)).toBeUndefined();
  expect(plan.note.text).not.toContain('could not be used');
});

it.each([
  ['full designation', undefined, '', true],
  ['full designation without its delay', undefined, 'Unknown', true],
  ['common name', undefined, 'Custom', false],
  ['common name', 'EX', 'RATT Works', true],
  ['full designation', 'N/A', '', true],
  ['common name', 'N/A', 'RATT Works', true],
  ['common name', 'N/A', 'None', false],
] as const)('round 3 #3 checks the withheld %s (design maker: %s, curve maker: %s)', async (name, maker, curveMaker, blocked) => {
  const row = MOTOR_DB.find(m => curveQuarantineVersion(m.motorId))!;
  const designation = name === 'common name' ? row.commonName
    : name === 'full designation' ? row.designation : stripDelay(row.designation);
  const ref = { ...unknownMotor, designation, manufacturer: maker,
    diameter: (row.diameter + 10) / 1000, length: row.length / 1000 };
  const attached = strToU8(curve({ maker: curveMaker, diameter: row.diameter + 10, length: row.length }));
  const plan = await planHeadlessImport(await parse(archive(design(ref), { [member()]: attached })),
    { match: async () => ({ missing: 'database', note: 'No match' }) });
  if (blocked) {
    expect(onlyMotor(plan.snapshot.mountMotors)).toBeUndefined();
    expect(plan.note.group.lines.find(line => line.kind === 'I12.motor-not-loaded')?.text).toBe('No match');
  } else expect(onlyMotor(plan.snapshot.mountMotors)?.spec.designation).toBe(designation);
});

it.each(['Unknown', 'Custom', '   ', ''])('round 2 #20, #22 preserves file identity with placeholder maker %j', async maker => {
  const plan = await planHeadlessImport(await parse(archive(design({ ...unknownMotor, manufacturer: undefined, type: 'single' }),
    { [member()]: strToU8(curve({ maker })) })));
  expect(onlyMotor(plan.snapshot.mountMotors)?.meta).toMatchObject({ statedNozzleExitM: unknownMotor.statedNozzleExitM, orkDigest: digest, orkType: 'single' });
  expect(plan.note.text).toContain('Thrust curve taken from the design file: ZQ333N (');
});

it('round 2 #14 shows parser cautions once under the reference name and omits RSE exit advice', async () => {
  const contents = curve().replace('exitDia="5"', 'exitDia="99" auto-calc-cg="0"')
    .replace(/<eng-data t="([^"]+)"/g, '<eng-data cg="$1" t="$1"');
  const xml = configurations([unknownMotor, unknownMotor]);
  const plan = await planHeadlessImport(await parse(archive(xml, { [member()]: strToU8(contents) })));
  const caution = onlyMotor(plan.snapshot.mountMotors)?.openNote ?? '';
  expect(caution).toMatch(/ZQ333N.*manual CG varies/);
  expect(caution).not.toMatch(/I32N|nozzle exit/);
  expect(plan.note.text.split('manual CG varies')).toHaveLength(2);
});

it('round 2 #15 reports differing curves of the same designation', async () => {
  const alt = '2'.repeat(32);
  const plan = await planHeadlessImport(await parse(archive(configurations([unknownMotor, { ...unknownMotor, digest: alt }]),
    { [member()]: fixtureBytes, [member(alt)]: strToU8(curve({ thrust: 27 })) })));
  expect(plan.note.text).toMatch(/ZQ333N \(30 N·s.*ZQ333N \(27 N·s/);
});

it.each([
  [curve({ thrust: 0.6 }), curve({ thrust: 0.64 }), /0\.6 N·s/, /0\.64 N·s/],
  [curve({ thrust: 30.001 }), curve({ thrust: 30.002 }), /^30\.001 N·s.* g \[/, /^30\.002 N·s.* g \[/],
  [curve(), curve().replace('propWt="10"', 'propWt="10.0001"'), /, 10 g propellant$/, /, 10\.0001 g propellant$/],
  [curve(), curve().replace('propWt="10"', 'propWt="11"'), /propellant/, /propellant/],
] as const)('round 3 #2 prints distinguishable figures for two file curves of one name (%#)', async (first, second, firstShown, secondShown) => {
  const alt = '2'.repeat(32);
  const plan = await planHeadlessImport(await parse(archive(configurations([unknownMotor, { ...unknownMotor, digest: alt }]),
    { [member()]: strToU8(first), [member(alt)]: strToU8(second) })));
  const figures = [...plan.note.text.matchAll(/ZQ333N \(([^)]+)\)/g)].map(match => match[1]);
  expect(figures).toHaveLength(2);
  expect(figures[0]).toMatch(firstShown);
  expect(figures[1]).toMatch(secondShown);
  expect(figures[0]).not.toBe(figures[1]);
});

it('2 preserves the catalogue flight and replaces the digest caution with the measured curve difference', async () => {
  const xml = design(knownMotor);
  const plain = await parse(archive(xml));
  const zipped = await parse(archive(xml, { [member()]: strToU8(curve({ diameter: known.diameter, length: known.length })) }));
  const before = await planHeadlessImport({ ...zipped, fileCurves: undefined });
  const after = await planHeadlessImport(zipped);
  expect(onlyMotor(before.snapshot.mountMotors)?.meta.motorId).toBe(known.motorId);
  const { openNote: beforeNote, ...beforeMotor } = onlyMotor(before.snapshot.mountMotors)!;
  const { openNote: afterNote, ...afterMotor } = onlyMotor(after.snapshot.mountMotors)!;
  expect(afterMotor).toEqual(beforeMotor);
  expect(beforeNote).toContain('bundled curves');
  expect(afterNote).toContain('total impulse');
  expect(Object.values(zipped.motors).map(({ mountId: _id, ...ref }) => ref))
    .toEqual(Object.values(plain.motors).map(({ mountId: _id, ...ref }) => ref));
  expect(after.note.text).toContain(afterNote);
  expect(after.note.text).not.toContain('bundled curves');
  const flown = await simulateFile(archive(xml, { [member()]: fixtureBytes }), 'fixture.ork', { presets: [] });
  const baseline = await simulateFile(archive(xml), 'fixture.ork', { presets: [] });
  expect(flown.run.designFingerprint).toMatch(/^fp/);
  expect(flown.run.designFingerprint).toBe(baseline.run.designFingerprint);
}, 30_000);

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
  if (extra) expect(plan.note.text).toBe(plain.note.text);
  else expect(plan.note.text).toContain("could not be used: a file once published for this motor held another motor's data");
  expect(plain.note.text).toContain(extra ? 'matched no motor' : 'thrustcurve.org publishes none for it');
  expect(plan.note.text).not.toContain('withheld');
});

it('5 uses a file curve for a known unpublished curve but preserves a temporary load failure', async () => {
  const parsed = await parse(archive(design(knownMotor), {
    [member()]: strToU8(curve({ diameter: known.diameter, length: known.length })),
  }));
  const resolved = await resolveImportMotors(parsed, (ref, resolveRow) => matchImportedMotor(ref, {
    resolveRow, exMotors: [], findDb: () => known,
    fetchSpec: async () => { throw new NoPublishedCurveError(known.designation); },
  }));
  const loaded = planImport(parsed, resolved, ctx);
  expect(onlyMotor(loaded.snapshot.mountMotors)?.meta.exMotorId).toMatch(/^ex:file-/);
  expect(onlyMotor(loaded.snapshot.mountMotors)?.spec.thrusts).toEqual([0, 30, 30, 0]);
  expect((onlyMotor(loaded.snapshot.mountMotors)?.spec as RepairedMotorSpec).curveScale).toBeUndefined();
  const failed = { note: 'Temporary load failure.' };
  const result = await resolveImportMotors(parsed, async () => failed);
  expect(Object.values(result.working)).toEqual([failed]);
});

it('6 uses a usable file curve before another maker and preserves the old question on refusal', async () => {
  const row = { ...known, designation: 'ZQ333X' };
  const ref = { ...unknownMotor, designation: 'ZQ333N', manufacturer: 'Fixture maker',
    diameter: row.diameter / 1000, length: row.length / 1000 };
  const match = (ref: OrkMotorRef, resolveRow: typeof resolveDbRow) => matchImportedMotor(ref, {
    resolveRow, exMotors: [], findDb: () => row,
    fetchSpec: async (_row, delay) => ({
      designation: row.designation, diameter: row.diameter / 1000, length: row.length / 1000,
      times: [0, 0.1, 1], thrusts: [0, 30, 0], masses: [0.025, 0.02, 0.015], cgX: row.length / 2000,
      ejectionDelay: delay,
    }),
  });
  const xml = design(ref);
  const base = await parse(archive(xml));
  const original = Object.values((await resolveImportMotors(base, match)).working)[0]!;
  expect(original.otherMaker).toBeDefined();
  for (const attached of [strToU8('bad curve'), strToU8(curve({ diameter: row.diameter, length: row.length }))]) {
    const parsed = await parse(archive(xml, { [member()]: attached }));
    const resolved = await resolveImportMotors(parsed, match);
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
  for (const library of [[own], [weaker], [own, weaker]]) {
    const parsed = await parse(archive(configurations([knownMotor, unknownMotor]), { [member()]: fixtureBytes }));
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

it('round 4 lists one physical curve once when only floating-point residue differs', async () => {
  const alt = '2'.repeat(32);
  const extra = curve({ thrust: 33.3 }).replace('<eng-data t="1" ', '<eng-data t="0.2" f="33.3"/><eng-data t="1" ');
  const plan = await planHeadlessImport(await parse(archive(configurations([unknownMotor, { ...unknownMotor, digest: alt }]),
    { [member()]: strToU8(curve({ thrust: 33.3 })), [member(alt)]: strToU8(extra) })));
  expect(plan.note.text).toContain('Thrust curve taken from the design file: Fixture maker ZQ333N (33.3 N·s, 1.1 s,');
});

const manualMasses = (masses: readonly number[]) => {
  let i = 0;
  return curve().replace('exitDia="5"', 'exitDia="5" auto-calc-mass="0"').replace(/<eng-data /g, () => `<eng-data m="${masses[i++]}" `);
};

it('round 4 compares the propellant that burns, not the header', async () => {
  const own = parseEng('ZQ333N 18 70 3-5 0.010 0.025 Fixture maker\n0.1 30\n1 30\n1.1 0')[0]!;
  const imported = await parse(archive(design(unknownMotor), { [member()]: strToU8(manualMasses([25, 24, 22, 21])) }));
  const plan = planImport(imported, await resolveImportMotors(imported, (ref, resolveRow) => matchImportedMotor(ref,
    { resolveRow, exMotors: [own], fetchSpec: bundledOnlyFetchSpec })), ctx);
  expect(plan.note.text).toMatch(/your imported motor flies \([^)]*10 g \[[^\]]+\] propellant\).*different curve for it \([^)]*4 g \[[^\]]+\] propellant\)/);
});

it('round 4 says nothing about a file curve of the wrong size when the own motor flies', async () => {
  const own = parseEng('ZQ333N 18 70 3-5 0.010 0.025 Fixture maker\n0.1 30\n1 30\n1.1 0')[0]!;
  const imported = await parse(archive(design(unknownMotor), { [member()]: strToU8(curve({ length: 90, thrust: 20 })) }));
  const plan = planImport(imported, await resolveImportMotors(imported, (ref, resolveRow) => matchImportedMotor(ref,
    { resolveRow, exMotors: [own], fetchSpec: bundledOnlyFetchSpec })), ctx);
  expect(onlyMotor(plan.snapshot.mountMotors)?.meta.exMotorId).toBe(own.motorId);
  expect(plan.note.text).not.toMatch(/different curve|could not be used/);
});

it('round 4 names the motor in each parser caution and uses plain words for masses', async () => {
  const contents = curve().replace('exitDia="5"', 'auto-calc-mass="0" auto-calc-cg="0"');
  const plan = await planHeadlessImport(await parse(archive(design(unknownMotor), { [member()]: strToU8(contents) })));
  const note = onlyMotor(plan.snapshot.mountMotors)?.openNote ?? '';
  expect(note.split('Motor “ZQ333N”: its ')).toHaveLength(3);
  expect(note).toContain('(no point has a mass)');
});

it('round 4 cuts a long reason outside an escape marker and closes its quotation', async () => {
  // Each quotation mark becomes a marker of eight characters, so the eight lead-ins cut one at every place.
  for (const lead of ['', 'a', 'ab', 'abc', 'abcd', 'abcde', 'abcdef', 'abcdefg']) {
    const contents = curve().replace('propWt="10"', `propWt="${lead}${'“'.repeat(40)}"`);
    const plan = await planHeadlessImport(await parse(archive(design(unknownMotor), { [member()]: strToU8(contents) })));
    const text = plan.note.group.lines.find(line => line.kind === 'I12.motor-not-loaded')?.text ?? '';
    const reason = text.split('could not be used: ')[1]!;
    expect(reason).toMatch(/^propellant mass “.*…”?\.$/);
    expect(reason).not.toMatch(/\[(?!U\+201C\])/);
    expect(reason.split('“')).toHaveLength(reason.split('”').length);
  }
});

it.each([
  [{ units: { ...INITIAL_UNITS, mass: 'oz' as const } }, /3\.49 oz \[99 g\]/],
  [{}, /99 g \[3\.49 oz\]/],
])('round 4 writes a headless refusal in the caller’s units (%#)', async (opts, shown) => {
  const parsed = await parse(archive(design(unknownMotor), { [member()]: strToU8(curve().replace('propWt="10"', 'propWt="99"')) }));
  expect((await planHeadlessImport(parsed, opts)).note.text).toMatch(shown);
});

it('round 4 releases the raw curves of an import its caller owns', async () => {
  const parsed = await parse(archive(design(unknownMotor), { [member()]: fixtureBytes }));
  await planHeadlessImport(parsed);
  expect(parsed.fileCurves?.size).toBe(1);
  await planHeadlessImport(parsed, {}, true);
  expect(parsed.fileCurves).toBeUndefined();
  const owned = await parse(archive(design(unknownMotor), { [member()]: fixtureBytes }));
  await simulateImported(owned, { maxFlightTimeS: 600 }, true);
  expect(owned.fileCurves).toBeUndefined();
}, 30_000);

it.each([
  ['impulse', '0.010 0.025', '0.1 27\n1 27\n1.1 0', /27 N·s/],
  ['burn time', '0.010 0.025', '0.2 15\n2 15\n2.2 0', /2.2 s/],
  ['short burn time', '0.010 0.025', '0.1 30\n1 30\n1.133 0', /1\.133 s/],
  ['flown loaded mass', '0.010 0.0251', '0.1 30\n1 30\n1.1 0', /0.875 oz.*loaded/],
  ['propellant mass', '0.008 0.025', '0.1 30\n1 30\n1.1 0', /0.282 oz.*propellant/],
] as const)('round 2 #10, #21 describes a difference in %s in a single note', async (difference, masses, samples, shown) => {
  const own = parseEng(`ZQ333N 18 70 3-5 ${masses} Fixture maker\n${samples}`)[0]!;
  const manualMassCurve = curve().replace('exitDia="5"', 'auto-calc-mass="0"').replace('f="0"/>', 'f="0" m="24.8"/>')
    .replace('t="0.1" f="30"/>', 't="0.1" f="30" m="23"/>')
    .replace('t="1" f="30"/>', 't="1" f="30" m="16"/>').replace('t="1.1" f="0"/>', 't="1.1" f="0" m="15"/>');
  const imported = await parse(archive(design(unknownMotor), {
    [member()]: difference === 'flown loaded mass' ? strToU8(manualMassCurve) : fixtureBytes,
  }));
  const result = await resolveImportMotors(imported, (ref, resolveRow) => matchImportedMotor(ref,
    { resolveRow, exMotors: [own], fetchSpec: bundledOnlyFetchSpec }), undefined, { units: { ...INITIAL_UNITS, mass: 'oz' } });
  const plan = planImport(imported, result, ctx);
  const note = onlyMotor(plan.snapshot.mountMotors)?.openNote ?? '';
  expect(note).toMatch(/your imported motor flies/);
  expect(note).toMatch(shown);
  expect(note).toMatch(/oz \[[\d.]+ g\] loaded/);
  expect(plan.note.text).not.toContain('loaded as your imported EX motor');
});

it('8 reports one information line for motors only in other configurations and flies those curves on apply', async () => {
  const alternatives = Array.from({ length: 7 }, (_, i) => ({ ...unknownMotor, designation: `ZQ33${i}N` }));
  const parsed = await parse(archive(configurations([knownMotor, ...alternatives, alternatives[0]!]), { [member()]: fixtureBytes }));
  const plan = await planHeadlessImport(parsed);
  expect(onlyMotor(plan.snapshot.mountMotors)?.meta.motorId).toBe(known.motorId);
  const notes = plan.note.group.lines.filter(line => line.kind === 'I12.file-curve');
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({ tier: 'information' });
  expect(notes[0]?.text).toMatch(/^Thrust curves taken from the design file:/);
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
  ['non-XML', () => strToU8('invalid xml'), 'the curve is not valid XML'],
  ['no engine', () => strToU8('<engine-database/>'), 'the stored curve contains no motor'],
  ['two engines', () => strToU8(`<engine-database>${curve()}${curve()}</engine-database>`), 'exactly one motor'],
  ['wrong size', () => strToU8(curve({ length: 76 })), 'case size in the curve differs'],
  ['wrong diameter', () => strToU8(curve({ diameter: 19 })), 'case size in the curve differs'],
  ['too large', () => new Uint8Array(mib + 1), 'size limit is 1 MiB'],
  ['long delay list', () => strToU8(curve().replace('delays="3,5,1000"', `delays="${'5,'.repeat(513)}"`)), 'delay list is longer than 1,024 characters'],
  ['long maker name', () => strToU8(curve({ maker: 'x'.repeat(1025) })), 'delay list is longer than 1,024 characters'],
  ['long motor code', () => strToU8(curve({ code: 'x'.repeat(1025) })), 'delay list is longer than 1,024 characters'],
  ['DOCTYPE', () => strToU8(`<!DOCTYPE engine>${curve()}`), 'the stored curve starts with a DOCTYPE line, which the app does not read'],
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
  expect(failure[0]?.text).not.toContain('[U+201');
  expect(failure[0]?.text).not.toContain('thrustcurves/');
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
  const headless = await planHeadlessImport({ ...parsed });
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
}, 30_000);

it('round 3 #7 flies a file curve twice from the same parsed import', async () => {
  const parsed = await parse(archive(design(unknownMotor), { [member()]: fixtureBytes }));
  const first = await simulateImported(parsed, { network: 'forbid' });
  const second = await simulateImported(parsed, { network: 'forbid' });
  expect(second.run.designFingerprint).toBe(first.run.designFingerprint);
  expect(onlyMotor(second.plan.snapshot.mountMotors)?.spec).toEqual(onlyMotor(first.plan.snapshot.mountMotors)?.spec);
}, 30_000);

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
}, 30_000);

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

it.each([
  ['0.010 0.025', '0.1 40\n1 20\n1.1 0', true],
  ['0.010 0.025', '0.1 30.15\n0.99 30.15\n1.089 0', false],
  ['0.010 0.025', '0.1 30.15\n0.99 30.15\n1.0889 0', true],
] as const)('S1e-6 and S1e-b8 compare peak and the exact one percent boundary (%#)', async (masses, samples, warns) => {
  const own = parseEng('ZQ333N 18 70 3-5 ' + masses + ' Fixture maker\n' + samples)[0]!;
  const imported = await parse(archive(design(unknownMotor), { [member()]: fixtureBytes }));
  const resolved = await resolveImportMotors(imported, (ref, resolveRow) => matchImportedMotor(ref,
    { resolveRow, exMotors: [own], fetchSpec: bundledOnlyFetchSpec }));
  const { openNote } = Object.values(resolved.working)[0]!;
  expect(Boolean(openNote)).toBe(warns);
  if (samples.includes('40')) {
    expect(openNote).toContain('40 N peak thrust');
    expect(openNote).toContain('30 N peak thrust');
  }
});

it('S1e-g3 reports a mass-only catalogue difference in the selected units', async () => {
  const embedded = curve({ diameter: known.diameter, length: known.length });
  const imported = await parse(archive(design(knownMotor), { [member()]: strToU8(embedded) }));
  const resolved = await resolveImportMotors(imported, (ref, resolveRow) => matchImportedMotor(ref, {
    resolveRow, exMotors: [], fetchSpec: async (row, delay) => ({
      designation: row.designation, diameter: row.diameter / 1000, length: row.length / 1000, ejectionDelay: delay,
      times: [0, 0.1, 1, 1.1], thrusts: [0, 30, 30, 0], masses: [0.03, 0.027, 0.021, 0.018], cgX: 0.035,
    }),
  }), undefined, { units: { ...INITIAL_UNITS, mass: 'oz' } });
  const { openNote } = Object.values(resolved.working)[0]!;
  expect(openNote).toMatch(/loaded mass .*oz.*propellant mass .*oz/);
  expect(openNote).not.toMatch(/impulse|burn time|peak thrust/);
});

it('CR-10 gives the rejected nozzle exit and the stored mass curve separate caution codes', async () => {
  const contents = curve().replace('exitDia="5"', 'auto-calc-mass="0"');
  const motor = { ...unknownMotor, diameter: 0, statedNozzleExitM: 0.03 };
  const imported = await parse(archive(design(motor), { [member()]: strToU8(contents) }));
  const plan = await planHeadlessImport(imported);
  const lines = plan.note.group.lines;
  const nozzle = lines.find(line => line.kind === 'I11.motor-nozzle-exit-too-wide')?.text;
  expect(nozzle).toContain('ignored this exit.');
  expect(nozzle).not.toContain('per-point masses');
  expect(lines.find(line => line.kind === 'I12.motor-unconfirmed')?.text).toContain('no point has a mass');
});

it('CR-1 reads the embedded curve peak only once for repeated catalogue matches', async () => {
  const entry = vi.spyOn(exMotorService, 'exToDbEntry');
  try {
    const stored = strToU8(curve({ diameter: known.diameter, length: known.length, thrust: 40 }));
    const resolver = fileCurveResolver(new Map([[digest, stored]]));
    const motor = { spec: { designation: known.designation, diameter: known.diameter / 1000, length: known.length / 1000,
      ejectionDelay: 5, times: [0, 0.1, 1, 1.1], thrusts: [0, 30, 30, 0], masses: [0.025, 0.02, 0.017, 0.015], cgX: 0.035 },
      label: known.designation, meta: { label: known.designation, motorId: known.motorId },
      ignition: { event: 'automatic' as const, delay: 0 } };
    const match = async () => ({ note: '', motor });
    for (let i = 0; i < 4; i++) {
      const result = await resolver({ ...knownMotor, manufacturer: known.manufacturerAbbrev }, match);
      expect(result.openNote).toContain('peak thrust');
    }
    expect(entry).toHaveBeenCalledTimes(1);
  } finally {
    entry.mockRestore();
  }
});
