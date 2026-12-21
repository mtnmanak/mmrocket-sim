import { flightNotes } from './flightNotes.js';
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import presetsJson from '../data/presets.json';
import { INITIAL_UNITS, IMPERIAL_UNITS } from '../prefs/units.js';
import { defaultTree, motorMounts } from '../tree/treeModel.js';
import { APP_VERSION } from '../version.js';
import { applyDesignNameFallback, designFileOpenFailure, MAX_DESIGN_FILE_BYTES, parseDesignFile } from './designFile.js';
import type { ImportedDesign } from './importApply.js';
import { knownIgnitionEvent } from './ignitionEvent.js';
import { diffCatalogue } from './catalogueOverlay.js';
import { findDbMotor, MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay } from './motorDb.js';
import { matchImportedMotor } from './motorMatch.js';
import { G80_EQUIVALENT, MOTOR_MATCH_POLICY } from './motorMatchPolicy.js';
import { exportOrk, importOrk, type OrkMotorRef } from './orkFile.js';
import { loadBundledPresets, loadPresets, type Preset } from './presets.js';
import { comparable, idFree } from './simulate.testSupport.js';
import { simulateDesign, SimulateDesignError } from './simulateDesign.js';
import { simulateFile, simulateImported } from './simulateFile.js';
import { decodeShareFragment, encodeShareFragment } from './shareLink.js';
import { addExMotors, deleteExMotor, exToMotorSpec, parseEng } from './exMotors.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { resetThrustcurveBackoffForTests } from './thrustcurveTraffic.js';
import { bundledOnlyFetchSpec, bundleHasCurve } from './thrustcurve.js';
import { InflatedFileTooLargeError, MAX_ZIP_MEMBER_BYTES } from './zipMember.js';

/**
 * THE HEADLESS OPEN (2026-10-01): a design file's bytes, flown as the app opens
 * and launches it, on the shipped data only. App.simulate.test.tsx holds it to
 * the mounted app; this is the door on its own — what it refuses and why, what
 * it reads (and does not), and that the two doors (bytes, and an
 * already-parsed design) are one path.
 */

// The importer, counted across a module boundary (a spy on designFile's own
// call would see nothing: an intra-module call does not go through the mock).
vi.mock('./orkFile.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./orkFile.js')>();
  return { ...real, importOrk: vi.fn(real.importOrk) };
});
vi.mock('./presets.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./presets.js')>();
  return { ...real, loadPresets: vi.fn(real.loadPresets), loadBundledPresets: vi.fn(real.loadBundledPresets) };
});

/** A fetch that fails the test if anything calls it. */
const fetchSpy = vi.fn(async () => { throw new TypeError('the network was used'); });
beforeEach(() => {
  resetThrustcurveBackoffForTests();
  localStorage.clear();
  setCatalogueOverlay(null);
  fetchSpy.mockClear();
  vi.mocked(importOrk).mockClear();
  vi.mocked(loadPresets).mockClear();
  vi.mocked(loadBundledPresets).mockClear();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => { setCatalogueOverlay(null); vi.unstubAllGlobals(); });

function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'version.json'))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}
const bytes = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(join(repoRoot(), 'packages', 'app', 'src', 'services', '__fixtures__', name)));
const buffer = (name: string): ArrayBuffer => {
  const b = bytes(name);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

describe('simulateFile flies a design file offline, on the shipped data', () => {
  it.each([false, true])('opens and flies an explicit unsold .ork delay via share link %s', async fromShareLink => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const xml = exportOrk({ name: 'Recorded delay', tree, motors: { [mount]: {
      designation: 'C6', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 4,
    } } });
    const source = fromShareLink ? await decodeShareFragment(await encodeShareFragment(xml)) : xml;
    const out = await simulateFile(new TextEncoder().encode(source), 'recorded.ork');
    expect(Object.values(out.plan.snapshot.mountMotors)[0]!.spec.ejectionDelay).toBe(4);
    expect(out.flight.flownDelayS).toBe(4);
    expect(out.flight.delayResolution.mounts[0]).toMatchObject({ mode: 'manual', flownDelay: 4, customDelay: true });
  }, 30_000);

  it.each([[-1, 7], [10, 10]])('flies RockSim E15W delay %s at %s s and explains the revised default only for every-delay', async (input, expected) => {
    const xml = new TextDecoder().decode(bytes('rocksimTestRocket1.rkt'))
      .replace(/<EngineCode>[^<]*<\/EngineCode>/g, '<EngineCode>E15W</EngineCode>')
      .replace(/<EngineMfg>[^<]*<\/EngineMfg>/g, '<EngineMfg>AeroTech</EngineMfg>')
      .replace(/<EjectionDelay>[^<]*<\/EjectionDelay>/g, `<EjectionDelay>${input}</EjectionDelay>`);
    const out = await simulateFile(new TextEncoder().encode(xml), 'recorded.rkt');
    expect(Object.values(out.plan.snapshot.mountMotors)[0]!.spec.ejectionDelay).toBe(expected);
    expect(out.flight.flownDelayS).toBe(expected);
    expect(out.importNote.text.includes('former 10 s default')).toBe(input === -1);
    if (input === -1) expect(out.importNote.text).toContain('uses 7 s, the longest verified delay sold');
  }, 30_000);

  it('opens and flies an explicit unsold .CDX1 booster delay', async () => {
    const xml = new TextDecoder().decode(bytes('Show-off.CDX1'))
      .replace(/<Booster1Engine>[^<]*<\/Booster1Engine>/, '<Booster1Engine>C6-4  (ES)</Booster1Engine>')
      .replace(/<SustainerEngine>[^<]*<\/SustainerEngine>/, '<SustainerEngine>A8-3  (ES)</SustainerEngine>')
      .replace(/<SustainerLaunchWt>[^<]*<\/SustainerLaunchWt>/, '<SustainerLaunchWt>0</SustainerLaunchWt>')
      .replace(/<\/Simulation>\s*<Simulation>[\s\S]*?<\/Simulation>/, '</Simulation>');
    const out = await simulateFile(new TextEncoder().encode(xml), 'recorded.CDX1');
    const booster = Object.entries(out.plan.snapshot.mountMotors).find(([, motor]) => motor.spec.designation === 'C6');
    expect(booster, out.importNote.text).toBeDefined();
    expect(booster![1].spec.ejectionDelay).toBe(4);
    expect(out.flight.delayResolution.mounts.find(m => m.mountId === booster![0]))
      .toMatchObject({ mode: 'manual', flownDelay: 4, customDelay: true });
  }, 30_000);
  it.each([INITIAL_UNITS, { ...IMPERIAL_UNITS, length: 'ft' }])('R12 preserves selected position-repair units through headless import (%j)', async units => {
    const imported: ImportedDesign = { name: 'Absolute', motors: {}, notes: [], tree: { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'a', length: 20 },
      { type: 'bodytube', id: 'b', length: 1, children: [
        { type: 'masscomponent', id: 'absolute', position: { method: 'absolute', offset: -1000 } },
      ] },
    ] }] } };
    const error = await simulateImported(imported, { units }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SimulateDesignError);
    expect((error as SimulateDesignError).importNote?.text).toContain(units.length === 'mm'
      ? '-1000000 mm (-39370.1 in)' : '-3280.84 ft (-1000000 mm)');
  });
  it('floors the parsed step before planning without mutating the imported launch', async () => {
    const imported = importOrk(buffer('reference.ork'));
    imported.launch = { ...imported.launch, timeStepS: 0.01 };
    const launch = imported.launch;
    vi.mocked(importOrk).mockReturnValueOnce(imported);
    const out = await simulateFile(bytes('reference.ork'), 'reference.ork', { minTimeStepS: 0.05 });
    expect(out.plan.snapshot.launch.timeStepS).toBe(0.05);
    expect(out.timeStepFloor).toEqual({ appStepS: 0.01, flownStepS: 0.05 });
    expect(out.importNote.text).not.toContain('The simulation time step setting is now 0.01 s');
    expect(imported.launch).toBe(launch);
    expect(launch.timeStepS).toBe(0.01);
  }, 60_000);

  it('S1a-b4 keeps API time limits when an MSL wind profile has no file site altitude', async () => {
    const [entry] = Object.values(unzipSync(bytes('reference.ork')));
    const xml = new TextDecoder().decode(entry).replace(/creator="[^"]*"/, 'creator="Online OpenRocket"')
      .replace('<simulations>', '<simulations><simulation><conditions><timestep>0.01</timestep><maxtime>1200</maxtime>'
        + '<windmodeltype>multilevel</windmodeltype><wind model="multilevel" altituderef="msl">'
        + '<windlevel altitude="1500" speed="2" direction="1.5707963267948966" standarddeviation="0"/>'
        + '</wind></conditions></simulation>');
    const out = await simulateFile(new TextEncoder().encode(xml), 'msl.ork', {
      minTimeStepS: 0.05, maxFlightTimeS: 300, launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: 1500 },
    });
    expect(out.plan.snapshot.launch).toMatchObject({ timeStepS: 0.05, maxFlightTimeS: 300, launchAltitudeM: 1500 });
    expect(out.plan.snapshot.launch.windLevels?.[0]?.altitude).toBe(0);
    expect(out.timeStepFloor).toEqual({ appStepS: 0.01, flownStepS: 0.05 });
    expect(out.importNote.text).toContain('flown at 300 s');
  }, 60_000);

  it('S1a-b3 flies an unkeyed motor with its captured ignition through simulateFile', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const ex = parseEng('Test 18 70 4 0.01 0.025 Home\n0 0\n0.1 10\n1 0\n')[0]!;
    const spec = exToMotorSpec(ex, 4);
    const xml = exportOrk({ name: 'Unkeyed ignition', tree, motors: { [mount]: {
      designation: ex.designation, diameter: spec.diameter, length: spec.length, delay: 4, ignitionEvent: 'launch', ignitionDelay: 1,
    } } }).replace(/<motorconfiguration\b[\s\S]*?<\/motorconfiguration>/g, '')
      .replace(/<motor configid="[^"]*">/, '<motor>')
      .replace('</motor>', '</motor><ignitionevent>never</ignitionevent>');
    const out = await simulateFile(new TextEncoder().encode(xml), 'unkeyed.ork', {
      match: async ref => ({ motor: { label: ex.designation, meta: { label: ex.designation }, spec,
        ignition: { event: knownIgnitionEvent(ref.ignitionEvent) ?? 'automatic', delay: ref.ignitionDelay ?? 0 } }, note: '' }),
    });
    expect(out.result.summary.maxAltitude).toBeGreaterThan(0);
  }, 60_000);

  it('times the importer separately from motor resolution and the flight', async () => {
    let clock = 100;
    const now = () => clock;
    const realImporter = vi.mocked(importOrk).getMockImplementation()!;
    vi.mocked(importOrk).mockImplementationOnce((...args) => {
      clock += 7;
      return realImporter(...args);
    });
    let matched = 0;
    try {
      const out = await simulateFile(bytes('reference.ork'), 'reference.ork', {
        now,
        match: (ref) => {
          clock += 11;
          matched++;
          return matchImportedMotor(ref, { catalogue: MOTOR_DB, fetchSpec: bundledOnlyFetchSpec, exMotors: [] });
        },
      });
      expect(matched).toBeGreaterThan(0);
      expect(out.timing).toEqual({ parseMs: 7, flyMs: matched * 11, totalMs: 7 + matched * 11 });
    } finally { vi.mocked(importOrk).mockImplementation(realImporter); }
  }, 60_000);

  it('N032 site note units reach the headless bytes door', async () => {
    // No motor: the normal refusal retains the completed import note.
    const error: unknown = await simulateFile(bytes('unit-site-notes.ork'), 'unit-site-notes.ork', {
      presets: [], units: { ...INITIAL_UNITS, altitude: 'km', distance: 'mi' },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SimulateDesignError);
    const failed = error as SimulateDesignError;
    expect.soft(failed.importNote?.text).toContain('accepts 0 km (0 ft) to 10 km (32808.4 ft)');
    expect.soft(failed.importNote?.text).toContain('imported as 10 km');
    expect.soft(failed.importNote?.text).toContain('8,500 mi (13,679 km) away. With the sign flipped it is 100 mi (161 km) from them.');
  });

  it.each([
    { aeroMode: 'classic', effectiveKbf: true, label: 'Rogers Modified Barrowman (Kbf)' },
    { aeroMode: 'classic', effectiveKbf: false, label: null },
    { aeroMode: 'hybrid', effectiveKbf: true, label: 'Hybrid (experimental)' },
  ] as const)('carries the $aeroMode / Kbf $effectiveKbf choice into a RASAero import note', async ({ aeroMode, effectiveKbf, label }) => {
    // No motor: the normal refusal still carries the completed import note,
    // so this tests the actual file door without simulating a flight.
    const xml = '<RASAeroDocument><RocketDesign><BodyTube><Length>20</Length><Diameter>3</Diameter></BodyTube>'
      + '<ModifiedBarrowman>False</ModifiedBarrowman></RocketDesign></RASAeroDocument>';
    const error: unknown = await simulateFile(new TextEncoder().encode(xml), 'aero.CDX1', {
      presets: [], aero: { aeroMode, effectiveKbf, autoSupersonic: false },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SimulateDesignError);
    const note = (error as SimulateDesignError).importNote?.text;
    expect(note).toBeDefined();
    if (label) expect(note).toContain(`model was ${label}.`);
    else expect(note).not.toContain('Modified Barrowman');
  });
  // A committed recovery case keeps the unit wire covered in CI (2026-10-01):
  // the local corpus is optional, and a hard-coded ft otherwise goes unseen.
  it('quotes an altitude deployment in the requested feet or metres', async () => {
    const event = '<SimulationEvent><PartSerialNo>11</PartSerialNo><Type>5</Type>'
      + '<DeployAltitude>121.92</DeployAltitude><DeplyTime>0</DeplyTime></SimulationEvent>';
    const xml = new TextDecoder().decode(bytes('TubeFins2.rkt'))
      .replace(/<(SimulationEventList|SimulationEvents)>[\s\S]*?<\/\1>/g,
        (_all, tag: string) => `<${tag}>${event}</${tag}>`);
    expect(xml).toContain(event);
    const data = new TextEncoder().encode(xml);
    const feet = await simulateFile(data, 'TubeFins2.rkt', { units: { ...INITIAL_UNITS, altitude: 'ft', distance: 'km' } });
    const metres = await simulateFile(data, 'TubeFins2.rkt', { units: { ...INITIAL_UNITS, altitude: 'm', distance: 'ft' } });
    expect(feet.importNote.text).toContain('Parachute at 400 ft (121.9 m) descending');
    expect(metres.importNote.text).toContain('Parachute at 121.92 m (400 ft) descending');
    expect(feet.importNote.text).not.toBe(metres.importNote.text);
    // Same runtime and identical inputs: this compares kernel outputs directly,
    // with no hard-coded float oracle or tolerance across different Node versions.
    expect(feet.result.summary).toEqual(metres.result.summary);
    expect(feet.result.series).toEqual(metres.result.series);
    expect(feet.result.branches?.map(branch => branch.series)).toEqual(metres.result.branches?.map(branch => branch.series));
    expect(idFree(feet.run)).toEqual(idFree(metres.run));
    console.info('N032 mixed units SI comparison', {
      series: Object.keys(feet.result.series).length, timeSamples: feet.result.series.time.length,
      maxAltitudeDeltaM: feet.result.summary.maxAltitude - metres.result.summary.maxAltitude,
      landingDistanceDeltaM: feet.run.landingDistanceM == null || metres.run.landingDistanceM == null
        ? null : feet.run.landingDistanceM - metres.run.landingDistanceM,
    });
  }, 60000);

  it.each(['reference.ork', 'rocksimTestRocket1.rkt', 'Show-off.CDX1'])('%s, without the network', async (name) => {
    const out = await simulateFile(bytes(name), name);
    expect(out.result.summary.maxAltitude).toBeGreaterThan(0);
    expect(out.appVersion).toBe(APP_VERSION);
    expect(out.importNote).toBe(out.plan.note);
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 30000);

  it('takes an ArrayBuffer as well as bytes', async () => {
    const a = await simulateFile(buffer('reference.ork'), 'reference.ork');
    expect(a.run.motor).toBe('C6');
  }, 30000);

  /**
   * A VIEW IS ITS OWN BYTES. A Node Buffer from the pool, or any `subarray`, is
   * a window onto a larger ArrayBuffer; reading `data.buffer` whole would hand
   * the importer the bytes on either side of the file as well.
   *
   * A .ork (zip), not a .rkt: the XML reader shrugs off a few stray bytes
   * around the document, so a .rkt flies the same either way and could not
   * tell the two reads apart (re-check of verify-step1 finding 8). A zip is
   * recognised by its first two bytes, so the buffer's leading filler makes the
   * wrong read fail outright — and the importer's own argument is checked too.
   */
  it('reads a Uint8Array view as the bytes it views, not the buffer behind it', async () => {
    const b = bytes('reference.ork');
    const big = new Uint8Array(b.length + 8).fill(0x55);
    big.set(b, 4);
    const view = big.subarray(4, 4 + b.length);
    expect(view.byteOffset).toBe(4);
    const viaView = await simulateFile(view, 'reference.ork');
    // The shared file door inflates before dispatch; the importer gets precisely
    // the member XML, with neither the zip wrapper nor the buffer's filler.
    const expected = Object.values(unzipSync(b))[0]!;
    const handed = vi.mocked(importOrk).mock.calls[0]![0] as Uint8Array;
    expect(handed.byteLength).toBe(expected.length);
    expect(new Uint8Array(handed)).toStrictEqual(expected);
    const whole = await simulateFile(b, 'reference.ork');
    expect(idFree(viaView.run)).toStrictEqual(idFree(whole.run));
    expect(viaView.result.summary).toStrictEqual(whole.result.summary);
  }, 60000);

  it('names a generically-named design after its file, as Open… does', async () => {
    const out = await simulateFile(bytes('Complex.Two-Stage.CDX1'), 'My_Test_Rocket.CDX1');
    expect(out.run.rocket).toBe('My Test Rocket');
    expect(out.state.tree.name).toBe('My Test Rocket');
  }, 30000);

  it('is openDesignFile + simulateImported: the same flight from bytes and from the parse', async () => {
    const fromBytes = await simulateFile(bytes('reference.ork'), 'reference.ork');
    const parsed = await parseDesignFile(buffer('reference.ork'), 'reference.ork', { presets: await loadBundledPresets() });
    applyDesignNameFallback(parsed, 'reference.ork');
    const fromParse = await simulateImported(parsed);
    expect(idFree(fromBytes.run)).toStrictEqual(idFree(fromParse.run));
    expect(fromBytes.result.summary).toStrictEqual(fromParse.result.summary);
    expect(fromBytes.importNote).toStrictEqual(fromParse.importNote);
  }, 60000);

  it('passes the open’s unmatched references through to the state it flies', async () => {
    // Show-off's sustainer motor renamed to one no catalogue has: the booster flies, the sustainer's reference is kept.
    const xml = new TextDecoder().decode(bytes('Show-off.CDX1'))
      .replace('<SustainerEngine>1/4A2  (AP)</SustainerEngine>', '<SustainerEngine>Z9999  (ZZ)</SustainerEngine>');
    const out = await simulateFile(new TextEncoder().encode(xml), 'Show-off.CDX1');
    expect(Object.values(out.state.unmatchedRefs ?? {}).map((r) => r.designation)).toContain('Z9999');
    expect(out.state.unmatchedRefs).toStrictEqual(out.plan.unmatchedRefs);
    expect(out.importNote.text).toContain('Z9999');
  }, 30000);
});

// Layered imports are plain data; keep each headless call isolated from its sibling.
function cloneParsed(parsed: ImportedDesign): ImportedDesign {
  return structuredClone(parsed);
}

describe('simulateFile reads the shipped data only', () => {
  // Dimensions change the spec's CG, every-delay reads happen in the .rkt
  // importer, and .CDX1 subtracts motor moments (2026-10-01). Cover both doors
  // while the live rows differ, so choosing bundled curves alone cannot pass.
  it.each(['reference.ork', 'TubeFins2.rkt', 'Show-off.CDX1'])('%s ignores a browser catalogue overlay', async (name) => {
    const data = name.endsWith('.rkt')
      ? new TextEncoder().encode(new TextDecoder().decode(bytes(name))
        .replace(/<EjectionDelay>[^<]*<\/EjectionDelay>/g, '<EjectionDelay>-1</EjectionDelay>'))
      : bytes(name);
    const parsed = await parseDesignFile(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer,
      name, { presets: await loadBundledPresets() });
    applyDesignNameFallback(parsed, name);
    const plain = await simulateFile(data, name);
    const fromParse = await simulateImported(cloneParsed(parsed));
    const ids = new Set(Object.values(plain.state.mountMotors).map((m) => m.meta.motorId));
    expect(ids.size).toBeGreaterThan(0);
    const overlay = diffCatalogue(MOTOR_DB, MOTOR_DB.map((m) => ids.has(m.motorId)
      ? { ...m, length: m.length + 1, delays: '1', delayAdjustable: !m.delayAdjustable } : m));
    expect(overlay.changed).toHaveLength(ids.size);
    setCatalogueOverlay({ ...overlay, baseGenerated: MOTOR_DB_DATE,
      fetchedAt: '2026-10-01T00:00:00Z', liveCount: MOTOR_DB.length, rejected: [] });
    const again = await simulateFile(data, name);
    const parsedAgain = await simulateImported(cloneParsed(parsed));
    const specs = (out: Pick<typeof plain, 'state'>) => Object.values(out.state.mountMotors).map((m) => m.spec);
    expect(specs(again)).toStrictEqual(specs(plain));
    expect(specs(parsedAgain)).toStrictEqual(specs(fromParse));
    expect(idFree(again.run)).toStrictEqual(idFree(plain.run));
    expect(comparable(parsedAgain.run)).toStrictEqual(comparable(fromParse.run));
    expect(again.importNote).toStrictEqual(plain.importNote);
    // The app's default importer and matcher still read those live rows.
    const live = await simulateFile(data, name, { network: 'allow' });
    expect(specs(live)).not.toStrictEqual(specs(plain));
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 120000);

  // A findDb-only override loses the detailed policy and its explanation
  // (2026-10-01), even if an ordinary C6 still loads correctly.
  it('keeps the makerless G80 equivalence policy on the shipped catalogue', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const out = await simulateImported({ name: 'Policy', tree, notes: [], motors: {
      [mount]: { designation: 'G80', manufacturer: 'unknown', diameter: 0, length: 0, delay: 4 },
    } });
    expect(out.state.mountMotors[mount]!.meta.motorId).toBe(MOTOR_MATCH_POLICY.aeroTechG80);
    expect(out.importNote.text).toContain(G80_EQUIVALENT);
  }, 30000);

  it('links parts against the shipped presets, not this browser’s custom ones', async () => {
    const mine = { manufacturer: 'Mine', partNo: 'MY-1', type: 'BodyTube' } as unknown as Preset;
    localStorage.setItem('online-openrocket.custom-presets.v1', JSON.stringify([mine]));
    await simulateFile(bytes('reference.ork'), 'reference.ork');
    expect(vi.mocked(loadPresets)).not.toHaveBeenCalled();
    expect(vi.mocked(loadBundledPresets)).toHaveBeenCalled();
    const given = vi.mocked(importOrk).mock.calls[0]![1]!.presets!;
    expect(given).toHaveLength((presetsJson as { presets: Preset[] }).presets.length);
    expect(given).not.toContainEqual(mine);
  }, 30000);

  it('flies the bundle’s curve over a curve this browser cached, and leaves the cache alone', async () => {
    const parsed = await parseDesignFile(buffer('reference.ork'), 'reference.ork', { presets: await loadBundledPresets() });
    const plain = await simulateImported(cloneParsed(parsed));
    // The same motor's cache entry, 10 % hotter, in the generation the app reads.
    const records = Object.values(plain.state.mountMotors);
    expect(records).toHaveLength(1);
    const primary = records[0]!;
    const db = findDbMotor(primary.spec.designation, primary.spec.diameter * 1000, undefined, primary.meta.manufacturer);
    expect(db, 'the catalogue row the file’s motor loaded from').toBeDefined();
    const key = `tc:samples:v8:${db!.motorId}`;
    const hot = primary.spec.times.map((time, i) => ({ time, thrust: primary.spec.thrusts[i]! * 1.1 }));
    localStorage.setItem(key, JSON.stringify({ samples: hot, masses: null, massParser: 1, t: 1 }));
    const again = await simulateImported(cloneParsed(parsed));
    expect(comparable(again.run)).toStrictEqual(comparable(plain.run));
    expect(localStorage.getItem(key)).not.toBeNull();
    // Since audit S5-3 the app's own path flies the loaded bundle over that
    // entry too; that the bundle-only read never reads the cache at all is
    // held where an entry is all there is (thrustcurve.fetch.test.ts,
    // "fetchMotorSpec, bundle only").
    const viaApp = await simulateImported(cloneParsed(parsed), { network: 'allow' });
    expect(viaApp.result.summary.maxAltitude).toBe(plain.result.summary.maxAltitude);
  }, 60000);

  it('reports a catalogue motor the bundle has no curve for as unloaded — and makes no request', async () => {
    const { imported, designation } = await unbundledMotorDesign();
    const err = await simulateImported(imported).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SimulateDesignError);
    expect((err as SimulateDesignError).kind).toBe('no-motor');
    expect((err as SimulateDesignError).importNote?.text).toContain(`Motor “${designation}”`);
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 60000);
});

/** The first catalogue motor the shipped bundle has no curve for, as a one-motor design on the starter rocket. */
async function unbundledMotorDesign(network = false): Promise<{ imported: ImportedDesign; designation: string }> {
  let missing: (typeof MOTOR_DB)[number] | undefined;
  for (const m of MOTOR_DB) {
    if ((await bundleHasCurve(m.motorId)) === false) { missing = m; break; }
  }
  expect(missing, 'a catalogue motor with no bundled curve').toBeDefined();
  if (network) {
    missing = { ...missing!, motorId: 'overlay-signal-test', designation: 'G81NET', commonName: 'G81NET' };
    setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length + 1,
      added: [missing], changed: [], removed: [], rejected: [] });
  }
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const ref = {
    designation: missing!.designation, manufacturer: missing!.manufacturerAbbrev, diameter: missing!.diameter / 1000,
    length: missing!.length / 1000, delay: 0,
  } as OrkMotorRef;
  return {
    imported: { name: 'R', tree, motors: { [mount]: ref }, notes: [] } as unknown as ImportedDesign,
    designation: missing!.designation,
  };
}

/**
 * A CANCEL REACHES THE OPEN (verify-step1 finding 7, 2026-10-01). The signal
 * was checked once before the parse and never again, so every motor the file
 * names was still resolved — and, with `network: 'allow'`, downloaded — after
 * the caller had given up. And a cancel is reported as the caller's abort,
 * never as a SimulateDesignError: a caller that reads `kind: 'flight'` as "the
 * simulation failed" would misreport it.
 */
describe('simulateFile stops when the caller cancels', () => {
  it('matches no further motor reference after a cancel, and rejects with the abort', async () => {
    // Precondition: Show-off names more than one motor, so a second match would follow.
    const counted = vi.fn((ref: OrkMotorRef) => matchImportedMotor(ref, { fetchSpec: bundledOnlyFetchSpec }));
    await simulateFile(bytes('Show-off.CDX1'), 'Show-off.CDX1', { match: counted });
    expect(counted.mock.calls.length).toBeGreaterThan(1);

    const ac = new AbortController();
    const match = vi.fn((ref: OrkMotorRef) => {
      ac.abort('stop');
      return matchImportedMotor(ref, { fetchSpec: bundledOnlyFetchSpec });
    });
    const err = await simulateFile(bytes('Show-off.CDX1'), 'Show-off.CDX1', { match, signal: ac.signal })
      .catch((e: unknown) => e);
    expect(match).toHaveBeenCalledTimes(1);
    expect(err).not.toBeInstanceOf(SimulateDesignError);
    expect(err).toMatchObject({ name: 'AbortError', message: 'stop' });
  }, 60000);

  it("hands the caller's signal to a download when the network is allowed", async () => {
    const { imported } = await unbundledMotorDesign(true);
    const ac = new AbortController();
    let linked: boolean | null = null;
    fetchSpy.mockImplementation(async (...args: unknown[]) => {
      const init = args[1] as RequestInit | undefined;
      ac.abort('stop');
      // The request's own signal follows the caller's at once, or not at all.
      linked = init?.signal?.aborted ?? false;
      throw new TypeError('offline (test)');
    });
    const err = await simulateImported(imported, { network: 'allow', signal: ac.signal }).catch((e: unknown) => e);
    expect(fetchSpy).toHaveBeenCalled();
    expect(linked).toBe(true);
    expect(err).toMatchObject({ name: 'AbortError', message: 'stop' });
  }, 60000);
});

describe('simulateFile says why it did not fly', () => {
  it.each([undefined, 1024])('wraps inflated-size errors unless a cap is explicitly supplied (%s)', async cap => {
    // An oversized declaration is refused before decoding, so no large allocation is needed.
    const zip = zipSync({ 'rocket.ork': new Uint8Array(1) });
    const view = new DataView(zip.buffer);
    const end = zip.length - 22;
    const central = view.getUint32(end + 16, true);
    view.setUint32(central + 24, MAX_ZIP_MEMBER_BYTES + 1, true);
    const err: unknown = await simulateFile(zip, 'large.ork', { presets: [], maxInflatedBytes: cap }).catch((e: unknown) => e);
    if (cap !== undefined) {
      expect(err).toBeInstanceOf(InflatedFileTooLargeError);
    } else {
      expect(err).toBeInstanceOf(SimulateDesignError);
      expect(err).toMatchObject({ kind: 'parse', cause: expect.any(InflatedFileTooLargeError) });
      expect((err as Error).message).toBe(designFileOpenFailure('large.ork', (err as Error).cause));
    }
  });

  it("'file': one byte over the limit is refused with the app’s sentence, before the importer runs", async () => {
    const err = await simulateFile(new Uint8Array(MAX_DESIGN_FILE_BYTES + 1), 'huge.ork').catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'file', message: 'huge.ork is 64 MB — that is not a rocket design. Nothing was opened.' });
    expect(vi.mocked(importOrk)).not.toHaveBeenCalled();
  });

  it("'parse': the importer’s refusal, in the open-failure sentence the app shows", async () => {
    const junk = new TextEncoder().encode('<not-a-rocket');
    let direct: unknown;
    try { importOrk(junk.buffer.slice(0) as ArrayBuffer); } catch (e) { direct = e; }
    const err = await simulateFile(junk, 'junk.ork').catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'parse', message: designFileOpenFailure('junk.ork', direct) });
  });

  it("'no-motor': a design that names no motor the app can load", async () => {
    const err = await simulateFile(bytes('kitchensink.ork'), 'kitchensink.ork').catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'no-motor' });
    expect((err as SimulateDesignError).importNote?.text).toBeTruthy();
  }, 30000);
});

// audit 2026-10-11, S7a-6: an unpinned maker/name must not consult this browser.
it('S7a-6: ignores the browser EX library in the default headless matcher', async () => {
  const ex = parseEng('QTEST 18 70 5 0.01 0.025 PrivateMaker\n0 0\n0.1 8\n1 0\n')[0]!;
  addExMotors([ex]);
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const ref = { designation: 'QTEST', manufacturer: 'PrivateMaker', diameter: 0.018, length: 0.07, delay: 5 };
  const live = await matchImportedMotor(ref);
  expect(live.motor?.meta.exMotorId).toBe(ex.motorId);
  const error = await simulateImported({ name: 'EX independence', tree, notes: [], motors: { [mount]: ref } }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(SimulateDesignError);
  expect((error as SimulateDesignError).kind).toBe('no-motor');
  expect(fetchSpy).not.toHaveBeenCalled();
}, 30_000);

it.each([undefined, 'allow'] as const)('keeps preferred units in motor match notices (network %s)', async network => {
  const imported = importOrk(buffer('reference.ork'));
  for (const ref of Object.values(imported.motors)) ref.manufacturer = 'Unlisted test maker';
  const out = await simulateImported(imported, { network, units: { ...INITIAL_UNITS, motorDimensions: 'in' } });
  expect(out.importNote.text).toContain('0.709 in [18 mm]');
}, 30_000);

it('keeps preferred mass units in network-allowed motor refusal notes through both doors', async () => {
  const original = MOTOR_DB.find(m => m.diameter === 18)!;
  const row = { ...original, motorId: 'unit-refusal', designation: 'UNITREF', commonName: 'UNITREF',
    totalWeightG: 100, propWeightG: 200 };
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length + 1,
    added: [row], changed: [], removed: [], rejected: [] });
  localStorage.setItem('tc:samples:v8:unit-refusal', JSON.stringify({ samples: [{ time: 0, thrust: 0 }, { time: 1, thrust: 10 }, { time: 2, thrust: 0 }], masses: null, curveEvidence: 2, t: Date.now() }));
  const imported = importOrk(buffer('reference.ork'));
  for (const ref of Object.values(imported.motors)) Object.assign(ref, {
    designation: row.designation, manufacturer: row.manufacturerAbbrev, diameter: row.diameter / 1000, length: row.length / 1000, digest: undefined,
  });
  const opts = { network: 'allow' as const, units: { ...INITIAL_UNITS, mass: 'oz' } };
  const parsedError = await simulateImported(imported, opts).catch((e: unknown) => e);
  vi.mocked(importOrk).mockReturnValueOnce(imported);
  const fileError = await simulateFile(bytes('reference.ork'), 'reference.ork', opts).catch((e: unknown) => e);
  for (const error of [parsedError, fileError]) {
    expect(error).toBeInstanceOf(SimulateDesignError);
    expect((error as SimulateDesignError).importNote?.text).toContain('more propellant (7.05 oz [200 g]) than loaded mass (3.53 oz [100 g])');
  }
});

it('uses the units-only preference for longitude evidence through the bytes door', async () => {
  const error = await simulateFile(bytes('unit-site-notes.ork'), 'unit-site-notes.ork', {
    presets: [], units: { ...INITIAL_UNITS, distance: 'mi' },
  }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(SimulateDesignError);
  expect((error as SimulateDesignError).importNote?.text)
    .toContain('8,500 mi (13,679 km) away. With the sign flipped it is 100 mi (161 km) from them.');
});

it('J23-N headless flies published exits for blank stages without persisting them', async () => {
  const data = new Uint8Array(readFileSync(join(repoRoot(), 'packages/app/src/data/examples/dual-deploy.ork')));
  const out = await simulateFile(data, 'dual-deploy.ork');
  expect(out.run.nozzleStages).toHaveLength(1);
  expect(out.state.tree.components.every(s => s['nozzleExitDiameter'] === undefined)).toBe(true);
  expect(out.plan.snapshot.tree.components.every(s => s['nozzleExitDiameter'] === undefined)).toBe(true);
}, 30000);

it.each([0.008, 10])('J23N r4 headless validates embedded EX exit %s without the browser library', async exitDiameterM => {
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!,
    exitDiameterM };
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const out = await simulateImported({ name: 'Embedded exit', tree, notes: [],
    embeddedExMotors: [ex], motors: { [mount]: { designation: ex.designation,
      manufacturer: 'EX', exMotorId: ex.motorId, exDefinition: ex, diameter: ex.diameter / 1000,
      length: ex.length / 1000, delay: 5 } } });
  expect(localStorage.getItem('online-openrocket.ex-motors.v1')).toBeNull();
  expect(out.run.nozzleStages ?? []).toEqual(exitDiameterM === 0.008 ? [tree.components[0]!.name] : []);
  expect(out.state.tree.components[0]!['nozzleExitDiameter']).toBeUndefined();
}, 30000);

it('J23N r3 network allow reads a browser EX exit while forbid stays library-free', async () => {
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, exitDiameterM: 0.008 };
  addExMotors([ex]);
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const imported: ImportedDesign = { name: 'Browser exit', tree, notes: [], motors: { [mount]: {
    designation: ex.designation, manufacturer: ex.realManufacturer,
    diameter: ex.diameter / 1000, length: ex.length / 1000, delay: 5,
  } } };
  const allowed = await simulateImported(imported, { network: 'allow' });
  expect(allowed.run.nozzleStages).toEqual([tree.components[0]!.name]);
  expect(allowed.state.tree.components[0]!.nozzleExitDiameter).toBeUndefined();
  const forbidden = await simulateImported(imported).catch((error: unknown) => error);
  expect(forbidden).toBeInstanceOf(SimulateDesignError);
}, 30000);

it('J23N r5 replacement uses live exit while Save and headless retain the archived definition', async () => {
  const ex = { ...parseEng('G100 18 70 5 0.01 0.025 Home\n0 0\n0.1 100\n1 0\n')[0]!, exitDiameterM: 0.008 };
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const motor = { spec: exToMotorSpec(ex, 5), label: 'EX', meta: { label: 'EX', exMotorId: ex.motorId }, ignition: { event: 'launch' as const, delay: 0 } };
  addExMotors([{ ...ex, exitDiameterM: 0.009 }]);
  const xml = exportOrk({ name: 'Captured EX', tree, motors: { [mount]: {
    designation: ex.designation, manufacturer: ex.realManufacturer, diameter: motor.spec.diameter,
    length: motor.spec.length, delay: 5, exMotorId: ex.motorId, exMotorSpec: motor.spec,
  } } });
  const reopened = importOrk(xml);
  expect(reopened.embeddedExMotors?.[0]?.exitDiameterM).toBe(ex.exitDiameterM);
  const state = { tree, mountMotors: { [mount]: motor }, savedConfigs: [], activeConfigId: null,
    launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null } };
  const app = await simulateDesign(state);
  deleteExMotor(ex.motorId);
  const retained = await simulateDesign(state);
  const headless = await simulateFile(new TextEncoder().encode(xml), 'captured.ork');
  expect(app.run.nozzleStages).toEqual([tree.components[0]!.name]);
  expect(retained.run.nozzleStages).toEqual(app.run.nozzleStages);
  expect(retained.result.summary).not.toEqual(app.result.summary);
  expect(headless.result.summary).toEqual(retained.result.summary);
  expect(headless.plan.snapshot.tree.components[0]!.nozzleExitDiameter).toBeUndefined();
}, 30000);

it('types the hard booster recovery and plugged-charge consequences on kernel flights', async () => {
  const staged = await simulateFile(bytes('Complex.Two-Stage.CDX1'), 'Complex.Two-Stage.CDX1');
  const [upper, booster] = staged.state.tree.components;
  const upperMount = motorMounts({ components: [upper!] })[0]!.id!;
  const boosterMount = motorMounts({ components: [booster!] })[0]!.id!;
  const notes = (out: Awaited<ReturnType<typeof simulateDesign>>) => flightNotes(out.run, INITIAL_UNITS).comments;
  expect(notes(staged)).toContainEqual(expect.objectContaining({ type: 'booster-no-recovery', tier: 'danger' }));

  const refly = (deployment: 'never' | 'ejection') => {
    const tube = booster!.children!.find(part => part.type === 'bodytube')!;
    const fitted = booster!.children!.map(part => part !== tube ? part : { ...part, children: [
      ...part.children ?? [],
      { type: 'parachute' as const, id: 'note-test-chute', name: 'Booster chute', diameter: 0.25, cd: 0.8, deployEvent: deployment },
    ] });
    const tree = { ...staged.state.tree, components: [upper!, { ...booster!, children: fitted }] };
    const bottom = staged.state.mountMotors[boosterMount]!;
    return simulateDesign({
      ...staged.state, tree, activeConfigId: null, savedConfigs: [],
      detachedOverrides: deployment === 'never' ? {} : { ignitions: { [upperMount]: { event: 'ejectioncharge', delay: 0 } } },
      mountMotors: deployment === 'never' ? staged.state.mountMotors : {
        ...staged.state.mountMotors,
        [boosterMount]: { ...bottom, meta: { ...bottom.meta, autoDelay: false }, spec: { ...bottom.spec, ejectionDelay: Infinity } },
      },
    }, { aero: { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false } });
  };
  expect(notes(await refly('never'))).toContainEqual(expect.objectContaining({ type: 'booster-recovery-never-opened', tier: 'danger' }));
  const plugged = notes(await refly('ejection'));
  expect(plugged).toContainEqual(expect.objectContaining({
    type: 'plugged-recovery-consequence', tier: 'danger', text: expect.stringContaining('“Booster chute” did not deploy.'),
  }));
  expect(plugged).toContainEqual(expect.objectContaining({
    type: 'plugged-ignition-consequence', tier: 'danger', text: expect.stringMatching(/^The motor in .+ did not ignite\./),
  }));
}, 60_000);
