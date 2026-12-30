// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { ComponentNode, MotorSpec, RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { addChild, defaultTree, motorMounts } from '../tree/treeModel.js';
import { orkMotorSet, toOrkMotor, type ExLibrary } from './orkExportMotors.js';
import { autoDelaySaveNote, exportOrk, importOrk, type OrkMotorRef } from './orkFile.js';
import { fileMotorIdentity, matchImportedMotor } from './motorMatch.js';
import { autosaveToOrk } from './autosaveBackup.js';
import { delayMountsOf } from './autoDelaySolver.js';
import { exportConfigs, exportMotorsMap } from './exportAssembly.js';
import { decodeShareFragment, encodeShareFragment } from './shareLink.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { exportRkt } from './rocksimFile.js';
import { exportCdx1 } from './rasaeroFile.js';
import { restoreMotorLabels } from './motorLabels.js';
import { displayDesignation, manufacturerMatches, matchDbMotor, MOTOR_DB, type MotorDbEntry } from './motorDb.js';
import { bundledOnlyFetchSpec, bundledSimFiles, pickDigestFile } from './thrustcurve.js';
import type { MotorMeta } from './simReport.js';
import { typedPadMass } from './padMassReconcile.js';
import { padMassSetKey } from './configSync.js';
import { planImport, resolveImportMotors } from './importApply.js';
import { exToDbEntry, exToMotorSpec, loadExMotorExportLibrary, loadExMotors, parseEng } from './exMotors.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { testMotor } from './autoDelay.testSupport.js';
import { flushSession, loadSession, saveSessionDebounced } from './session.js';
import { simulateDesign } from './simulateDesign.js';
import { flightDesignFingerprint } from './designFingerprint.js';
import { flownCurveDisplay } from './runDisplay.js';

/**
 * THE .ork EXPORT MAPPING FOR MOTORS, ON ITS OWN (audit 2026-09-30, item 23).
 * It was App's closures, reachable only by mounting App, with a drifted copy in
 * the crash-recovery download. Each rule here has a reason in a file a desktop
 * user opened: the EX badge is no manufacturer, an Auto mount flies its optimum,
 * and the writer takes the first pad mass it finds in a configuration.
 */

const motor = (
  over: { spec?: Partial<MotorSpec>; meta?: Partial<MotorMeta>; padMassKg?: number } = {},
): MountMotor => ({
  label: 'C6-5',
  spec: { designation: 'C6', diameter: 0.018, length: 0.07, ejectionDelay: 5, ...over.spec },
  meta: { label: 'C6-5', manufacturer: 'Estes', type: 'SU', ...over.meta },
  ignition: { event: 'automatic', delay: 0 },
  ...(over.padMassKg !== undefined ? { padMassKg: over.padMassKg } : {}),
}) as unknown as MountMotor;

const noLibrary = () => [];

it.each(['Fixture', 'ロケット'])('OR2611-EXIT-1 keeps the embedded motor from %s across Save, Share, session and recovery', async maker => {
  const tree = defaultTree(), id = motorMounts(tree)[0]!.id!;
  const ex = { ...parseEng(`X77 18 70 5 0.01 0.025 ${maker}\n0 0\n0.1 60\n0.8 0`)[0]!,
    source: 'rse' as const, origin: 'design-file' as const, motorId: 'ex:file-fixture', addedAt: 0 };
  const digest = 'a'.repeat(32);
  const delay = 5;
  const statedNozzleExitM = 0.00734;
  const fields = { designation: ex.designation, manufacturer: ex.realManufacturer,
    diameter: 0.018, length: 0.07, delay, digest, statedNozzleExitM, exMotorId: ex.motorId };
  const open = async (xml: string) => {
    const imported = importOrk(xml);
    const resolved = await resolveImportMotors(imported, ref => matchImportedMotor(ref, { catalogue: [], exMotors: [] }));
    return planImport(imported, resolved, { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String } }).snapshot;
  };
  const original = await open(exportOrk({ name: tree.name!, tree, launch: DEFAULT_CONDITIONS,
    motors: { [id]: { ...fields, exDefinition: ex } }, exLibrary: noLibrary }));
  const [mountId, mounted] = Object.entries(original.mountMotors)[0]!;
  const aero = { aeroMode: 'classic' as const, effectiveKbf: true, autoSupersonic: false };
  const fly = (snapshot: typeof original) => simulateDesign(snapshot, { aero, publishedExit: () => null, motorCatalogue: [] });
  const baseline = await fly(original);
  expect(baseline.run.maxAltitude).toBeGreaterThan(0);
  const fingerprint = await flightDesignFingerprint(original);
  expect(fingerprint).toMatch(/^fp1:/);

  const notes: string[] = [];
  const record = toOrkMotor(mounted, undefined, noLibrary);
  expect(record.digest).toBe(digest);
  const mismatched = { ...mounted, meta: { ...mounted.meta, orkMotorId: 'another-motor' } };
  expect(toOrkMotor(mismatched, undefined, noLibrary).digest).toBeUndefined();
  // Round 4: "EX" in the design file is a stand-in, as Unknown is, and not another maker.
  const standIn = { ...mounted, meta: { ...mounted.meta, orkManufacturer: 'EX', orkType: 'single' } };
  expect(toOrkMotor(standIn, undefined, noLibrary)).toMatchObject({ digest, type: 'single' });
  expect(toOrkMotor({ ...standIn, meta: { ...standIn.meta, orkManufacturer: 'Kuhns' } }, undefined, noLibrary).digest).toBeUndefined();
  const ordinary = { ...ex, origin: undefined, motorId: 'ex:own-fixture' };
  const ordinaryMount = { ...mounted, spec: exToMotorSpec(ordinary, delay),
    meta: { ...mounted.meta, exMotorId: ordinary.motorId, motorId: ordinary.motorId, orkMotorId: ordinary.motorId } };
  expect(toOrkMotor(ordinaryMount, undefined, noLibrary).digest).toBeUndefined();
  const xml = exportOrk({ name: original.tree.name!, tree: original.tree, launch: original.launch,
    activeConfigId: original.activeConfigId, configs: exportConfigs(original.savedConfigs, original.tree, noLibrary),
    motors: { [mountId]: record }, notes, exLibrary: noLibrary });
  expect(xml).toMatch(/<openrocket version="1\.10"/);
  expect(xml).toContain(`<digest>${digest}</digest>`);
  expect(notes.join('\n')).toContain('Used EX motors are embedded for the app.');
  expect(notes.join('\n')).not.toContain('library definition');

  const sessionKey = 'online-openrocket.session.v1';
  saveSessionDebounced(original);
  flushSession();
  try {
    const session = loadSession()!;
    expect(session.mountMotors?.[mountId]).toMatchObject({ spec: { exDefinition: { origin: 'design-file' }, ejectionDelay: delay },
      meta: { statedNozzleExitM, orkDigest: digest } });
    const recovery = autosaveToOrk(session);
    expect(recovery.notes.join('\n')).not.toContain('library definition');
    for (const payload of [xml, await decodeShareFragment(await encodeShareFragment(xml)), recovery.xml]) {
      expect(Object.values(importOrk(payload).motors)[0]).toMatchObject({ digest, delay, statedNozzleExitM,
        exDefinition: { origin: 'design-file', samples: ex.samples } });
      const reopened = await open(payload);
      expect(await flightDesignFingerprint(reopened)).toBe(fingerprint);
      const flown = await fly(reopened);
      expect(flown.run.maxAltitude).toBeCloseTo(baseline.run.maxAltitude, 8);
      // Results and print both read the frozen flown report through flownCurveDisplay.
      for (const run of [baseline.run, flown.run]) {
        expect(flownCurveDisplay(run.flownCurves![0]!).detail).toContain('Thrust curve stored in the design file');
      }
    }
  } finally {
    localStorage.removeItem(sessionKey);
  }
}, 30_000);

it.each([false, true])('V257-3 saves the matching shared-ID variant after first twin deleted=%s', async deleted => {
  const first = parseEng('X99 18 70 6 0.02 0.05 Home\n0 0\n0.5 25\n1 0')[0]!;
  const twin = { ...first, delays: '8', totalWeightG: 60, samples: first.samples.map(p => ({ ...p, thrust: p.thrust * 1.2 })) };
  const { exDefinition: _definition, ...spec } = exToMotorSpec(twin, 8);
  const mounted = { ...exMotor({ exMotorId: first.motorId }), spec };
  const key = 'online-openrocket.ex-motors.v1';
  localStorage.setItem(key, JSON.stringify([first, twin]));
  try {
    const repaired = loadExMotors();
    if (deleted) localStorage.setItem(key, JSON.stringify(repaired.slice(1)));
    const exported = toOrkMotor(mounted, undefined, loadExMotorExportLibrary);
    expect(exported.exMotorId).toBe(repaired[1]!.motorId);
    expect(exported.exDelays).toBe('8');
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const reopened = importOrk(exportOrk({ name: 'Legacy EX', tree, motors: { [mount]: exported } }));
    const result = await matchImportedMotor(Object.values(reopened.motors)[0]!);
    expect(result.motor?.spec.thrusts).toEqual(spec.thrusts);
    expect(result.motor?.meta.availableDelays).toEqual([8]);
  } finally { localStorage.removeItem(key); }
});

it('V257-3 uses normalized plugged delays to distinguish twins of one curve', () => {
  const first = parseEng('X99 18 70 0 0.02 0.05 Home\n0 0\n0.5 25\n1 0')[0]!;
  const twin = { ...first, motorId: `${first.motorId}~2`, libraryMotorId: first.motorId, delays: '100' };
  const { exDefinition: _definition, ...spec } = exToMotorSpec(twin, Infinity);
  const mounted = { ...exMotor({ exMotorId: first.motorId, availableDelays: [Infinity] }), spec };
  expect(toOrkMotor(mounted, undefined, () => [first, twin])).toMatchObject({ exMotorId: twin.motorId, exDelays: 'P' });
});

it.each([0, 6])('r4 exports an unresolved sold-plugged Auto delay %s as plugged through Save and Share', async provisional => {
  const mm = motor({ spec: { ejectionDelay: provisional }, meta: { autoDelay: true, availableDelays: [Infinity] } });
  expect(delayMountsOf([['m1', mm]])[0]).toMatchObject({ mode: 'auto', delay: provisional });
  const saved = toOrkMotor(mm, undefined, noLibrary);
  expect(saved.delay).toBe(Infinity);
  expect(saved.autoDelayFrom).toBe('provisional');
  expect(toOrkMotor(mm, 9, noLibrary).delay).toBe(9);
  expect(toOrkMotor({ ...mm, meta: { ...mm.meta, autoDelay: false } }, undefined, noLibrary).delay).toBe(provisional);
  expect(toOrkMotor({ ...mm, meta: { ...mm.meta, availableDelays: [5, Infinity] } }, undefined, noLibrary).delay).toBe(provisional);
  const tree = defaultTree(), id = motorMounts(tree)[0]!.id!;
  const xml = exportOrk({ name: 'Safe Auto save', tree, motors: { [id]: saved } });
  for (const payload of [xml, await decodeShareFragment(await encodeShareFragment(xml))]) {
    expect(Object.values(importOrk(payload).motors)[0]?.delay).toBe(Infinity);
  }
});

/** Two vendors' X99, Acme's first: a find by designation alone takes Acme's. */
const library: ExLibrary = () => [
  { motorId: 'ex:acme-x99', designation: 'X99', realManufacturer: 'Acme' },
  { motorId: 'ex:loki-x99', designation: 'X99', realManufacturer: 'Loki' },
  { motorId: 'ex:bare-y1', designation: 'Y1', realManufacturer: 'EX' },
];

const exMotor = (meta: Partial<MotorMeta> = {}, designation = 'X99'): MountMotor =>
  motor({ spec: { designation }, meta: { manufacturer: 'EX', type: 'reload', ...meta } });

/** The starter rocket with a two-pod set on its body tube; the core's mount ranks first. */
function podTree(): { tree: RocketTree; core: string } {
  const t = defaultTree();
  const body = t.components[0]!.children!.find((n) => n.type === 'bodytube')!;
  const tree = addChild(t, body.id!, {
    type: 'podset', id: 'pods', name: 'Side pods', instanceCount: 2, children: [{
      type: 'bodytube', id: 'pod-bt', name: 'Pod tube', length: 0.1, outerRadius: 0.01, thickness: 0.0005,
      children: [{
        type: 'innertube', id: 'pod-mmt', name: 'Pod MMT', motorMount: true,
        length: 0.07, outerRadius: 0.0095, thickness: 0.0003,
      } as ComponentNode],
    } as ComponentNode],
  } as ComponentNode);
  return { tree, core: motorMounts(tree).find((m) => m.id !== 'pod-mmt')!.id! };
}

/**
 * The starter rocket with a second motor mount, `mmt-b`, beside its own in the
 * body tube: a cluster built as separate mounts. Same stage, same rank, so
 * primaryMountOf takes whichever of the two it is handed first.
 */
function tieTree(): { tree: RocketTree; starter: string } {
  const t = defaultTree();
  const body = t.components[0]!.children!.find((n) => n.type === 'bodytube')!;
  const tree = addChild(t, body.id!, {
    type: 'innertube', id: 'mmt-b', name: 'Second MMT', motorMount: true,
    length: 0.07, outerRadius: 0.0095, thickness: 0.0003,
  } as ComponentNode);
  return { tree, starter: motorMounts(tree).find((m) => m.id !== 'mmt-b')!.id! };
}

const ref = (over: Partial<OrkMotorRef> = {}): OrkMotorRef => ({
  designation: 'ZQ9999X', manufacturer: 'AeroTech', diameter: 0.018, length: 0.07, delay: 6, ...over,
});

describe('toOrkMotor — an EX motor’s manufacturer', () => {
  it('is the pinned library entry’s, over another vendor’s same designation listed first', () => {
    expect(toOrkMotor(exMotor({ exMotorId: 'ex:loki-x99' }), undefined, library).manufacturer).toBe('Loki');
  });

  it('is found by designation only when no entry is pinned', () => {
    expect(toOrkMotor(exMotor(), undefined, library).manufacturer).toBe('Acme');
    expect(toOrkMotor(exMotor({ exMotorId: 'ex:deleted' }), undefined, library).manufacturer).toBeUndefined();
  });

  it('is left out when the library names only the EX badge, or has no such motor', () => {
    expect(toOrkMotor(exMotor({ exMotorId: 'ex:bare-y1' }, 'Y1'), undefined, library).manufacturer).toBeUndefined();
    expect(toOrkMotor(exMotor(), undefined, noLibrary).manufacturer).toBeUndefined();
  });

  it('never carries a digest: desktop’s is over its own data file', () => {
    expect(toOrkMotor(exMotor({ orkDigest: 'abc123' }), undefined, library)).not.toHaveProperty('digest');
  });

  it('is the only thing that reads the library', () => {
    const lib = vi.fn(library);
    toOrkMotor(motor(), undefined, lib);
    expect(lib).not.toHaveBeenCalled();
    toOrkMotor(exMotor(), undefined, lib);
    expect(lib).toHaveBeenCalledTimes(1);
  });
});

describe('toOrkMotor — identity, type and pad mass', () => {
  it.each([false, true])('keeps a new weighing on an ambiguous-maker Open/Save/Open (second mount: %s)', async secondMount => {
    const { tree, starter } = tieTree();
    const row: MotorDbEntry = { motorId: 'fixture-kba-i170s', manufacturerAbbrev: 'KBA', designation: 'I170S',
      commonName: 'I170', impulseClass: 'I', type: 'reload', diameter: 18, length: 70, delays: '5',
      totImpulseNs: 350, avgThrustN: 170, burnTimeS: 2, totalWeightG: 62, propWeightG: 32, availability: 'regular' };
    const named = { manufacturer: 'Kosdon by AeroTech', designation: row.designation,
      diameter: row.diameter / 1000, length: row.length / 1000, delay: 5 };
    const open = async (xml: string) => {
      const imported = importOrk(xml);
      const resolved = await resolveImportMotors(imported, r => matchImportedMotor(r, { catalogue: [row],
        fetchSpec: async (_entry, delay) => ({ designation: row.designation, diameter: named.diameter,
          length: named.length, cgX: named.length / 2, ejectionDelay: delay,
          times: [0, 1], thrusts: [0, 0], masses: [0.062, 0.03] }),
      }));
      return planImport(imported, resolved, { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String } });
    };
    const first = await open(exportOrk({ name: 'KBA weighing', tree,
      motors: { [starter]: named, ...(secondMount ? { 'mmt-b': named } : {}) } }));
    const { tree: openedTree, mountMotors, activeConfigId } = first.snapshot;
    const mounts = Object.keys(mountMotors);
    expect(mounts).toHaveLength(secondMount ? 2 : 1);
    expect(Object.values(mountMotors).map(m => m.meta.motorId)).toEqual(mounts.map(() => row.motorId));
    const save = (records: Record<string, MountMotor>) => exportOrk({ name: 'KBA weighing', tree: openedTree,
      motors: orkMotorSet({ records, tree: openedTree, configKey: activeConfigId ?? '', exLibrary: noLibrary, first: 'records' }),
    });
    expect(save(mountMotors)).toContain('<manufacturer>Kosdon by AeroTech</manufacturer>');
    const setKey = padMassSetKey(openedTree, mountMotors);
    const weighed = typedPadMass(openedTree, mounts[0]!, 1.5, setKey)(mountMotors);
    expect(toOrkMotor(weighed[mounts[0]!]!, undefined, noLibrary).manufacturer).toBe('KBA');
    const xml = save(weighed);
    expect(xml).toContain('<measuredpadmass');
    expect(xml).not.toContain('<manufacturer>Kosdon by AeroTech</manufacturer>');
    const reopened = await open(xml);
    const { tree: reopenedTree, mountMotors: reopenedMotors } = reopened.snapshot;
    expect(Object.values(reopenedMotors).map(m => m.meta.motorId)).toEqual(mounts.map(() => row.motorId));
    expect(Object.values(reopenedMotors).find(m => m.padMassKg !== undefined)).toMatchObject({
      padMassKg: 1.5, padMassWeighedWith: padMassSetKey(reopenedTree, reopenedMotors),
    });
    expect(reopened.note.text).not.toContain('Re-weigh');
  });

  it('writes the file’s own manufacturer and digest, but corrects a conflicting catalogue type', () => {
    expect(toOrkMotor(motor({ meta: { ...fileMotorIdentity(ref({ designation: 'C6', manufacturer: 'Estes Industries', motorType: 'reload', digest: 'abc' })),
      motorId: 'confirmed-row', orkMotorId: 'confirmed-row' } }),
      undefined, noLibrary)).toMatchObject({ manufacturer: 'Estes Industries', type: 'single', digest: 'abc' });
  });

  it.each(['maker', 'designation'] as const)('drops the old identity after a %s substitution on open', async changed => {
    const db = MOTOR_DB.find(m => m.type === 'SU')!;
    const source = ref({ designation: db.designation,
      manufacturer: changed === 'maker' ? 'File maker A' : db.manufacturerAbbrev,
      digest: 'original-motor-digest', motorType: 'reload' });
    const loaded = await matchImportedMotor(source, { findDb: () => db, exMotors: [],
      fetchSpec: async (_row, delay) => ({ ...motor({ spec: { designation: db.designation, ejectionDelay: delay } }).spec,
        times: [0, 1], thrusts: [0, 1], masses: [0.1, 0.05], cgX: 0.035 }) });
    expect(loaded.motor!.spec.designation).toBe(db.designation);
    if (changed === 'designation') {
      // A spelling change during matching is the same motor. A replacement
      // changes the catalogue identity, even when source metadata survives.
      const replacement = MOTOR_DB.find(row => row.type === 'SU' && row.manufacturerAbbrev === db.manufacturerAbbrev
        && row.designation !== db.designation)!;
      loaded.motor = { ...loaded.motor!, meta: { ...loaded.motor!.meta, motorId: replacement.motorId },
        spec: { ...loaded.motor!.spec, designation: replacement.designation } };
    }
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const records = { [mount]: loaded.motor! };
    const configs = [{ id: 'copy', name: 'Copied configuration', isDefault: true, motors: structuredClone(records) }];
    const xml = exportOrk({ name: 'Substituted motor', tree,
      motors: exportMotorsMap({ tree, assigned: Object.entries(records), unmatchedRefs: {}, activeConfigId: 'copy', exLibrary: noLibrary }),
      configs: exportConfigs(configs, tree, noLibrary), activeConfigId: 'copy' });
    const recovery = autosaveToOrk({ tree, mountMotors: records, savedConfigs: configs, activeConfigId: 'copy',
      launch: DEFAULT_CONDITIONS, savedAt: 0, configLayers: 1, motorLengthLimitsMigrated: true }).xml;
    for (const document of [xml, await decodeShareFragment(await encodeShareFragment(xml)), recovery]) {
      expect(document).not.toContain('<digest>original-motor-digest</digest>');
      const opened = importOrk(document);
      for (const saved of [...Object.values(opened.motors), ...opened.configs.flatMap(c => Object.values(c.motors))]) {
        expect(saved).toMatchObject({ designation: loaded.motor!.spec.designation, manufacturer: db.manufacturerAbbrev, motorType: 'single' });
        expect(saved.digest).toBeUndefined();
      }
    }
  });

  it('the makerless G80 equivalent cannot export the file motor identity', async () => {
    const target = matchDbMotor('G80')!.curveEquivalent!;
    expect(target).toBeDefined();
    const result = await matchImportedMotor(ref({ designation: 'G80', manufacturer: '', diameter: 0, length: 0,
      digest: 'old-g80-digest', motorType: 'hybrid' }), {
      exMotors: [], fetchSpec: async (row, delay) => ({ ...motor({ spec: { designation: row.designation, ejectionDelay: delay } }).spec,
        times: [0, 1], thrusts: [0, 1], masses: [0.1, 0.05], cgX: 0.035 }),
    });
    expect(result.motor!.meta.motorId).toBe(target.motorId);
    const saved = toOrkMotor(result.motor!, undefined, noLibrary);
    expect(saved).toMatchObject({ designation: target.designation, manufacturer: target.manufacturerAbbrev,
      type: new Map([['SU', 'single'], ['reload', 'reload'], ['hybrid', 'hybrid']]).get(target.type) });
    expect(saved.digest).toBeUndefined();
  });

  it('keeps an unchanged motor digest through a save and reopen, including a changed delay', () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const mm = motor({ spec: { ejectionDelay: 7 }, meta: { ...fileMotorIdentity(ref({
      designation: 'C6', manufacturer: 'Estes Industries', motorType: 'single', digest: 'exact-file-digest',
    })), motorId: 'confirmed-row', orkMotorId: 'confirmed-row' } });
    const xml = exportOrk({ name: 'Unchanged motor', tree, motors: { [mount]: toOrkMotor(mm, undefined, noLibrary) } });
    expect(Object.values(importOrk(xml).motors)[0]).toMatchObject({
      designation: 'C6', manufacturer: 'Estes Industries', motorType: 'single', digest: 'exact-file-digest', delay: 7,
    });
  });

  it.each([['loose', undefined], ['common-name', undefined], ['Micro Maxx', undefined], ['loose', 'unknown'],
    ['Micro Maxx', 'Unknown'], ['Micro Maxx', 'CUSTOM'], ['Micro Maxx', ' custom ']] as const)(
    'keeps an unchanged %s spelling variant and curve (sentinel maker: %s)', async (kind, sentinelMaker) => {
    const fileSpelling = (row: (typeof MOTOR_DB)[number]) => kind === 'loose' ? row.designation.replace(/^HP-/, '')
      : kind === 'Micro Maxx' ? row.designation.toLowerCase().replaceAll('_', ' ') : row.commonName;
    const db = MOTOR_DB.find(row => {
      const spelling = fileSpelling(row);
      return spelling !== row.designation && (kind === 'loose' ? row.designation.startsWith('HP-')
        : kind !== 'Micro Maxx' || /micro/i.test(row.designation))
        && matchDbMotor(spelling, row.diameter, undefined, sentinelMaker ?? row.manufacturerAbbrev)?.motor.motorId === row.motorId;
    })!;
    expect(db).toBeDefined();
    const spelling = fileSpelling(db);
    const files = await bundledSimFiles(db.motorId);
    const digest = files.flatMap(file => file.digests ?? [])[0]!;
    expect(digest).toBeTruthy();
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const sourceXml = exportOrk({ name: 'Original spelling variant', tree, motors: { [mount]: {
      designation: spelling, manufacturer: db.manufacturerAbbrev, diameter: db.diameter / 1000,
      length: db.length / 1000, digest, type: db.type === 'SU' ? 'single' : db.type, delay: 6,
    } } });
    const source = Object.values(importOrk(sentinelMaker === undefined ? sourceXml
      : sourceXml.replace(/<manufacturer>[^<]*<\/manufacturer>/, `<manufacturer>${sentinelMaker}</manufacturer>`)).motors)[0]!;
    const loaded = (await matchImportedMotor(source, { fetchSpec: bundledOnlyFetchSpec, exMotors: [] })).motor!;
    expect(loaded.meta.motorId).toBe(db.motorId);
    expect(loaded.spec.designation).not.toBe(spelling);
    if (sentinelMaker !== undefined) expect(loaded.meta).not.toHaveProperty('orkManufacturer');
    const xml = exportOrk({ name: 'Unchanged spelling variant', tree, motors: { [mount]: toOrkMotor(loaded, undefined, noLibrary) } });
    const saved = Object.values(importOrk(xml).motors)[0]!;
    expect(saved).toMatchObject({ digest, motorType: db.type === 'SU' ? 'single' : db.type });
    const reopened = (await matchImportedMotor(saved, { fetchSpec: bundledOnlyFetchSpec, exMotors: [] })).motor!;
    expect(reopened.meta.motorId).toBe(db.motorId);
    expect(reopened.spec.times).toEqual(loaded.spec.times);
    expect(reopened.spec.thrusts).toEqual(loaded.spec.thrusts);
    expect(reopened.spec.masses).toEqual(loaded.spec.masses);
  });

  it.for(['', 'Unknown', 'custom', 'named'])('checks digest ownership and type for a reference (%j)', async (manufacturer, ctx) => {
    // Find two makers' same-designation motors and their actual bundled digests.
    let pair;
    for (const row of MOTOR_DB) {
      if (!['SU', 'reload', 'hybrid'].includes(row.type)) continue;
      const match = matchDbMotor(row.designation, row.diameter, undefined, manufacturer === 'named' ? row.manufacturerAbbrev : manufacturer);
      if (match?.motor.motorId !== row.motorId || match.curveEquivalent) continue;
      const files = await bundledSimFiles(row.motorId);
      const ownDigest = files.flatMap(file => file.digests ?? []).find(digest => pickDigestFile(files, digest, row));
      if (!ownDigest) continue;
      for (const other of MOTOR_DB.filter(m => m.designation === row.designation
        && !manufacturerMatches(m.manufacturerAbbrev, row.manufacturerAbbrev))) {
        const foreignDigest = (await bundledSimFiles(other.motorId)).flatMap(file => file.digests ?? [])
          .find(digest => !pickDigestFile(files, digest, row));
        if (foreignDigest) { pair = { row, ownDigest, foreignDigest }; break; }
      }
      if (pair) break;
    }
    if (!pair) { ctx.skip('No matched same-designation pair of different makers has distinct bundled digests'); return; }
    const { row, ownDigest, foreignDigest } = pair!;
    const expectedType = row.type === 'SU' ? 'single' : row.type;
    const conflictingType = expectedType === 'reload' ? 'single' : 'reload';
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    for (const digest of [foreignDigest, ownDigest]) {
      const source = ref({ manufacturer: manufacturer === 'named' ? row.manufacturerAbbrev : manufacturer,
        designation: row.designation, diameter: row.diameter / 1000,
        length: row.length / 1000, digest, motorType: conflictingType });
      const loaded = (await matchImportedMotor(source, { fetchSpec: bundledOnlyFetchSpec, exMotors: [] })).motor!;
      expect(loaded.meta.motorId).toBe(row.motorId);
      if (digest === foreignDigest) expect(loaded.meta.orkType).toBeUndefined();
      const xml = exportOrk({ name: 'Digest ownership', tree, motors: { [mount]: toOrkMotor(loaded, undefined, noLibrary) } });
      const saved = Object.values(importOrk(xml).motors)[0]!;
      expect(saved.digest).toBe(digest === ownDigest ? ownDigest : undefined);
      expect(saved.motorType).toBe(expectedType);
      const reopened = (await matchImportedMotor(saved, { fetchSpec: bundledOnlyFetchSpec, exMotors: [] })).motor!;
      expect(reopened.meta.motorId).toBe(loaded.meta.motorId);
      expect(reopened.spec.times).toEqual(loaded.spec.times);
      expect(reopened.spec.thrusts).toEqual(loaded.spec.thrusts);
      expect(reopened.spec.masses).toEqual(loaded.spec.masses);
    }
  });

  it('corrects a makerless matched type with a foreign digest or no digest', async ctx => {
    let pair;
    for (const other of MOTOR_DB) {
      const designation = other.commonName;
      const match = matchDbMotor(designation, undefined, undefined, '');
      const row = match?.motor;
      if (!row || match.curveEquivalent || !['SU', 'reload', 'hybrid'].includes(row.type)
        || !['SU', 'reload', 'hybrid'].includes(other.type) || other.type === row.type
        || manufacturerMatches(row.manufacturerAbbrev, other.manufacturerAbbrev)) continue;
      const own = await bundledSimFiles(row.motorId);
      if (!own.length) continue;
      const foreignDigest = (await bundledSimFiles(other.motorId)).flatMap(f => f.digests ?? [])
        .find(digest => !pickDigestFile(own, digest, row));
      if (foreignDigest) { pair = { row, other, designation, foreignDigest }; break; }
    }
    if (!pair) { ctx.skip('No makerless matched row has a different-maker/type sibling with a foreign bundled digest'); return; }
    const { row, other, designation, foreignDigest } = pair;
    const expectedType = row.type === 'SU' ? 'single' : row.type;
    const fileType = other.type === 'SU' ? 'single' : other.type;
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    for (const digest of [foreignDigest, undefined]) {
      const loaded = (await matchImportedMotor(ref({ manufacturer: '', designation, diameter: 0, motorType: fileType, digest }),
        { fetchSpec: bundledOnlyFetchSpec, exMotors: [] })).motor!;
      expect(loaded.meta.motorId).toBe(row.motorId);
      const saved = Object.values(importOrk(exportOrk({ name: 'Makerless type', tree,
        motors: { [mount]: toOrkMotor(loaded, undefined, noLibrary) } })).motors)[0]!;
      expect(saved.motorType).toBe(expectedType);
      expect(saved.digest).toBeUndefined();
    }
  });

  it('keeps an unowned digest and an equivalent sibling digest', async () => {
    let pair;
    for (const row of MOTOR_DB.filter(m => /^HP-/i.test(m.designation))) {
      const sibling = MOTOR_DB.find(m => m.motorId !== row.motorId
        && manufacturerMatches(m.manufacturerAbbrev, row.manufacturerAbbrev)
        && displayDesignation(m.designation, m.manufacturerAbbrev) === displayDesignation(row.designation, row.manufacturerAbbrev));
      if (!sibling) continue;
      const own = await bundledSimFiles(row.motorId);
      const digest = (await bundledSimFiles(sibling.motorId)).flatMap(f => f.digests ?? [])
        .find(d => !pickDigestFile(own, d, row));
      if (digest && matchDbMotor(row.designation, row.diameter, undefined, row.manufacturerAbbrev)?.motor.motorId === row.motorId) {
        pair = { row, digest }; break;
      }
    }
    expect(pair).toBeDefined();
    const { row, digest } = pair!;
    const allDigests = new Set((await Promise.all(MOTOR_DB.map(m => bundledSimFiles(m.motorId))))
      .flatMap(files => files.flatMap(f => f.digests ?? [])));
    const unowned = '0'.repeat(32);
    expect(allDigests.has(unowned)).toBe(false);
    for (const manufacturer of ['', row.manufacturerAbbrev]) {
      for (const value of [digest, unowned]) {
        const loaded = (await matchImportedMotor(ref({ manufacturer, designation: row.designation,
          diameter: row.diameter / 1000, digest: value, motorType: row.type === 'SU' ? 'single' : row.type }),
        { fetchSpec: bundledOnlyFetchSpec, exMotors: [] })).motor!;
        expect(loaded.meta.motorId).toBe(row.motorId);
        expect(toOrkMotor(loaded, undefined, noLibrary).digest).toBe(value);
      }
    }
  });

  it('drops a digest owned by a different designation of the same maker', async () => {
    let pair;
    for (const row of MOTOR_DB.filter(m => m.type === 'SU')) {
      if (matchDbMotor(row.designation, row.diameter, undefined, row.manufacturerAbbrev)?.motor.motorId !== row.motorId) continue;
      const own = await bundledSimFiles(row.motorId);
      if (!own.length) continue;
      for (const other of MOTOR_DB.filter(m => m.manufacturerAbbrev === row.manufacturerAbbrev && m.designation !== row.designation)) {
        const digest = (await bundledSimFiles(other.motorId)).flatMap(f => f.digests ?? [])
          .find(d => !pickDigestFile(own, d, row));
        if (digest) { pair = { row, digest }; break; }
      }
      if (pair) break;
    }
    expect(pair).toBeDefined();
    const { row, digest } = pair!;
    const loaded = (await matchImportedMotor(ref({ manufacturer: row.manufacturerAbbrev, designation: row.designation,
      diameter: row.diameter / 1000, motorType: 'single', digest }), { fetchSpec: bundledOnlyFetchSpec, exMotors: [] })).motor!;
    expect(loaded.meta.motorId).toBe(row.motorId);
    expect(loaded.meta.orkType).toBeUndefined();
    const saved = toOrkMotor(loaded, undefined, noLibrary);
    expect(saved.digest).toBeUndefined();
    expect(saved.type).toBe('single');
  });

  it('keeps the ID-based digest fallback when the loaded motor has no bundled files', async () => {
    const row = { ...MOTOR_DB[0]!, motorId: 'no-bundled-files' };
    expect(await bundledSimFiles(row.motorId)).toEqual([]);
    const source = ref({ manufacturer: '', designation: row.designation, digest: 'unverifiable-file-digest' });
    const loaded = (await matchImportedMotor(source, { findDb: () => row, exMotors: [],
      fetchSpec: async () => ({ ...motor().spec, times: [0, 1], thrusts: [0, 1], masses: [0.1, 0.05], cgX: 0.035 }) })).motor!;
    expect(toOrkMotor(loaded, undefined, noLibrary).digest).toBe(source.digest);
  });

  it('drops unconfirmed legacy identity even when its original maker still matches', () => {
    const saved = toOrkMotor(motor({ meta: { orkManufacturer: 'Estes Industries', orkType: 'reload', orkDigest: 'legacy-digest' } }),
      undefined, noLibrary);
    expect(saved).toMatchObject({ manufacturer: 'Estes', type: 'single' });
    expect(saved).not.toHaveProperty('digest');
  });

  it('drops a substituted legacy motor digest and file type without changing the loaded spec', async () => {
    const row = MOTOR_DB.find(m => m.type === 'SU')!;
    const other = MOTOR_DB.find(m => m.motorId !== row.motorId && m.manufacturerAbbrev === row.manufacturerAbbrev)!;
    const digest = (await bundledSimFiles(row.motorId)).flatMap(f => f.digests ?? [])[0]!;
    expect(digest).toBeDefined();
    const loaded = motor({ spec: { designation: other.designation },
      meta: { motorId: other.motorId, manufacturer: other.manufacturerAbbrev,
        type: 'SU', orkManufacturer: row.manufacturerAbbrev, orkType: 'reload', orkDigest: digest } });
    const spec = loaded.spec;
    const saved = toOrkMotor(loaded, undefined, noLibrary);
    expect(saved).toMatchObject({ designation: spec.designation, manufacturer: other.manufacturerAbbrev, type: 'single' });
    expect(saved).not.toHaveProperty('digest');
    expect(loaded.spec).toBe(spec);
    expect(loaded.meta.orkMotorId).toBeUndefined();
  });

  it('drops an unconfirmed legacy EX file type even when its real maker matches', () => {
    const saved = toOrkMotor(exMotor({ orkManufacturer: 'Acme', orkType: 'reload', orkDigest: 'legacy-ex-digest' }),
      undefined, library);
    expect(saved.manufacturer).toBe('Acme');
    expect(saved).not.toHaveProperty('type');
    expect(saved).not.toHaveProperty('digest');
  });

  it.each(['unknown', 'custom', 'Unknown', 'CUSTOM', ' custom '])('the XML writer omits sentinel maker %j without losing the reference digest', manufacturer => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const xml = exportOrk({ name: 'Sentinel maker', tree, motors: { [mount]: {
      ...ref({ manufacturer }), type: 'single', digest: 'unchanged-digest',
    } } });
    expect(xml).not.toContain('<manufacturer>');
    expect(Object.values(importOrk(xml).motors)[0]).toMatchObject({ manufacturer: 'unknown', digest: 'unchanged-digest' });
  });

  it('does not trust legacy session identity after its original maker was removed or changed', () => {
    expect(toOrkMotor(motor({ meta: { orkManufacturer: 'Old maker', orkType: 'reload', orkDigest: 'old-digest' } }),
      undefined, noLibrary)).toMatchObject({ manufacturer: 'Estes', type: 'single' });
    expect(toOrkMotor(motor({ meta: { orkDigest: 'old-digest' } }), undefined, noLibrary)).not.toHaveProperty('digest');
  });

  it('an EX replacement omits an unverified type', () => {
    const mm = exMotor(fileMotorIdentity(ref({ designation: 'X99', manufacturer: 'Loki', motorType: 'single', digest: 'old-digest' })));
    expect(toOrkMotor(mm, undefined, library)).toMatchObject({ manufacturer: 'Acme' });
    expect(toOrkMotor(mm, undefined, library)).not.toHaveProperty('type');
    expect(toOrkMotor(mm, undefined, library)).not.toHaveProperty('digest');
  });

  it('E2-1 omits the browser placeholder type for a picked Cesaroni reload EX motor', () => {
    const ex = parseEng('I300T 38 200 6 0.1 0.2 Cesaroni\n0 0\n0.5 300\n1 0\n')[0]!;
    const row = exToDbEntry(ex);
    const mm = motor({ spec: exToMotorSpec(ex, 6), meta: { manufacturer: 'EX', type: row.type,
      motorId: row.motorId, exMotorId: ex.motorId } });
    const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
    const saved = toOrkMotor(mm, undefined, () => [ex]);
    expect(saved).not.toHaveProperty('type');
    const xml = exportOrk({ name: 'Picked EX', tree, motors: { [mount]: saved } });
    expect(xml).not.toContain('<type>');
    expect(xml).not.toContain('<digest>');
    expect(Object.values(importOrk(xml).motors)[0]).toMatchObject({ designation: 'I300T', manufacturer: 'Cesaroni' });
  });

  it('keeps the file type for its single matching imported EX motor without a digest', async () => {
    const ex = parseEng('I300T 38 200 6 0.1 0.2 Cesaroni\n0 0\n0.5 300\n1 0\n')[0]!;
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const source = ref({ designation: 'I300T', manufacturer: 'Cesaroni', diameter: 0.038,
      length: 0.2, motorType: 'reload', digest: 'desktop-file-digest' });
    const loaded = (await matchImportedMotor(source, { catalogue: [], exMotors: [ex] })).motor!;
    expect(loaded.meta).toMatchObject({ manufacturer: 'EX', type: 'SU', orkType: 'reload' });
    const saved = toOrkMotor(loaded, undefined, () => [ex]);
    const xml = exportOrk({ name: 'Unchanged imported EX motor', tree, motors: { [mount]: saved } });
    expect(Object.values(importOrk(xml).motors)[0]).toMatchObject({
      designation: 'I300T', manufacturer: 'Cesaroni', motorType: 'reload',
    });
    expect(saved).not.toHaveProperty('digest');
    expect(xml).not.toContain('<digest>');

    const reopened = (await matchImportedMotor(Object.values(importOrk(xml).motors)[0]!,
      { catalogue: [], exMotors: [] })).motor!;
    expect(reopened).toBeDefined();
    const secondXml = exportOrk({ name: 'Second EX save', tree,
      motors: { [mount]: toOrkMotor(reopened, undefined, noLibrary) } });
    expect(Object.values(importOrk(secondXml).motors)[0]!.motorType).toBe('reload');
    expect(secondXml).not.toContain('<digest>');

    // A same-maker replacement retains stale source fields but owns another ID.
    const replacement = { ...loaded, spec: { ...loaded.spec, designation: 'I400T' },
      meta: { ...loaded.meta, motorId: 'ex:cesaroni-i400t' } };
    expect(toOrkMotor(replacement, undefined, () => [ex])).not.toHaveProperty('type');
    const otherMaker = { ...loaded, spec: { ...loaded.spec, exDefinition: { ...ex, realManufacturer: 'Loki' } } };
    expect(toOrkMotor(otherMaker, undefined, () => [ex])).toMatchObject({ manufacturer: 'Loki' });
    expect(toOrkMotor(otherMaker, undefined, () => [ex])).not.toHaveProperty('type');
  });

  it('omits a legacy EX type without a bound ID even when its recorded real maker still matches', () => {
    const mm = exMotor({ type: 'SU', exMotorId: 'ex:loki-x99', orkManufacturer: 'Loki Research', orkType: 'reload', orkDigest: 'legacy-digest' });
    expect(toOrkMotor(mm, undefined, library)).toMatchObject({ manufacturer: 'Loki' });
    expect(toOrkMotor(mm, undefined, library)).not.toHaveProperty('type');
    expect(toOrkMotor(mm, undefined, library)).not.toHaveProperty('digest');
    expect(toOrkMotor({ ...mm, meta: { ...mm.meta, orkMotorId: '' } }, undefined, library).type).toBeUndefined();
  });

  it('keeps an embedded EX type without a named maker, but rejects another embedded motor', async () => {
    const ex = parseEng('X99 38 200 6 0.1 0.2 EX\n0 0\n0.5 300\n1 0\n')[0]!;
    const source = ref({ designation: 'X99', manufacturer: 'unknown', diameter: 0.038,
      motorType: 'reload', exMotorId: ex.motorId, exDefinition: ex });
    const loaded = (await matchImportedMotor(source)).motor!;
    expect(toOrkMotor(loaded, undefined, noLibrary).type).toBe('reload');
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const xml = exportOrk({ name: 'Makerless embedded EX', tree,
      motors: { [mount]: toOrkMotor(loaded, undefined, noLibrary) } });
    const reopened = (await matchImportedMotor(Object.values(importOrk(xml).motors)[0]!)).motor!;
    expect(toOrkMotor(reopened, undefined, noLibrary).type).toBe('reload');
    const wrong = (await matchImportedMotor({ ...source, designation: 'Different motor' })).motor!;
    expect(toOrkMotor(wrong, undefined, noLibrary).type).toBeUndefined();
  });

  it('checks the maker even when a stale record still carries the original maker', () => {
    const mm = motor({ meta: { ...fileMotorIdentity(ref({ designation: 'C6', manufacturer: 'Another maker',
      motorType: 'reload', digest: 'old-digest' })), type: undefined } });
    const saved = toOrkMotor(mm, undefined, noLibrary);
    expect(saved.manufacturer).toBe('Estes');
    expect(saved).not.toHaveProperty('digest');
    expect(saved).not.toHaveProperty('type');
  });

  it('maps the catalogue’s type to desktop’s names, and leaves out a type it does not know', () => {
    const typeOf = (type: string | undefined) => toOrkMotor(motor({ meta: { type } }), undefined, noLibrary).type;
    expect([typeOf('SU'), typeOf('reload'), typeOf('hybrid')]).toEqual(['single', 'reload', 'hybrid']);
    expect(typeOf('plugged-something')).toBeUndefined();
    expect(typeOf(undefined)).toBeUndefined();
  });

  it('carries the weighed pad mass only when it is a positive number', () => {
    expect(toOrkMotor(motor({ padMassKg: 0.25 }), undefined, noLibrary).padMassKg).toBe(0.25);
    expect(toOrkMotor(motor({ padMassKg: 0 }), undefined, noLibrary)).not.toHaveProperty('padMassKg');
  });
});

describe('toOrkMotor — the Auto delay', () => {
  const auto = motor({ meta: { autoDelay: true } });

  it('writes an Auto mount at the delay it flew, and says it flew it', () => {
    expect(toOrkMotor(auto, 7, noLibrary)).toMatchObject({ delay: 7, autoDelay: true, autoDelayFrom: 'flown' });
  });

  it('with no flight keeps the provisional delay, and says it is provisional', () => {
    expect(toOrkMotor(auto, undefined, noLibrary))
      .toMatchObject({ delay: 5, autoDelay: true, autoDelayFrom: 'provisional' });
  });

  it.each(['never', 'burnout'] as const)('explains an unlit Auto mount without asking for another launch (%s)', event => {
    const tree = defaultTree(), mountId = motorMounts(tree)[0]!.id!;
    const saved = toOrkMotor({ ...auto, ignition: { event, delay: 0 } }, undefined, noLibrary, false, { tree, mountId });
    expect(saved).toMatchObject({ autoDelay: true, autoDelayFrom: 'unlit', delay: 5 });
    expect(autoDelaySaveNote(saved, '.ork')).toContain('This mount does not ignite with the current loadout');
  });

  it('writes a whole-second adjustable Auto placeholder and preserves an explicit or legacy flown delay', () => {
    const mm = motor({ spec: { designation: 'HP-H182R', ejectionDelay: 8.7 },
      meta: { autoDelay: true, manufacturer: 'AeroTech', motorId: 'export-adjustable-fixture', delayPolicyMotor: {
        designation: 'HP-H182R', manufacturerAbbrev: 'AeroTech', motorId: 'export-adjustable-fixture',
        type: 'SU', diameter: 29, delays: '6,14', delayAdjustable: true,
      } } });
    expect(toOrkMotor(mm, undefined, noLibrary)).toMatchObject({ delay: 9, autoDelayFrom: 'provisional' });
    expect(toOrkMotor(mm, 8.7, noLibrary)).toMatchObject({ delay: 8.7, autoDelayFrom: 'flown' });
    mm.meta.autoDelay = false;
    expect(toOrkMotor(mm, undefined, noLibrary).delay).toBe(8.7);
  });

  it('exports an old Auto selection for a checked plugged-only motor as plugged', () => {
    const mm = motor({ spec: { designation: 'HP-I65W', ejectionDelay: 7 },
      meta: { autoDelay: true, manufacturer: 'AeroTech', motorId: 'export-plugged-fixture', delayPolicyMotor: {
        designation: 'HP-I65W', manufacturerAbbrev: 'AeroTech', motorId: 'export-plugged-fixture', type: 'SU', delays: 'P',
      } } });
    const exported = toOrkMotor(mm, undefined, noLibrary);
    expect(exported.delay).toBe(Infinity);
    expect(exported).not.toHaveProperty('autoDelay');
  });

  it('a typed delay ignores any flown figure and carries no Auto flags', () => {
    const fixed = toOrkMotor(motor(), 7, noLibrary);
    expect(fixed.delay).toBe(5);
    expect(fixed).not.toHaveProperty('autoDelay');
    expect(fixed).not.toHaveProperty('autoDelayFrom');
  });

  it('a plugged motor stays plugged', () => {
    expect(toOrkMotor(motor({ spec: { ejectionDelay: Infinity } }), undefined, noLibrary).delay).toBe(Infinity);
  });
});

describe('orkMotorSet', () => {
  it('Dec21:S1a-g3 keeps the AeroTech maker on a weighed Quest Q-Jet', async () => {
    const tree = defaultTree();
    const mountId = motorMounts(tree)[0]!.id!;
    const row = labelMotor('D22W', 'Quest');
    const fileMotor = ref({ designation: row.designation, manufacturer: 'AeroTech',
      diameter: row.diameter / 1000, length: row.length / 1000 });
    const { motor: loaded } = await matchImportedMotor(fileMotor, { catalogue: [row],
      fetchSpec: async (_row, ejectionDelay) => ({ ...testMotor(false, ejectionDelay).spec, designation: row.designation,
        diameter: fileMotor.diameter, length: fileMotor.length, ejectionDelay }) });
    expect(loaded?.meta.manufacturer).toBe('Quest');
    const records = { [mountId]: { ...loaded!, padMassKg: 0.5 } };
    expect(orkMotorSet({ records, tree, configKey: '', exLibrary: noLibrary, first: 'records' })[mountId])
      .toMatchObject({ manufacturer: 'AeroTech', padMassKg: 0.5 });
  });
  it('reads each Auto mount’s flown delay from its own configuration', () => {
    const { tree, core } = podTree();
    const records = { [core]: motor({ meta: { autoDelay: true } }) };
    const flown = { A: { [core]: 7 }, B: { [core]: 9 } };
    const delayIn = (configKey: string) =>
      orkMotorSet({ records, tree, flown, configKey, exLibrary: noLibrary, first: 'refs' })[core]!.delay;
    expect([delayIn('A'), delayIn('B')]).toEqual([7, 9]);
    // No entry for the configuration: the provisional delay. A file-sourced id
    // that names something every object inherits finds nothing either.
    expect([delayIn(''), delayIn('constructor'), delayIn('__proto__')]).toEqual([5, 5, 5]);
    // Even where what it inherits has a number under the mount's id: read
    // through the prototype, "constructor" is Object, whose `length` is 1.
    const lengthTree = structuredClone(tree);
    motorMounts(lengthTree)[0]!.id = 'length';
    const inherited = orkMotorSet({
      records: { length: motor({ meta: { autoDelay: true } }) }, tree: lengthTree, flown: {}, configKey: 'constructor',
      exLibrary: noLibrary, first: 'refs',
    });
    expect(inherited.length!.delay).toBe(5);
  });

  it('takes no flown figure that is not a delay', () => {
    const { tree, core } = podTree();
    const records = { [core]: motor({ meta: { autoDelay: true } }) };
    for (const bad of ['7', -1, NaN, Infinity, null]) {
      const flown = { '': { [core]: bad } } as unknown as Record<string, Record<string, number>>;
      const out = orkMotorSet({ records, tree, flown, configKey: '', exLibrary: noLibrary, first: 'records' });
      expect(out[core]!.delay, String(bad)).toBe(5);
    }
  });

  // The rank decides these, whichever order a caller hands the set in.
  for (const first of ['records', 'refs'] as const) {
    it(`J4 S1a-g1 keeps pad mass on the primary and omits deleted mount records (${first} first)`, () => {
      const { tree, core } = podTree();
      const out = orkMotorSet({
        records: {
          'pod-mmt': motor({ padMassKg: 0.3 }), [core]: motor({ padMassKg: 0.25 }),
          // A record for a mount the tree no longer has can neither win nor keep one.
          gone: motor({ padMassKg: 0.4 }),
        },
        tree, configKey: '', exLibrary: noLibrary, first,
      });
      expect(out[core]!.padMassKg).toBe(0.25);
      expect(out['pod-mmt']).not.toHaveProperty('padMassKg');
      expect(out.gone).toBeUndefined();
    });

    it(`writes a reference only on a mount the tree has, with nothing loaded on it (${first} first)`, () => {
      const { tree, core } = podTree();
      const out = orkMotorSet({
        records: { [core]: motor() },
        refs: { [core]: ref({ designation: 'LOSES' }), 'pod-mmt': ref(), gone: ref({ designation: 'GONE' }) },
        tree, configKey: '', exLibrary: noLibrary, first,
      });
      expect(Object.fromEntries(Object.entries(out).map(([id, m]) => [id, m.designation])))
        .toEqual({ [core]: 'C6', 'pod-mmt': 'ZQ9999X' });
    });

    it(`keeps a reference’s pad mass when the reference is the primary (${first} first)`, () => {
      const { tree, core } = podTree();
      const out = orkMotorSet({
        records: { 'pod-mmt': motor({ padMassKg: 0.3 }) },
        refs: { [core]: ref({ padMassKg: 0.5 }) },
        tree, configKey: '', exLibrary: noLibrary, first,
      });
      expect(out[core]!.padMassKg).toBe(0.5);
      expect(out['pod-mmt']).not.toHaveProperty('padMassKg');
    });
  }
});

/**
 * TWO MOUNTS IN THE SAME STAGE AND RANK (verifier's review of audit 2026-09-30,
 * item 23). primaryMountOf ranks a tie by the order it is handed, so whether a
 * set's loaded motors or its references come first decides which mount keeps
 * the weighed pad mass. App's two writers always built their sets in different
 * orders, and the first copy of this module wrote both loaded motors first: a
 * stored configuration whose pad mass the file put on a reference it named first
 * was saved without it.
 */
describe('orkMotorSet — a tie for the pad mass', () => {
  it('references first (a stored configuration): the reference keeps it', () => {
    const { tree, starter } = tieTree();
    const out = orkMotorSet({
      records: { 'mmt-b': motor() }, refs: { [starter]: ref({ padMassKg: 0.5 }) },
      tree, configKey: 'X', exLibrary: noLibrary, first: 'refs',
    });
    expect(out[starter]!.padMassKg).toBe(0.5);
    expect(out['mmt-b']).not.toHaveProperty('padMassKg');
  });

  it('references first: a mount with both writes its loaded motor, in its reference’s place', () => {
    const { tree, starter } = tieTree();
    const out = orkMotorSet({
      records: { 'mmt-b': motor({ padMassKg: 0.42 }) },
      refs: { 'mmt-b': ref({ designation: 'LOSES' }), [starter]: ref({ padMassKg: 0.5 }) },
      tree, configKey: 'X', exLibrary: noLibrary, first: 'refs',
    });
    expect(out['mmt-b']).toMatchObject({ designation: 'C6', padMassKg: 0.42 });
    expect(out[starter]).not.toHaveProperty('padMassKg');
  });

  it('loaded motors first (the working set): the loaded motor keeps it, where its card shows the field', () => {
    const { tree, starter } = tieTree();
    const out = orkMotorSet({
      records: { 'mmt-b': motor({ padMassKg: 0.42 }) }, refs: { [starter]: ref() },
      tree, configKey: '', exLibrary: noLibrary, first: 'records',
    });
    expect(out['mmt-b']!.padMassKg).toBe(0.42);
    expect(out[starter]).not.toHaveProperty('padMassKg');
  });

  // The file's pad mass on the reference it named first, the loaded motor
  // beside it carrying none: what importApply leaves when the file's first
  // mount could not be loaded. The import note promises it saves unchanged.
  for (const first of ['records', 'refs'] as const) {
    it(`a tied mount's pad mass is kept when the primary carries none (${first} first)`, () => {
      const { tree, starter } = tieTree();
      const out = orkMotorSet({
        records: { 'mmt-b': motor() }, refs: { [starter]: ref({ padMassKg: 0.5 }) },
        tree, configKey: '', exLibrary: noLibrary, first,
      });
      expect(out[starter]!.padMassKg).toBe(0.5);
      expect(out['mmt-b']).not.toHaveProperty('padMassKg');
      // The same with the file's motor loaded later, which adopts the value
      // on its own record, behind the other mount's.
      const loaded = orkMotorSet({
        records: { 'mmt-b': motor(), [starter]: motor({ padMassKg: 0.5 }) },
        tree, configKey: '', exLibrary: noLibrary, first,
      });
      expect(loaded[starter]!.padMassKg).toBe(0.5);
      expect(loaded['mmt-b']).not.toHaveProperty('padMassKg');
    });
  }

  // The value behind the tied mount, then a pad mass typed on the primary's
  // card and cleared: the typed value superseded the file's, so the clear
  // must not bring the file's back on the next Save (typedPadMass).
  it('a pad mass typed on the primary, then cleared, does not bring back a tied mount’s', () => {
    const { tree, starter } = tieTree();
    const save = (records: Record<string, MountMotor>) =>
      orkMotorSet({ records, tree, configKey: '', exLibrary: noLibrary, first: 'records' });
    const opened = { 'mmt-b': motor(), [starter]: motor({ padMassKg: 0.5 }) };
    expect(save(opened)[starter]!.padMassKg).toBe(0.5);
    const typed = typedPadMass(tree, 'mmt-b', 0.7, 'set')(opened);
    expect(typed['mmt-b']).toMatchObject({ padMassKg: 0.7, padMassWeighedWith: 'set' });
    expect(typed[starter]).not.toHaveProperty('padMassKg');
    expect(save(typed)['mmt-b']!.padMassKg).toBe(0.7);
    const cleared = typedPadMass(tree, 'mmt-b', null, 'set')(typed);
    for (const m of Object.values(save(cleared))) expect(m).not.toHaveProperty('padMassKg');
    // A clear on its own supersedes it too.
    for (const m of Object.values(save(typedPadMass(tree, 'mmt-b', null, 'set')(opened)))) {
      expect(m).not.toHaveProperty('padMassKg');
    }
  });

  it('a pad mass typed on the primary leaves a mount ranked below it alone', () => {
    const { tree, core } = podTree();
    const typed = typedPadMass(tree, core, 1.2, 'set')({ [core]: motor(), 'pod-mmt': motor({ padMassKg: 0.3 }) });
    expect(typed[core]!.padMassKg).toBe(1.2);
    expect(typed['pod-mmt']!.padMassKg).toBe(0.3);
  });

  it('never takes a pad mass from a mount ranked below the primary', () => {
    // A pod set's mount under a core mount carrying none: not a tie.
    const { tree, core } = podTree();
    for (const first of ['records', 'refs'] as const) {
      const out = orkMotorSet({
        records: { [core]: motor() }, refs: { 'pod-mmt': ref({ padMassKg: 0.3 }) },
        tree, configKey: '', exLibrary: noLibrary, first,
      });
      expect(out[core]).not.toHaveProperty('padMassKg');
      expect(out['pod-mmt']).not.toHaveProperty('padMassKg');
    }
  });
});

it('motor label migration preserves .ork, .rkt and .CDX1 export bytes', () => {
  const entry = MOTOR_DB.find(m => m.designation === 'F67C')!;
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const mm = motor({ spec: { designation: entry.designation, ejectionDelay: 9 },
    meta: { motorId: entry.motorId, manufacturer: entry.manufacturerAbbrev } });
  mm.label = 'F67-9';
  mm.meta.label = 'F67-9';
  const before = { [mount]: mm };
  const after = restoreMotorLabels(before);
  expect(after[mount]!.label).toBe('F67-9C');
  const oldMotor = toOrkMotor(mm, undefined, noLibrary);
  const newMotor = toOrkMotor(after[mount]!, undefined, noLibrary);
  expect(newMotor).toEqual(oldMotor);
  const uuid = vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000000');
  try {
    for (const writer of [exportOrk, exportRkt, exportCdx1]) {
      const args = { name: 'Labels', tree, engineExport: true };
      expect(writer({ ...args, motors: { [mount]: newMotor } })).toBe(writer({ ...args, motors: { [mount]: oldMotor } }));
    }
  } finally { uuid.mockRestore(); }
});
