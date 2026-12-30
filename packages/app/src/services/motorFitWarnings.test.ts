// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { RocketTree } from '@online-openrocket/engine';
import { testMotor } from './autoDelay.testSupport.js';
import { motorFitWarningDetail, motorFitWarnings } from './motorFitWarnings.js';
import { balanceMotor, balanceTree } from './asymmetricThrust.testSupport.js';
import { IMPERIAL_UNITS, INITIAL_UNITS } from '../prefs/units.js';
import { preflightAudit } from './preflightAudit.js';
import { formatWarning, staticWarningTier, warningTier } from './simWarnings.js';
import { storedWarnings } from './storedWarnings.js';
import { applyImportPlan, planConfigSwitch, planImport } from './importApply.js';
import { addExMotors, parseEng } from './exMotors.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { cloneSubtree, defaultTree, motorMounts, updateNode } from '../tree/treeModel.js';
import { scaleRocket } from '../tree/scaleRocket.js';
import { recoverAssumedBores } from './assumedBore.js';
import { simulateDesign } from './simulateDesign.js';
import { commentsOf } from './simReport.js';
import { designStateFromSession } from './sessionRestore.js';
import { importCdx1 } from './rasaeroFile.js';
import { exportOrk, importOrk } from './orkFile.js';
import { exportRkt, importRkt } from './rocksimFile.js';
import { discardSession, flushSession, loadSession, saveSessionDebounced } from './session.js';
import { fitsMount } from './motorDb.js';

it.each([[25.4, 23, true], [76, 74, true], [29, 28.956, false], [24, 23, false], [23, 23, false]])(
  'S7a-b4 and BX26-16 agree on a %d mm casing in a %d mm measured bore', (diameter, bore, warns) => {
    const thickness = 0.001;
    const tree = updateNode(balanceTree(1), 'm0', { outerRadius: bore / 2000 + thickness, thickness });
    const motor = balanceMotor();
    motor.spec.diameter = diameter / 1000;
    expect(fitsMount(bore, { diameter })).toBe(!warns);
    expect(motorFitWarnings(tree, [['m0', motor]]).some(w => w.key === 'MOTOR_TOO_WIDE')).toBe(warns);
  });

it('S8-1 formats the mount name only when it emits a fit warning', () => {
  const tree = balanceTree(1);
  const motor = balanceMotor();
  const name = vi.fn(() => 'Display mount');
  expect(motorFitWarnings(tree, [['m0', motor]], INITIAL_UNITS, name)).toEqual([]);
  expect(name).not.toHaveBeenCalled();
  motor.spec.diameter = 0.1;
  expect(motorFitWarnings(tree, [['m0', motor]], INITIAL_UNITS, name)[0]?.message).toContain('“Display mount”');
  expect(name).toHaveBeenCalledTimes(1);
});

it.each(['motorId', 'exMotorId'] as const)('J23-L2 r3 current autosaves never invent %s file provenance', key => {
  const tree = defaultTree(), mount = motorMounts(tree)[0]!, wide = balanceMotor();
  wide.meta[key] = 'working-wide'; wide.spec.diameter = 0.1;
  expect(mount['fileMotorIds']).toBeUndefined();
  discardSession();
  try {
    saveSessionDebounced({ tree, launch: DEFAULT_CONDITIONS, mountMotors: { [mount.id!]: wide },
      savedConfigs: [{ id: 'wide', name: 'Wide', isDefault: true, motors: { [mount.id!]: wide } }] });
    flushSession();
    const saved = loadSession()!;
    expect(saved.mountMotors?.[mount.id!]?.meta[key]).toBe('working-wide');
    const restored = designStateFromSession(saved, { legacyMaxMotorLengthM: null });
    expect(motorMounts(restored.state.tree)[0]!['fileMotorIds'] ?? []).toEqual([]);
    expect(restored.state.mountMotors[mount.id!]?.spec).toEqual(wide.spec);
    expect(motorFitWarnings(restored.state.tree, Object.entries(restored.state.mountMotors)).map(w => w.key)).toContain('MOTOR_TOO_WIDE');
  } finally { discardSession(); }
});

it.each(['motorId', 'exMotorId'] as const)('J23-L2 r3 still migrates genuinely legacy %s file choices once', key => {
  const tree = defaultTree(), mount = motorMounts(tree)[0]!, wide = balanceMotor();
  wide.meta[key] = 'legacy-wide'; wide.spec.diameter = 0.1;
  const saved = { tree, launch: DEFAULT_CONDITIONS, savedAt: 1, mountMotors: { [mount.id!]: wide } };
  const restored = designStateFromSession(saved, { legacyMaxMotorLengthM: null });
  expect(motorMounts(restored.state.tree)[0]!['fileMotorIds']).toEqual(['legacy-wide']);
  const again = designStateFromSession({ ...saved, ...restored.state, mountMotors: {} }, { legacyMaxMotorLengthM: null });
  expect(motorMounts(again.state.tree)[0]!['fileMotorIds']).toEqual(['legacy-wide']);
  expect(mount['fileMotorIds']).toBeUndefined();
});

it('r5 a modern provenance marker prevents migration of a measured 2 mm sibling', () => {
  const tree = balanceTree(2);
  const [first, second] = motorMounts(tree);
  first!['boreAssumed'] = true;
  second!.type = 'bodytube';
  second!['thickness'] = 0.002;
  expect(motorMounts(recoverAssumedBores(tree, true))[1]!['boreAssumed']).toBeUndefined();
});

it('r5 file-motor exceptions belong only to the original unscaled mount', () => {
  const tree = balanceTree(1), mount = motorMounts(tree)[0]!;
  mount['fileMotorIds'] = ['wide'];
  expect(cloneSubtree(mount)['fileMotorIds']).toEqual([]);
  expect(motorMounts(scaleRocket(tree, 0.5).tree)[0]!['fileMotorIds']).toEqual([]);
  expect(mount['fileMotorIds']).toEqual(['wide']);
});

it('J23-L1 switching configurations cannot restore a scaled mount file exception', () => {
  const tree = balanceTree(1), wide = balanceMotor();
  wide.meta.motorId = 'scaled-wide'; wide.spec.diameter = 0.1;
  motorMounts(tree)[0]!['fileMotorIds'] = ['scaled-wide'];
  const scaled = scaleRocket(tree, 0.5).tree;
  const a = { id: 'a', name: 'Empty', isDefault: true, motors: {} };
  const b = { id: 'b', name: 'Wide', isDefault: false, motors: { m0: wide } };
  const next = planConfigSwitch({ tree: scaled, savedConfigs: [a, b], mountMotors: {},
    unmatchedRefs: {}, activeConfigId: 'a' }, b, { mass: String, length: String });
  expect(motorMounts(next.tree)[0]!['fileMotorIds']).toEqual([]);
  expect(next.note.group.lines.some(n => n.kind === 'I12.motor-fit')).toBe(true);
});

it('r5 restoring a scaled mount does not recover its discarded file exception', () => {
  const tree = balanceTree(1), motor = balanceMotor();
  motor.meta.motorId = 'scaled-wide'; motor.spec.diameter = 0.1;
  motorMounts(tree)[0]!['fileMotorIds'] = ['scaled-wide'];
  const scaled = scaleRocket(tree, 0.5).tree;
  const restored = designStateFromSession({ tree: scaled, savedAt: 1, launch: DEFAULT_CONDITIONS,
    mountMotors: { m0: motor } }, { legacyMaxMotorLengthM: null });
  expect(motorMounts(restored.state.tree)[0]!['fileMotorIds']).toEqual([]);
});

it('r5 fitting imported motors need no browser exception', () => {
  const motor = balanceMotor(); motor.meta.motorId = 'fitting';
  const plan = planImport({ name: 'Fits', tree: balanceTree(1), motors: { m0: {
    manufacturer: 'Test', designation: 'Fits', diameter: motor.spec.diameter, length: motor.spec.length, delay: 5,
  } }, notes: [] },
    { working: { m0: { motor, note: '' } }, configs: {} },
    { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String } });
  expect(plan.snapshot.mountMotors.m0?.meta.motorId).toBe('fitting');
  expect(motorMounts(plan.snapshot.tree)[0]!['fileMotorIds']).toBeUndefined();
});

it('r4 opening an unmarked RASAero ORK recovers only the assumed wall', () => {
  const imported = importCdx1('<RASAeroDocument><RocketDesign><BodyTube><Length>20</Length><Diameter>1.6</Diameter></BodyTube></RocketDesign><SimulationList><Simulation><SustainerEngine>I280DM  (AT)</SustainerEngine></Simulation></SimulationList></RASAeroDocument>');
  const motor = balanceMotor();
  motor.spec.diameter = 0.038;
  const xml = exportOrk({ name: imported.name, tree: imported.tree,
    configs: [{ id: 'rasaero-sim-1', name: 'Imported', isDefault: true, motors: {} }] });
  const legacy = xml.replace(/<mmrsim-bore-assumed>true<\/mmrsim-bore-assumed>/g, '');
  for (const [source, expected] of [[legacy, true], [xml.replaceAll('>true</mmrsim-bore-assumed>', '>false</mmrsim-bore-assumed>'), false],
    [legacy.replaceAll('rasaero-sim-1', 'native'), undefined]] as const) {
    const opened = importOrk(source), mount = motorMounts(opened.tree)[0]!;
    expect(mount['boreAssumed']).toBe(expected);
    opened.motors = { [mount.id!]: { manufacturer: 'Test', designation: 'Motor', diameter: 0.038, length: 0.1, delay: 5 } };
    const plan = planImport(opened, { working: { [mount.id!]: { motor, note: '' } }, configs: {} },
      { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String } });
    expect(motorFitWarnings(plan.snapshot.tree, [[mount.id!, motor]]).some(w => w.key === 'MOTOR_TOO_WIDE')).toBe(expected !== true);
    expect(plan.note.text.includes('real rocket could not be built this way')).toBe(expected !== true);
  }
});

it.each([true, false])('r4 RockSim round trips assumed-bore provenance %s', assumed => {
  const imported = importCdx1('<RASAeroDocument><RocketDesign><BodyTube><Length>20</Length><Diameter>1.6</Diameter></BodyTube></RocketDesign><SimulationList><Simulation><SustainerEngine>I280DM  (AT)</SustainerEngine></Simulation></SimulationList></RASAeroDocument>');
  const mount = motorMounts(imported.tree)[0]!;
  mount['boreAssumed'] = assumed;
  const reopened = importRkt(exportRkt({ name: imported.name, tree: imported.tree }));
  const motor = balanceMotor();
  motor.spec.diameter = 0.038;
  const restoredMount = motorMounts(reopened.tree)[0]!;
  expect(restoredMount['boreAssumed']).toBe(assumed);
  expect(motorFitWarnings(reopened.tree, [[restoredMount.id!, motor]]).some(w => w.key === 'MOTOR_TOO_WIDE')).toBe(!assumed);
});

it('r3 restores the assumed bore of a base-revision RASAero autosave', async () => {
  const imported = importCdx1('<RASAeroDocument><RocketDesign><BodyTube><Length>20</Length><Diameter>1.6</Diameter></BodyTube></RocketDesign><SimulationList><Simulation><SustainerEngine>I280DM  (AT)</SustainerEngine></Simulation></SimulationList></RASAeroDocument>');
  const mount = motorMounts(imported.tree)[0]!, motor = balanceMotor();
  motor.spec.diameter = 0.038;
  delete mount['boreAssumed']; // The released importer invented the wall without marking it.
  const restore = (tree = imported.tree) => designStateFromSession({ tree, savedAt: 1, launch: DEFAULT_CONDITIONS,
    appVersion: '0.211', designFile: { name: 'old.CDX1', via: 'opened', format: 'cdx1' },
    mountMotors: { [mount.id!]: motor } }, { legacyMaxMotorLengthM: null });
  const restored = restore();
  expect(motorFitWarnings(restored.state.tree, Object.entries(restored.state.mountMotors)).map(w => w.key)).not.toContain('MOTOR_TOO_WIDE');
  expect(motorMounts(restored.state.tree)[0]!['boreAssumed']).toBe(true);
  // Saving as ORK can replace designFile; the retained RASAero configs still
  // identify the old imported tubes when that session is restored.
  const viaOrk = designStateFromSession({ tree: imported.tree, savedAt: 1, launch: DEFAULT_CONDITIONS,
    designFile: { name: 'old.ork', via: 'saved', format: 'ork' },
    mountMotors: { [mount.id!]: motor }, savedConfigs: [{ id: 'rasaero-sim-1', name: 'Imported',
      isDefault: true, motors: { [mount.id!]: motor } }] }, { legacyMaxMotorLengthM: null });
  expect(motorMounts(viaOrk.state.tree)[0]!['boreAssumed']).toBe(true);
  const measured = updateNode(restored.state.tree, mount.id!, { thickness: 0.002 });
  expect(motorFitWarnings(restore(measured).state.tree, [[mount.id!, motor]]).map(w => w.key)).toContain('MOTOR_TOO_WIDE');
  const { exportOrk, importOrk } = await import('./orkFile.js');
  const reopened = importOrk(exportOrk({ name: imported.name, tree: measured }));
  expect(motorMounts(reopened.tree)[0]!['boreAssumed']).toBe(false);
  expect(mount['boreAssumed']).toBeUndefined();
});

it('r2 restores original motor choices from older working sets and configurations', () => {
  const tree = balanceTree(1), motor = balanceMotor();
  motor.meta.motorId = 'old-wide';
  motor.spec.diameter = 0.1;
  const other = structuredClone(motor);
  other.meta.motorId = 'config-wide';
  const restored = designStateFromSession({ tree, savedAt: 1, launch: DEFAULT_CONDITIONS,
    mountMotors: { m0: motor }, savedConfigs: [{ id: 'cfg', name: 'Other', isDefault: false, motors: { m0: other } }] },
  { legacyMaxMotorLengthM: null });
  expect(motorMounts(restored.state.tree)[0]!['fileMotorIds']).toEqual(['old-wide', 'config-wide']);
  expect(motorMounts(tree)[0]!['fileMotorIds']).toBeUndefined();
  const fitting = balanceMotor();
  const pristine = designStateFromSession({ tree, savedAt: 1, launch: DEFAULT_CONDITIONS, mountMotors: { m0: fitting } },
    { legacyMaxMotorLengthM: null });
  expect(motorMounts(pristine.state.tree)[0]!['fileMotorIds']).toBeUndefined();
});

it('r2 skips width cautions only for an importer-assumed bore, including save and reopen', async () => {
  const imported = importCdx1('<RASAeroDocument><RocketDesign><NoseCone><Length>6</Length><Diameter>1.6</Diameter></NoseCone><BodyTube><Length>20</Length><Diameter>1.6</Diameter></BodyTube></RocketDesign><SimulationList><Simulation><SustainerEngine>I280DM  (AT)</SustainerEngine></Simulation></SimulationList></RASAeroDocument>');
  const mount = motorMounts(imported.tree)[0]!, motor = balanceMotor();
  motor.spec.diameter = 0.038;
  expect(motorFitWarnings(imported.tree, [[mount.id!, motor]]).map(w => w.key)).not.toContain('MOTOR_TOO_WIDE');
  const { exportOrk, importOrk } = await import('./orkFile.js');
  const reopened = importOrk(exportOrk({ name: imported.name, tree: imported.tree }));
  expect(motorFitWarnings(reopened.tree, [[motorMounts(reopened.tree)[0]!.id!, motor]]).map(w => w.key)).not.toContain('MOTOR_TOO_WIDE');
  const renamed = updateNode(imported.tree, mount.id!, { name: 'Renamed' });
  expect(motorFitWarnings(renamed, [[mount.id!, motor]]).map(w => w.key)).not.toContain('MOTOR_TOO_WIDE');
  const unstatedWall = updateNode(imported.tree, mount.id!, { thickness: undefined });
  expect(motorFitWarnings(unstatedWall, [[mount.id!, motor]]).map(w => w.key)).not.toContain('MOTOR_TOO_WIDE');
  const measured = updateNode(imported.tree, mount.id!, { thickness: 0.002 });
  expect(motorFitWarnings(measured, [[mount.id!, motor]]).map(w => w.key)).toContain('MOTOR_TOO_WIDE');
  const solid = updateNode(imported.tree, mount.id!, { filled: true });
  expect(motorFitWarnings(solid, [[mount.id!, motor]]).map(w => w.key)).toContain('MOTOR_TOO_WIDE');
  const hollowAgain = updateNode(solid, mount.id!, { filled: false });
  expect(motorFitWarnings(hollowAgain, [[mount.id!, motor]]).map(w => w.key)).not.toContain('MOTOR_TOO_WIDE');
  motor.spec.diameter = 0.06;
  const caseAirframe = updateNode(imported.tree, mount.id!, { caseAirframe: true });
  expect(motorFitWarnings(caseAirframe, [[mount.id!, motor]]).map(w => w.key)).toContain('MOTOR_TOO_WIDE');
  const real = balanceTree(1);
  motorMounts(real)[0]!['outerRadius'] = 0.018;
  expect(motorFitWarnings(real, [['m0', motor]]).map(w => w.key)).toContain('MOTOR_TOO_WIDE');
});

it('r2 leaves incomplete recovered motor validation to the existing refusal path', () => {
  const incomplete = { ...balanceMotor(), spec: undefined } as unknown as ReturnType<typeof balanceMotor>;
  const restored = designStateFromSession({ tree: balanceTree(1), savedAt: 1, launch: DEFAULT_CONDITIONS,
    mountMotors: { m0: incomplete } }, { legacyMaxMotorLengthM: null });
  expect(restored.state.mountMotors['m0']?.spec).toBeUndefined();
  expect(motorMounts(restored.state.tree)[0]!['fileMotorIds']).toBeUndefined();
});

afterEach(() => localStorage.clear());

it('reformats saved length and width cautions when motor dimension units change', () => {
  const tree = balanceTree(1), motor = balanceMotor();
  motorMounts(tree)[0]!['maxMotorLength'] = 0.05;
  motor.spec.length = 0.2;
  motor.spec.diameter = 0.1;
  const metric = { ...INITIAL_UNITS, motorDimensions: 'mm' } as const;
  const imperial = { ...INITIAL_UNITS, motorDimensions: 'in' } as const;
  const warnings = storedWarnings(motorFitWarnings(tree, [['m0', motor]], metric))!;
  const saved = JSON.parse(JSON.stringify(warnings)) as typeof warnings;
  expect(saved.map(w => formatWarning(w, imperial).detail)).toEqual(
    motorFitWarnings(tree, [['m0', motor]], imperial).map(w => w.message));
});

function estimatedRoomFixture(part: string) {
  const tree = balanceTree(1);
  tree.components[0]!.children![0]!.children!.push({
    type: 'bulkhead', id: 'stop', name: part, length: 0.006,
    position: { method: 'top', offset: 0.75 },
  });
  const motor = balanceMotor();
  motor.spec.length = 0.3;
  return { tree, motor };
}

it.each([
  ['Cord bulkhead', 'Cord bulkhead'],
  ['Cord “bulkhead”\n', 'Cord [U+201C]bulkhead[U+201D]'],
])('names the part that sets the estimated motor room (%j)', (part, displayedPart) => {
  const { tree, motor } = estimatedRoomFixture(part);
  const warnings = motorFitWarnings(tree, [['m0', motor]], INITIAL_UNITS);
  expect(warnings).toEqual([expect.objectContaining({
    key: 'MOTOR_TOO_LONG',
    motorFit: { kind: 'estimated-room', actualM: 0.3, limitM: expect.closeTo(0.244, 10), limitedBy: displayedPart },
  })]);
  expect(warnings[0]!.message).toContain(`exceeds estimated room 244 mm (9.606 in), to “${displayedPart}”.`);
  const saved = JSON.parse(JSON.stringify(storedWarnings(warnings))) as typeof warnings;
  expect(motorFitWarningDetail(saved[0]!, IMPERIAL_UNITS))
    .toContain(`exceeds estimated room 9.606 in (244 mm), to “${displayedPart}”.`);
});

it('uses the supplied display-name formatter for the stored and rendered stop name', () => {
  const { tree, motor } = estimatedRoomFixture('Cord bulkhead');
  const [warning] = motorFitWarnings(tree, [['m0', motor]], INITIAL_UNITS, name => `Display ${name}`);
  expect(warning).toMatchObject({ key: 'MOTOR_TOO_LONG', motorFit: { limitedBy: 'Display Cord bulkhead' } });
  expect(warning?.message).toContain('exceeds estimated room 244 mm (9.606 in), to “Display Cord bulkhead”.');
});

it.each([
  { name: '\u0007' },
  { name: '\u0007  ' },
  { name: 'Cord bulkhead', format: () => '' },
  { name: 'Cord bulkhead', format: () => '   ' },
  // A host formatter (the API's) can project a control-only name to "?".
  { name: '\u007f', format: (n: string) => n.replace(/[\u0000-\u001f\u007f]/g, '?') },
])('omits an empty stop name from fresh estimated-room evidence (%j)', ({ name, format }) => {
  const { tree, motor } = estimatedRoomFixture(name);
  const [warning] = motorFitWarnings(tree, [['m0', motor]], INITIAL_UNITS, format);
  expect(warning).toMatchObject({ key: 'MOTOR_TOO_LONG', motorFit: { kind: 'estimated-room' } });
  expect(warning).not.toHaveProperty('motorFit.limitedBy');
  expect(warning?.message).toContain('exceeds estimated room 244 mm (9.606 in).');
});

it.each([
  ['Cord “bulkhead”', ', to “Cord [U+201C]bulkhead[U+201D]”'],
  ['', ''],
  ['   ', ''],
  ['\u0007', ''],
  ['\u0007  ', ''],
])('sanitises a stop name from saved estimated-room evidence (%j)', (limitedBy, stop) => {
  const saved = {
    key: 'MOTOR_TOO_LONG', message: 'Saved detail', sources: [{ name: 'Mount' }, { name: 'Motor' }],
    motorFit: { kind: 'estimated-room', actualM: 0.3, limitM: 0.244, limitedBy },
  };
  expect(motorFitWarningDetail(saved, INITIAL_UNITS)).toContain(`exceeds estimated room 244 mm (9.606 in)${stop}.`);
});

it('re-renders old estimated-room evidence without a stop name', () => {
  const saved = {
    key: 'MOTOR_TOO_LONG', message: 'Saved detail', sources: [{ name: 'Mount' }, { name: 'Motor' }],
    motorFit: { kind: 'estimated-room', actualM: 0.3, limitM: 0.244 },
  };
  expect(motorFitWarningDetail(saved, INITIAL_UNITS)).toBe('“Mount”: Motor: Motor length 300 mm (11.811 in) exceeds estimated room 244 mm (9.606 in). '
    + 'The modelled motor room is an estimate; check the real clearance. '
    + 'The motor may hit parts inside the rocket; the simulation does not model this collision.');
});

it.each([null, 0.05])('J23 warns at Caution for motor length with limit %s, using preferred units', limit => {
  const tree = balanceTree(1);
  const mount = motorMounts(tree)[0]!;
  if (limit !== null) mount['maxMotorLength'] = limit;
  const motor = balanceMotor();
  motor.label = 'Motor\n\u202e';
  motor.spec.length = 2;
  motor.spec.diameter = 0.1;
  for (const units of [INITIAL_UNITS, IMPERIAL_UNITS]) {
    const warnings = motorFitWarnings(tree, [['m0', motor]], units);
    expect(warnings.map(w => w.key)).toEqual(['MOTOR_TOO_LONG', 'MOTOR_TOO_WIDE']);
    expect(warnings.every(w => warningTier(w.key) === 'caution')).toBe(true);
    expect(warnings[0]!.message).toContain(limit === null ? 'estimated room' : 'Max motor length');
    if (limit !== null) {
      expect(warnings[0]!.message).not.toContain(', to “');
      expect(warnings[0]).toEqual(expect.objectContaining({ motorFit: { kind: 'length-limit', actualM: 2, limitM: limit } }));
    }
    expect(warnings[0]!.message.includes('is an estimate')).toBe(limit === null);
    expect(warnings[0]!.message).toContain(units.motorDimensions);
    expect(warnings[1]!.message).toMatch(/real rocket could not be built this way/i);
    expect(warnings[1]!.message).not.toMatch(/[\n\u202e]/u);
    const notes = warnings.map(w => `[Warning.${w.key}] ${w.message}`);
    expect(notes.map(staticWarningTier)).toEqual(['caution', 'caution']);
    expect(preflightAudit(tree, {}, notes, units).findings.filter(f => f.kind === 'motor-fit'))
      .toEqual(warnings.map(w => expect.objectContaining({ tier: 'caution', reason: w.message })));
  }
});

it('J23 allows fitting motors and ignores a missing mount', () => {
  expect(motorFitWarnings(balanceTree(1), [['m0', balanceMotor()], ['missing', balanceMotor()]] )).toEqual([]);
});

it('J23 motor length tolerance absorbs residue but flags a real excess', () => {
  const tree = balanceTree(1), motor = balanceMotor();
  motorMounts(tree)[0]!['maxMotorLength'] = motor.spec.length;
  expect(motorFitWarnings(tree, [['m0', motor]])).toEqual([]);
  motor.spec.length += 5e-10;
  expect(motorFitWarnings(tree, [['m0', motor]])).toEqual([]);
  motor.spec.length += 2e-9;
  expect(motorFitWarnings(tree, [['m0', motor]]).map(w => w.key)).toEqual(['MOTOR_TOO_LONG']);
});

it('J23 import cautions on width and retains the file motor on its mount without mutating the reader', () => {
  const tree = balanceTree(1), motor = balanceMotor();
  motor.spec.diameter = 0.1;
  motor.meta.motorId = 'file-wide';
  const original = structuredClone(tree);
  const plan = planImport({ tree, name: 'Wide', motors: { m0: { manufacturer: 'Test', designation: 'Wide', diameter: 0.1, length: 0.1, delay: 5 } }, notes: [], sourceFormat: 'ork' },
    { working: { m0: { motor, note: '' } }, configs: {} },
    { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String } });
  expect(plan.note.group.lines).toContainEqual(expect.objectContaining({ tier: 'caution', text: expect.stringMatching(/real rocket could not be built this way/i) }));
  expect(motorMounts(plan.snapshot.tree)[0]!['fileMotorIds']).toEqual(['file-wide']);
  expect(tree).toEqual(original);
});

it('J23 retains an embedded EX file motor after a library id collision', () => {
  const ex = parseEng('E20 29 100 5 0.02 0.05 Acme\n0 0\n0.1 20\n1 0')[0]!;
  addExMotors([{ ...ex, designation: 'Other motor' }]);
  const tree = balanceTree(1), motor = balanceMotor();
  motor.meta.exMotorId = ex.motorId;
  motor.spec.diameter = 0.1; // Only oversized file choices need an exception.
  const plan = planImport({ tree, name: 'EX', motors: { m0: { manufacturer: 'Acme', designation: 'E20', diameter: 0.029, length: 0.1, delay: 5 } }, notes: [], sourceFormat: 'ork' },
    { working: { m0: { motor, note: '' } }, configs: {} },
    { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String } });
  expect(motorMounts(plan.snapshot.tree)[0]!['fileMotorIds']).toEqual([ex.motorId]);
  plan.embeddedExMotors = [ex];
  const noop = () => {};
  applyImportPlan(plan, { history: { reset: noop }, setMountMotors: noop, setUnmatchedRefs: noop,
    setSavedConfigs: noop, setActiveConfigId: noop, setLaunch: noop, setMeasured: noop, setMachAlt: noop,
    setNote: noop, setShroudPrompt: noop, markSaved: noop });
  const loaded = plan.snapshot.mountMotors['m0']!.meta.exMotorId;
  expect(loaded).not.toBe(ex.motorId);
  expect(motorMounts(plan.snapshot.tree)[0]!['fileMotorIds']).toEqual([loaded]);
});

it('r5 Launch stores each fit caution once for screen and print reports', async () => {
  const tree = defaultTree(), id = motorMounts(tree)[0]!.id!;
  const motor = balanceMotor(6, 1);
  motor.spec = { ...motor.spec, diameter: 0.018, length: 2, masses: [0.02, 0.019, 0.011, 0.01] };
  const out = await simulateDesign({ tree, mountMotors: { [id]: motor }, launch: DEFAULT_CONDITIONS,
    measured: { massKg: null, cgM: null }, savedConfigs: [], activeConfigId: null, unmatchedRefs: {} },
  { aero: { aeroMode: 'classic', effectiveKbf: true, autoSupersonic: false } });
  expect(out.run.simWarnings).toContainEqual(expect.objectContaining({ key: 'MOTOR_TOO_LONG' }));
  expect(commentsOf(out.run).filter(c => c.text.includes('Motor length'))).toEqual([]);
  expect(out.run.simWarnings?.filter(w => w.key === 'MOTOR_TOO_LONG')).toHaveLength(1);
  const { designPrintHtml } = await import('./designPrintReport.js');
  const html = designPrintHtml({ tree, info: out.build.info, units: INITIAL_UNITS, radiusMode: 'diameter',
    withMotors: true, appVersion: 'test', run: out.run, changedSince: null });
  const text = new DOMParser().parseFromString(html, 'text/html').body.textContent!;
  expect(text.split('Motor length 2000').length - 1).toBe(1);
}, 60_000);

it('BH-10 numbers duplicate mount names across stages even when only one motor warns', () => {
  const tree: RocketTree = { components: ['first', 'second'].map(id => ({
    type: 'stage', children: [{
      type: 'bodytube', id, name: 'Body tube', motorMount: true, outerRadius: 0.012, thickness: 0.001,
      maxMotorLength: 0.08,
    }],
  })) };
  const warnings = motorFitWarnings(tree, [['second', testMotor(false, 4)]]);
  expect(warnings.map(warning => warning.key)).toEqual(['MOTOR_TOO_LONG', 'MOTOR_TOO_WIDE']);
  for (const warning of warnings) expect(warning.message).toContain('“Body tube 2”');
});

it('numbers mount names that have the same escaped display text', () => {
  const tree: RocketTree = { components: [{ type: 'stage', children:
    ['Body “Tube”', 'Body [U+201C]Tube[U+201D]', 'Body “Tube”'].map((name, i) => ({
      type: 'bodytube', id: `mount-${i}`, name, motorMount: true, outerRadius: 0.012, thickness: 0.001,
      maxMotorLength: 0.08,
    })) }] };
  for (let i = 0; i < 3; i++) {
    const id = `mount-${i}`;
    const label = `Body [U+201C]Tube[U+201D] ${i + 1}`;
    const warnings = motorFitWarnings(tree, [[id, testMotor(false, 4)]]);
    expect(warnings).toHaveLength(2);
    for (const warning of warnings) expect(warning.message).toContain(`“${label}”`);
  }
});
