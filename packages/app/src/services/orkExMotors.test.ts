// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OrkRocket, resetEngine, type ComponentNode, type MotorSpec, type RocketTree } from '@online-openrocket/engine';
import { defaultTree, engineTree, motorMounts, normalizeTree } from '../tree/treeModel.js';
import { exToMotorSpec, addExMotors, deleteExMotor, exToDbEntry, getExMotor, loadExMotors, parseEng, parseRse, restoreExMotors, type ExMotor } from './exMotors.js';
import { archiveExMotors, MAX_EMBEDDED_EX_MOTORS, MAX_EX_ARCHIVE_BYTES, validArchivedExMotor } from './exMotorArchive.js';
import { MAX_EX_MOTOR_SAMPLES, MAX_EX_TEXT_LENGTH } from './exMotorLimits.js';
import { exportOrk, importOrk, type OrkExportMotor } from './orkFile.js';
import { matchImportedMotor, refToExportMotor } from './motorMatch.js';
import { toOrkMotor } from './orkExportMotors.js';
import { fetchMotorSpec, type RepairedMotorSpec } from './thrustcurve.js';
import { decodeShareFragment, encodeShareFragment } from './shareLink.js';
import { autosaveToOrk } from './autosaveBackup.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { escapeXml } from './xmlUtil.js';
import { currentXmlParser, parseXml, setXmlParser } from './xmlParse.js';
import { jsXmlParser } from './xmlParseJs.js';
import { resolveImportMotors } from './importApply.js';

const synthetic = (): ExMotor => ({
  motorId: 'ex:test-c6', designation: 'C6', realManufacturer: 'Test & Maker',
  diameter: 18, length: 70, delays: '3,5,P', totalWeightG: 24, propWeightG: 10,
  samples: [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 12 }, { time: 0.5, thrust: 6 }, { time: 1.2, thrust: 0 }],
  sampleMassesKg: [0.024, 0.022, 0.018, 0.014], exitDiameterM: 0.005,
  source: 'rse', addedAt: 123,
});
const ref = (m = synthetic(), delay = 5): OrkExportMotor => ({
  exMotorId: m.motorId, designation: m.designation, manufacturer: m.realManufacturer,
  diameter: m.diameter / 1000, length: m.length / 1000, delay,
});
function saved(m = synthetic(), crossSection?: 'rounded' | 'airfoil') {
  addExMotors([m]);
  const tree = defaultTree();
  const freeform = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      if (node.type === 'trapezoidfinset' && crossSection) Object.assign(node, {
        type: 'freeformfinset', crossSection, points: [[0, 0], [0.02, 0.04], [0.07, 0.04], [0.1, 0]],
      });
      if (node.children) freeform(node.children);
    }
  };
  freeform(tree.components);
  const mount = motorMounts(tree)[0]!.id!;
  return { tree, mount, xml: exportOrk({ name: 'EX archive', tree, motors: { [mount]: ref(m) } }) };
}
const payload = (xml: string, data: unknown) => xml.replace(
  /<mmrexmotors version="1">[^]*?<\/mmrexmotors>/,
  `<mmrexmotors version="1">${escapeXml(JSON.stringify(data))}</mmrexmotors>`);
beforeEach(() => localStorage.clear());
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('EX design archives', () => {
  it('S13a-10-3 keeps the captured CG when it differs from the source midpoint', async () => {
    const source = { ...synthetic(), length: 200 };
    const { xml } = saved(source);
    const { ejectionDelay: _delay, ...snapshot } = exToMotorSpec(source, 5);
    localStorage.clear();
    const opened = importOrk(payload(xml, [{ ...source, flightSnapshot: { ...snapshot, cgX: 0.07 } }]));
    const { motor } = await matchImportedMotor(Object.values(opened.motors)[0]!);
    expect(motor?.spec.length).toBeCloseTo(0.2, 12);
    expect(motor?.spec.cgX).toBeCloseTo(0.07, 12);
  });

  it('leaves a refused embedded reference empty with the existing missing-definition note', async () => {
    const motor = synthetic();
    const { xml } = saved(motor);
    const good = { ...motor, motorId: 'ex:good' };
    const imported = importOrk(payload(xml, [{ ...motor, diameter: 0 }, good]));
    expect(imported.embeddedExMotors?.map(m => m.motorId)).toEqual([good.motorId]);
    expect(getExMotor(motor.motorId)).toEqual(motor);
    const result = await matchImportedMotor(Object.values(imported.motors)[0]!);
    expect(result.motor).toBeUndefined();
    expect(result.note).toContain('embedded definition is missing or refused');
  });

  it.each(['eng', 'rse'] as const)('clean-library %s save/open preserves every motor input and a real flight', async source => {
    const m = synthetic();
    if (source === 'eng') { m.source = 'eng'; delete m.sampleMassesKg; delete m.exitDiameterM; }
    const { tree, mount, xml } = saved(m, source === 'eng' ? 'rounded' : 'airfoil');
    const before = await fetchMotorSpec(exToDbEntry(m), 5);
    localStorage.clear();
    const opened = importOrk(xml);
    expect(loadExMotors()).toEqual([]);
    expect(opened.embeddedExMotors).toEqual([m]);
    const openedRef = Object.values(opened.motors)[0]!;
    const loaded = Object.values((await resolveImportMotors(opened)).working)[0]!.motor!;
    expect(loaded.spec).toEqual(before);
    expect(loaded.meta.exMotorId).toBe(m.motorId);
    expect(loaded.meta.availableDelays).toEqual([3, 5, Infinity]);
    expect(toOrkMotor(loaded, undefined, loadExMotors).exMotorId).toBe(m.motorId);
    expect(refToExportMotor(openedRef).exMotorId).toBe(m.motorId);
    const fly = (t: RocketTree, id: string, spec: MotorSpec) => {
      resetEngine();
      const rocket = OrkRocket.buildTree(engineTree(normalizeTree(t)));
      rocket.setMotorById(id, spec);
      return rocket.simulate({ launchRodLength: 1, timeStep: 0.05, randomSeed: 1 }).summary;
    };
    const a = fly(tree, mount, before);
    const b = fly(opened.tree, openedRef.mountId!, loaded.spec);
    expect(a.maxAltitude).toBeGreaterThan(0);
    // Same kernel/process, tolerating geometry's six-significant-digit XML formatting.
    expect(b.maxAltitude).toBeCloseTo(a.maxAltitude, 4);
    expect(b.maxVelocity).toBeCloseTo(a.maxVelocity, 4);
  }, 30_000);

  it('keeps a different same-id/name curve, remaps mounts, and reuses identical data regardless of id/date/source/property order', async () => {
    const m = synthetic();
    const { xml } = saved(m);
    const twin = { ...m, samples: m.samples.map(s => ({ ...s, thrust: s.thrust * 2 })) };
    addExMotors([twin]);
    const opened = importOrk(xml);
    expect(loadExMotors()).toHaveLength(1);
    const ids = restoreExMotors(opened.embeddedExMotors!, opened.notes);
    expect(loadExMotors()).toHaveLength(2);
    expect(getExMotor(m.motorId)).toEqual(twin);
    const openedRef = Object.values(opened.motors)[0]!;
    expect(ids.get(openedRef.exMotorId!)).toBe(`${m.motorId}~2`);
    expect(openedRef.exMotorMissing).toBeUndefined();
    expect(Object.values(opened.configs[0]!.motors)[0]!.exMotorMissing).toBeUndefined();
    expect((await matchImportedMotor(openedRef)).motor!.spec.thrusts).toEqual(m.samples.map(s => s.thrust));
    expect(opened.notes.join(' ')).toContain('both were kept');
    importOrk(xml);
    expect(loadExMotors()).toHaveLength(2);
    localStorage.clear();
    const same = { ...m, motorId: 'ex:elsewhere', addedAt: 999, source: 'eng' as const,
      samples: m.samples.map(s => ({ thrust: s.thrust, time: s.time })) };
    addExMotors([same]);
    expect(restoreExMotors(importOrk(xml).embeddedExMotors!, []).get(m.motorId)).toBe(same.motorId);
    expect(loadExMotors()).toEqual([same]);
  });

  it('includes used motors once across configurations, omits unused library entries, and preserves plugged delays', async () => {
    const { tree, mount } = saved();
    const b = { ...synthetic(), motorId: 'ex:second', delays: 'P', designation: 'D12' };
    addExMotors([b, { ...b, motorId: 'ex:unused', designation: 'unused' }]);
    const xml = exportOrk({ name: 'configs', tree, configs: [
      { id: 'a', name: 'First', isDefault: true, motors: { [mount]: ref() } },
      { id: 'b', name: 'Second', isDefault: false, motors: { [mount]: ref(b, Infinity) } },
      { id: 'c', name: 'Repeat', isDefault: false, motors: { [mount]: ref() } },
    ] });
    expect(xml).not.toContain('ex:unused');
    localStorage.clear();
    const opened = importOrk(xml);
    expect(opened.embeddedExMotors).toHaveLength(2);
    expect(loadExMotors()).toEqual([]);
    const motor = (await matchImportedMotor(Object.values(opened.configs[1]!.motors)[0]!)).motor!;
    expect(motor.spec.ejectionDelay).toBe(Infinity);
    expect(motor.meta.exMotorId).toBe(b.motorId);
  });

  it('share links and the crash-recovery .ork carry the same complete curves', async () => {
    const { tree, mount, xml } = saved();
    const motor = (await matchImportedMotor(Object.values(importOrk(xml).motors)[0]!)).motor!;
    const { xml: recovery } = autosaveToOrk({ tree, mountMotors: { [mount]: motor }, launch: DEFAULT_CONDITIONS, savedAt: 1 });
    const linked = await decodeShareFragment(await encodeShareFragment(xml));
    for (const file of [recovery, linked]) {
      localStorage.clear();
      const opened = importOrk(file);
      expect(opened.embeddedExMotors).toEqual([synthetic()]);
      expect(loadExMotors()).toEqual([]);
      expect((await matchImportedMotor(Object.values(opened.motors)[0]!)).motor!.spec).toEqual(motor.spec);
    }
  });

  it('places the plain-text extension under rocket, retaining native desktop references', () => {
    const { xml } = saved();
    const doc = parseXml(xml.replace(/^<\?xml[^?]*\?>/, ''), 'test XML');
    expect(doc.querySelectorAll('openrocket > rocket > mmrexmotors')).toHaveLength(1);
    expect(doc.querySelector('mmrexmotors')!.children).toHaveLength(0);
    expect(doc.querySelector('motor > manufacturer')!.textContent).toBe('Test & Maker');
    expect(doc.querySelector('motor > designation')!.textContent).toBe('C6');
    expect(doc.querySelector('motor > mmrexmotorid')!.textContent).toBe('ex:test-c6');
    expect(xml).not.toContain('<digest>');
  });

  it('archives the loaded curve when its library curve changes', async () => {
    const { tree, mount, xml } = saved();
    const motor = (await matchImportedMotor(Object.values(importOrk(xml).motors)[0]!)).motor!;
    addExMotors([{ ...synthetic(), samples: synthetic().samples.map(s => ({ ...s, thrust: s.thrust * 2 })) }]);
    const write = () => exportOrk({ name: 'Changed library', tree,
      motors: { [mount]: toOrkMotor(motor, undefined, loadExMotors) } });
    expect(write).not.toThrow();
    expect(importOrk(write()).embeddedExMotors).toEqual([synthetic()]);
    addExMotors([synthetic()]);
    expect(write).not.toThrow();
  });

  it('warns on failed persistence but keeps the embedded motor usable this session', async () => {
    const { xml } = saved();
    localStorage.clear();
    const storage = localStorage;
    vi.stubGlobal('localStorage', { getItem: storage.getItem.bind(storage),
      setItem: () => { throw new Error('quota'); }, get length() { return 0; } });
    const opened = importOrk(xml);
    expect(opened.notes.join(' ')).not.toContain('not saved in browser storage');
    restoreExMotors(opened.embeddedExMotors!, opened.notes);
    expect(opened.notes.join(' ')).toContain('not saved in browser storage');
    expect((await matchImportedMotor(Object.values(opened.motors)[0]!)).motor).toBeDefined();
    vi.unstubAllGlobals();
    deleteExMotor(synthetic().motorId); // also clears the in-memory unstored fallback
  });
});

describe('hostile EX archives', () => {
  it('round1 retains valid embedded motors beside a legacy coincident-only definition', () => {
    const { xml } = saved();
    const bad = { ...synthetic(), motorId: 'ex:legacy-bad', designation: 'LegacyBad',
      samples: [{ time: 0, thrust: 10 }, { time: 0, thrust: 10 }], sampleMassesKg: undefined };
    const opened = importOrk(payload(xml, [bad, synthetic()]));
    expect(opened.embeddedExMotors).toEqual([synthetic()]);
    expect(opened.notes.join(' ')).toContain('Embedded EX motor LegacyBad was not loaded: source thrust curve has fewer than two distinct thrust points');
    expect(opened.notes.join(' ')).not.toContain('Embedded EX motors were refused');
    expect(Object.values(opened.motors)[0]!.exMotorId).toBe(synthetic().motorId);
  });
  it('drops an empty EX reference with a persistent save note', async () => {
    const { xml } = saved();
    const opened = importOrk(xml.replace('<mmrexmotorid>ex:test-c6</mmrexmotorid>', '<mmrexmotorid></mmrexmotorid>'));
    const r = Object.values(opened.motors)[0]!;
    expect(r.exMotorMissing).toBe(true);
    expect((await matchImportedMotor(r)).motor).toBeUndefined();
    const again = exportOrk({ name: opened.name, tree: opened.tree, motors: { [r.mountId!]: refToExportMotor(r) } });
    expect(Object.values(importOrk(again).motors)).toEqual([]);
    expect(importOrk(again).notes.join(' ')).toContain('without this motor');
  });
  const invalid: [string, (m: ExMotor) => unknown][] = [
    ['non-object', () => null],
    ['id namespace', m => ({ ...m, motorId: '__proto__' })],
    ['id length', m => ({ ...m, motorId: `ex:${'x'.repeat(1024)}` })],
    ['designation', m => ({ ...m, designation: '' })],
    ['manufacturer', m => ({ ...m, realManufacturer: 1 })],
    ['delays', m => ({ ...m, delays: [] })],
    ['diameter', m => ({ ...m, diameter: -1, exitDiameterM: undefined })],
    ['length', m => ({ ...m, length: 0 })],
    ['loaded mass', m => ({ ...m, totalWeightG: Infinity, sampleMassesKg: undefined })],
    ['propellant mass', m => ({ ...m, propWeightG: -1, sampleMassesKg: undefined })],
    ['mass pair', m => ({ ...m, propWeightG: 25 })],
    ['date', m => ({ ...m, addedAt: Infinity })],
    ['source', m => ({ ...m, source: 'json' })],
    ['sample count lower', m => ({ ...m, samples: [m.samples[0]], sampleMassesKg: undefined })],
    ['sample count upper', m => ({ ...m, samples: Array.from({ length: MAX_EX_MOTOR_SAMPLES + 1 }, () => ({ time: 0, thrust: 0 })) , sampleMassesKg: undefined })],
    ['sample time', m => ({ ...m, samples: [{ time: NaN, thrust: 0 }, ...m.samples.slice(1)] })],
    ['sample thrust', m => ({ ...m, samples: [{ time: 0, thrust: Infinity }, ...m.samples.slice(1)] })],
    ['mass count', m => ({ ...m, sampleMassesKg: [0.024] })],
    ['mass finite', m => ({ ...m, sampleMassesKg: [0.024, NaN, 0.018, 0.014] })],
    ['mass type', m => ({ ...m, sampleMassesKg: [0.024, '0.022', 0.018, 0.014] })],
    ['mass negative', m => ({ ...m, sampleMassesKg: [0.024, -1, 0.018, 0.014] })],
    ['mass below case', m => ({ ...m, sampleMassesKg: [0.024, 0.022, 0.018, 0.001] })],
    ['mass above loaded', m => ({ ...m, sampleMassesKg: [1, 0.022, 0.018, 0.014] })],
    ['exit finite', m => ({ ...m, exitDiameterM: Infinity })],
    ['exit type', m => ({ ...m, exitDiameterM: '0.005' })],
    ['exit low', m => ({ ...m, exitDiameterM: 0.001 })],
    ['exit high', m => ({ ...m, exitDiameterM: 0.017 })],
  ];
  it.each(invalid)('refuses %s with a note and never loads an existing or catalogue twin', async (_name, damage) => {
    const { xml } = saved();
    const broken = damage(synthetic());
    if (_name.startsWith('mass ') && _name !== 'mass pair') {
      // Optional masses never invalidate usable headers and thrust (r4 ruling).
      expect(validArchivedExMotor(broken)).toBe(true);
      const opened = importOrk(payload(xml, [broken]));
      const motor = opened.embeddedExMotors![0]!;
      expect(motor.sampleMassesKg).toBeUndefined();
      expect(opened.notes.join(' ')).toMatch(/stored per-point masses.*burn-off/);
      const spec = exToMotorSpec(motor, Infinity);
      expect(spec.masses.every((m, i) => i === 0 || m <= spec.masses[i - 1]!)).toBe(true);
      const findDb = vi.fn();
      expect((await matchImportedMotor(Object.values(opened.motors)[0]!, { findDb })).motor).toBeDefined();
      expect(findDb).not.toHaveBeenCalled();
      expect(loadExMotors()).toEqual([synthetic()]);
      return;
    }
    expect(validArchivedExMotor(broken)).toBe(false);
    const sibling = { ...synthetic(), motorId: 'ex:good-sibling' };
    const opened = importOrk(payload(xml, [broken, sibling]));
    expect(opened.embeddedExMotors).toEqual([sibling]);
    expect(opened.notes.join(' ')).toContain('was not loaded:');
    expect(opened.notes.join(' ')).not.toContain('Embedded EX motors were refused');
    const findDb = vi.fn();
    expect((await matchImportedMotor(Object.values(opened.motors)[0]!, { findDb })).motor).toBeUndefined();
    expect(findDb).not.toHaveBeenCalled();
    expect(loadExMotors()).toEqual([synthetic()]);
  });

  it.each(['duplicate ids', 'motor count', 'bytes', 'version', 'repeated', 'NaN', 'missing'])(
    'refuses %s without any library write', async kind => {
      const { xml } = saved();
      let bad = xml;
      if (kind === 'duplicate ids') bad = payload(xml, [synthetic(), synthetic(), { ...synthetic(), motorId: 'ex:good-sibling' }]);
      if (kind === 'motor count') bad = payload(xml, Array.from({ length: MAX_EMBEDDED_EX_MOTORS + 1 }, (_, i) => ({ ...synthetic(), motorId: `ex:${i}` })));
      if (kind === 'bytes') bad = payload(xml, [{ ...synthetic(), designation: 'é'.repeat(MAX_EX_ARCHIVE_BYTES / 2) }]);
      if (kind === 'version') bad = xml.replace('mmrexmotors version="1"', 'mmrexmotors version="2"');
      if (kind === 'repeated') bad = xml.replace('</rocket>', '<mmrexmotors version="1">[]</mmrexmotors></rocket>');
      if (kind === 'NaN') bad = xml.replace('&quot;diameter&quot;:18', '&quot;diameter&quot;:NaN');
      if (kind === 'missing') bad = xml.replace(/<mmrexmotors[^]*?<\/mmrexmotors>/, '');
      localStorage.clear();
      const opened = importOrk(bad);
      if (kind === 'duplicate ids') {
        expect(opened.notes.join(' ')).toContain('shared library id');
        expect(opened.embeddedExMotors?.map(m => m.motorId)).toEqual(['ex:good-sibling']);
      } else if (kind !== 'missing') expect(opened.notes.join(' ')).toContain('Embedded EX motors were refused');
      expect(loadExMotors()).toEqual([]);
      expect((await matchImportedMotor(Object.values(opened.motors)[0]!)).motor).toBeUndefined();
    });

  it('saves without missing, invalid or over-budget definitions, with notes', () => {
    const notes: string[] = [];
    expect(archiveExMotors([ref()], notes).json).toBeNull();
    expect(notes.join(' ')).toContain('no valid loaded snapshot');
    // Simulate damaged persisted data, bypassing the import admission gate.
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([{ ...synthetic(), totalWeightG: -1 }]));
    expect(archiveExMotors([ref()], []).json).toBeNull();
    addExMotors([{ ...synthetic(), designation: 'x'.repeat(MAX_EX_TEXT_LENGTH + 1) }]);
    expect(archiveExMotors([ref()], notes).json).toBeNull();
    expect(notes.join(' ')).toContain('delay list is longer than 1,024 characters; saved the design without this motor');
    deleteExMotor(synthetic().motorId);
    // Dec26:S1c-g1: one name can no longer fill the disk budget; several motors with the longest curve do.
    const samples = Array.from({ length: MAX_EX_MOTOR_SAMPLES }, (_, i) => ({ time: (i + 1) / 8192, thrust: 1 }));
    const dense = ['A', 'B', 'C', 'D'].map(name => ({ ...synthetic(), motorId: `ex:${name}`, designation: name, samples }));
    const full = archiveExMotors(dense.map(m => ref(m)), notes, () => dense);
    expect([...full.ids.values()].filter(id => id === null)).toHaveLength(1);
    expect(notes.join(' ')).toContain('disk archive budget');
    const many = Array.from({ length: MAX_EMBEDDED_EX_MOTORS + 1 }, (_, i) => ({ ...synthetic(), motorId: 'ex:' + i, designation: 'C' + i }));
    addExMotors(many);
    const archive = archiveExMotors(many.map(m => ref(m)), notes);
    expect(JSON.parse(archive.json!)).toHaveLength(MAX_EMBEDDED_EX_MOTORS);
    expect([...archive.ids.values()].filter(id => id === null)).toHaveLength(1);
  });

  it('shares the sample-count cap with .eng and .rse imports', () => {
    const count = MAX_EX_MOTOR_SAMPLES + 1;
    expect(() => parseEng('C6 18 70 P 0.01 0.024 Test\n' + '0 1\n'.repeat(count))).toThrow(/100000 thrust samples/);
    expect(() => parseEng('C6 18 70 P 0.01 0.024 Test\n' + '0 1\n'.repeat(count) + 'NaN 1\n')).toThrow(/100000 thrust samples/);
    expect(() => parseEng('C6 18 70 P 0.01 0.024 Test\n' + '1 1\n'.repeat(MAX_EX_MOTOR_SAMPLES))).toThrow(/100000 thrust samples/);
    const xml = '<engine-database><engine-list><engine code="C6" dia="18" len="70" initWt="24" propWt="10"><data>'
      + '<eng-data t="0" f="1"/>'.repeat(count) + '</data></engine></engine-list></engine-database>';
    // happy-dom silently stops parsing siblings at 65536. Exercise this
    // 100001-point boundary using the production headless XML parser.
    const parser = currentXmlParser();
    setXmlParser(jsXmlParser);
    try { expect(() => parseRse(xml)).toThrow(/100000 thrust samples/); }
    finally { setXmlParser(parser); }
  });

  it('S1c-g3 counts a prepended origin against the fresh .rse import limit', () => {
    const points = Array.from({ length: MAX_EX_MOTOR_SAMPLES }, (_, i) => `<eng-data t="${i + 1}" f="1"/>`).join('');
    const xml = `<engine code="Limit" dia="18" len="70" initWt="24" propWt="10"><data>${points}</data></engine>`;
    const parser = currentXmlParser();
    setXmlParser(jsXmlParser);
    try {
      expect(() => parseRse(xml)).toThrow(/100000 thrust samples/);
      expect(parseRse(xml.replace('<eng-data t="1"', '<eng-data t="0"'))[0]!.samples).toHaveLength(MAX_EX_MOTOR_SAMPLES);
    } finally { setXmlParser(parser); }
  });

  it.each([
    ['unchanged', null],
    ['missing', 'its library definition is missing or invalid'],
    ['changed', 'its library definition changed'],
    ['current only', null],
  ] as const)('S1c-g3 round-trips the v0.227 source-boundary archive with library %s', async (state, expectedNote) => {
    // Captured with e9a75b6b's Save path. Expand the one elided sample array
    // to reproduce the original archive without storing several MiB of XML.
    const template = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__',
      'v0227-ex-sample-boundary.xml'), 'utf8');
    const samples = Array.from({ length: 100_000 }, (_, i) => ({ time: i + 1, thrust: 1 }));
    const xml = template.replace('__EX_BOUNDARY_SAMPLES__', escapeXml(JSON.stringify(samples)));
    const opened = importOrk(xml);
    const [embedded] = opened.embeddedExMotors ?? [];
    expect(embedded?.motorId).toBe('ex:test-c6');
    expect(embedded!.samples).toEqual(samples);
    expect(validArchivedExMotor(embedded)).toBe(true);
    const mountId = motorMounts(opened.tree)[0]!.id!;
    const openedRef = Object.values(opened.motors)[0]!;
    expect(openedRef.mountId).toBe(mountId);
    expect(openedRef.exMotorMissing).toBeFalsy();
    const loaded = (await matchImportedMotor(openedRef)).motor!;
    expect(loaded.meta.exMotorId).toBe('ex:test-c6');
    expect(loaded.spec.times).toEqual([0, ...samples.map(p => p.time)]);
    expect(loaded.spec.thrusts).toEqual([0, ...samples.map(p => p.thrust)]);

    restoreExMotors([embedded!], []);
    const toSave = toOrkMotor(loaded, undefined, loadExMotors);
    if (state === 'missing' || state === 'changed') deleteExMotor(embedded!.motorId);
    if (state === 'changed') restoreExMotors([{ ...embedded!, delays: 'P' }], []);
    if (state === 'current only') {
      const legacySpec = { ...toSave.exMotorSpec! } as RepairedMotorSpec;
      delete legacySpec.exDefinition;
      delete toSave.exDefinition;
      toSave.exMotorSpec = legacySpec;
    }
    const notes: string[] = [];
    const resaved = exportOrk({ name: opened.name, tree: opened.tree, notes,
      motors: { [mountId]: toSave } });
    const saveNotes = notes.join(' ');
    if (expectedNote) expect(saveNotes).toContain(`${expectedNote}; saved its captured source definition.`);
    else expect(saveNotes).not.toContain('its library definition');
    expect(saveNotes).not.toContain('the loaded curve is invalid');
    expect(saveNotes).not.toContain('no valid loaded snapshot remains');
    localStorage.clear();
    const reopened = importOrk(resaved);
    const reopenedRef = Object.values(reopened.motors)[0]!;
    expect(reopenedRef.mountId).toBe(motorMounts(reopened.tree)[0]!.id);
    expect(reopenedRef.exMotorMissing).toBeFalsy();
    const reloaded = (await matchImportedMotor(reopenedRef)).motor!;
    expect(reloaded.meta.exMotorId).toBe(loaded.meta.exMotorId);
    expect(reloaded.spec).toEqual(loaded.spec);
  }, 30_000); // Several MiB archive, opened twice: 5.2-5.6 s on CI at v0.228 against the 5 s default.
});
