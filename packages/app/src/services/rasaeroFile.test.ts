// @vitest-environment happy-dom
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { referenceRoots } from '../../../../scripts/reference-docs.mjs';
import { IMPERIAL_UNITS, INITIAL_UNITS, noticeEqual, noticeQuantity } from '../prefs/units.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { applyStageNozzles, protuberanceFrontalArea } from '../tree/treeModel.js';
import { KERNEL_DEFAULT_FIN_POINTS, kernelNum, kernelRecoveryCd } from '../tree/kernelDefaults.js';
import { flownTransitionEnds } from '../tree/transitionRadii.js';
import { railInterferenceFindings, wakeShadowWarnings } from '../tree/mountAngle.js';
import { estimateMotorRoom, measureMotorRoom } from '../tree/motorRoom.js';
import { cdx1MotorName, CDX1_ENGINE_EXPORT, cdx1RecoveryDelayNote, cdx1RodAimNote, cdx1WrittenParts, exportCdx1, importCdx1, loadRasaeroMotorNames, rasaeroManufacturerAbbrev } from './rasaeroFile.js';
import { DEFAULT_CONDITIONS, kernelSimOptions } from '../components/LaunchPanel.js';
import { isaPressurePa, PAD_PRESSURE_HPA_RANGE } from './atmosphere.js';
import { componentsIterated } from './componentsIterated.testSupport.js';
import { AERO_NAME, type AeroChoice } from '../prefs/aeroChoice.js';
import { checkFormatLoss } from './formatLoss.js';
import { resolveFlightState } from './flightState.js';
import { simulateFile } from './simulateFile.js';
import { noteFlags } from './importNotes.js';
import { MAX_DESIGN_PARTS } from '../tree/sanitize.js';
import { appliedFileDelayNotes, planImport, resolveImportMotors } from './importApply.js';
import { MOTOR_DB, findDbMotor, hasMassData, motorLabel, unsoldInfixDelay } from './motorDb.js';
import { delayPolicy, policyDelayOptions } from './motorDelayPolicy.js';
import { matchImportedMotor } from './motorMatch.js';
import { openDesignFile } from './designFile.js';
import { labelMotor } from './motorLabels.testSupport.js';
import { exportOrk, importOrk } from './orkFile.js';
import { exportRkt, importRkt, rktComponentInfo } from './rocksimFile.js';
import { parseXml } from './xmlParse.js';
import { motorFitWarnings } from './motorFitWarnings.js';
import { STATED_STAGE_FIGURES, type StatedStageFigures } from './statedLaunchWeight.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => readFileSync(join(here, '__fixtures__', name), 'utf8');

// CDX1-NAMES-1: the timing tests define their own motor names and case sizes.
vi.mock(import('../data/rasaeroMotorNames.json'), async importOriginal => {
  const { default: data } = await importOriginal();
  const { MOTOR_DB: appMotors } = await import('./motorDb.js');
  const fixtures = ['Upper', 'Middle', 'Bottom', 'Lower', 'Booster 1', 'Booster 2', 'Test', 'Test upper', 'Test lower']
    .map(name => ['AT', name, 29, 100]);
  // Keep the original 38-54 test flight's motor when exercising the staging timer.
  const upper = appMotors.find(m => m.manufacturerAbbrev === 'Loki' && m.designation === 'K627LR')!;
  return { default: { ...data, motors: [...data.motors, ...fixtures,
    ['AT', 'Supported lower', 29, 200], ['LR', upper.designation, upper.diameter, upper.length]] } };
});
beforeAll(loadRasaeroMotorNames);

it.each([
  ['1/4A3', '1/4A3-3T', 3], ['1/2A3', '1/2A3-2T', 2], ['1/2A3', '1/2A3-4T', 4],
  ['A3', 'A3-2T', 2], ['A3', 'A3-4T', 4], ['A3', 'A3-6T', 6],
  ['A10', 'A10-0T', 0], ['A10', 'A10-3T', 3], ['A10', 'A10-PT', Infinity],
])('Dec21:S1e-g2 reads an Estes %s booster named %s', (designation, name, delay) => {
  const row = { ...labelMotor(designation, 'Estes'), diameter: 13, delays: '0,2,3,4,6,P' };
  const imported = importCdx1(boosterEngineFile(name + '  (ES)'), { catalogue: [row] });
  expect(Object.values(imported.motors)).toContainEqual(expect.objectContaining({
    designation, delay, statedDelay: delay === Infinity ? 'plugged' : delay,
  }));
});

function boosterEngineFile(name: string): string {
  return fixture('Complex.Two-Stage.CDX1')
    .replace(/<Booster1Engine>[^<]*<\/Booster1Engine>/g, () => '<Booster1Engine>' + name + '</Booster1Engine>')
    .replace(/<IncludeBooster1>[^<]*<\/IncludeBooster1>/g, '<IncludeBooster1>True</IncludeBooster1>');
}

it('Dec21:S1e-g2 reads a qualified loadable booster purchase name with one space', () => {
  const single = { ...labelMotor('F23FJ', 'AeroTech'), commonName: 'F23', delays: '4,7' };
  const loadable = { ...single, motorId: 'loadable', designation: 'F23FJ/L' };
  const imported = importCdx1(boosterEngineFile('F23-7FJ (Loadable) (AT)'), { catalogue: [single, loadable] });
  expect(Object.values(imported.motors)).toContainEqual(expect.objectContaining({
    designation: loadable.designation, delay: 7, statedDelay: 7,
  }));
  expect(imported.notes.join(' ')).not.toMatch(/motor entry.*could not be read/);
  const alone = importCdx1(boosterEngineFile('F23-7FJ  (AT)'), { catalogue: [loadable] });
  expect(Object.values(alone.motors)).toContainEqual(expect.objectContaining({ designation: loadable.designation, delay: 7, statedDelay: 7 }));
});

it('Dec21:S1e-g2 reports an unsold infix booster delay and the delay that flies', async () => {
  const row = { ...labelMotor('F25W', 'AeroTech'), commonName: 'F25', delays: '4,6,7,9' };
  const catalogue = [row];
  for (const [name, delay] of [['F25-7W', 0], ['F25-6W', 6]] as const) {
    const imported = importCdx1(boosterEngineFile(name + '  (AT)'), { catalogue });
    const booster = Object.values(imported.motors).find(ref => ref.designation.startsWith('F25'))!;
    const loaded = await matchImportedMotor(booster, { catalogue, fetchSpec: async (motor, setting) => ({
      designation: motor.designation, length: 0.07, diameter: 0.024, cgX: 0.035,
      times: [0, 1], thrusts: [0, 1], masses: [0.07, 0.04], ejectionDelay: setting,
    }) });
    expect(loaded.motor?.spec).toMatchObject({ designation: 'F25W', ejectionDelay: delay });
    expect(loaded.openNote).toBeUndefined();
    const lines = (setting: Partial<MountMotor['spec']> = {}) => appliedFileDelayNotes([{ ...loaded.motor!, spec: { ...loaded.motor!.spec, ...setting } }]);
    if (delay === 0) {
      expect(lines()).toEqual([{ kind: 'I12.unsold-delay', tier: 'caution', text: expect.stringMatching(/7 s.*not sold.*0 s.*burnout/) }]);
      // It speaks of the delay that flies: another delay ends it, going back to 0 s brings it again.
      expect(lines({ ejectionDelay: 6 })).toEqual([]);
      expect(lines({ ejectionDelay: Infinity })).toEqual([]);
    } else expect(lines()).toEqual([]);
  }
});

const adjustable = { ...labelMotor('H128W', 'AeroTech'), commonName: 'H128', diameter: 29, type: 'reload' as const, delays: '6,8,10,12,14' };
const listedOnly = { ...labelMotor('F21W', 'AeroTech'), commonName: 'F21', delays: '4,6,8' };
it.each([
  ['H128-10W', adjustable, 'adjustable', 10], ['H128-9W', adjustable, 'adjustable', 9], ['H128-3W', adjustable, 'adjustable', 0], ['H128-20W', adjustable, 'adjustable', 0],
  ['F21-6W', listedOnly, 'unknown', 6], ['F21-5W', listedOnly, 'unknown', 0], ['F21-6T', listedOnly, 'unknown', 0],
] as const)(
  'Dec21:S1e-g2 reads the delay in %s, or says that 0 s flies', async (name, row, kind, delay) => {
    const catalogue = [row];
    expect(delayPolicy(row).kind).toBe(kind);
    const imported = importCdx1(boosterEngineFile(name + '  (AT)'), { catalogue });
    const booster = Object.values(imported.motors).find(ref => ref.designation.startsWith(row.commonName))!;
    const loaded = await matchImportedMotor(booster, { catalogue, fetchSpec: async (motor, setting) => ({
      designation: motor.designation, length: 0.07, diameter: row.diameter / 1000, cgX: 0.035,
      times: [0, 1], thrusts: [0, 1], masses: [0.07, 0.04], ejectionDelay: setting,
    }) });
    expect(loaded.motor?.spec).toMatchObject({ designation: row.designation, ejectionDelay: delay });
    expect(appliedFileDelayNotes([loaded.motor!]).map(line => line.kind)).toEqual(delay ? [] : ['I12.unsold-delay']);
  });

it('Dec21:S1e-g2 reads an unsold delay from the sold names of every maker', () => {
  const names = MOTOR_DB.flatMap(motor => {
    const sold = delayPolicy(motor).kind === 'fixed' ? policyDelayOptions(motor).find(Number.isFinite) : undefined;
    const name = sold === undefined ? null : /^(.+)-\d+(?:\.\d+)?([A-Z]+)$/.exec(motorLabel(motor, sold, {}, MOTOR_DB));
    return name ? [{ motor, name: `${name[1]}-99${name[2]}` }] : [];
  });
  expect(new Set(names.map(({ motor }) => motor.manufacturerAbbrev)).size).toBeGreaterThan(1);
  for (const { motor, name } of names) expect.soft(unsoldInfixDelay(motor, name), name).toBe(99);
  expect(unsoldInfixDelay({ ...labelMotor('F23FJ/L', 'AeroTech'), delays: '4,7' }, 'F23-5FJ/L')).toBe(5);
});

describe('W2I CDX1 import and save regressions', () => {
  const body: ComponentNode = { type: 'bodytube', id: 'body', length: 0.5, outerRadius: 0.035 };
  const design = (...children: ComponentNode[]): RocketTree => ({ components: [{ type: 'stage', children }] });
  const preview = (tree: RocketTree, motors: Parameters<typeof checkFormatLoss>[1]['motors'] = {}) =>
    checkFormatLoss('cdx1', { tree, motors, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null,
      measured: { massKg: null, cgM: null }, flightData: {} });
  const cdx = (parts: string, sections = '') =>
    `<RASAeroDocument><RocketDesign>${parts}</RocketDesign>${sections}</RASAeroDocument>`;
  const tubeXml = '<BodyTube><Length>20</Length><Diameter>4</Diameter></BodyTube>';

  it('S1c-2 reports an independent fore radius lost on reopening', () => {
    const transition: ComponentNode = { type: 'transition', name: 'Reducer', shape: 'conical',
      foreRadius: 0.03, aftRadius: 0.02, length: 0.1 };
    const tree = design(body, transition);
    const back = importCdx1(exportCdx1({ name: 'Reducer test', tree }));
    expect(back.tree.components[0]!.children![1]!['foreRadius']).toBeCloseTo(0.035, 5);
    expect(preview(tree).losses).toContainEqual(expect.stringMatching(/Reducer.*fore radius.*30 mm.*35 mm/));
    expect(preview(design(body, { ...transition, foreRadius: 0.035 })).losses.join(' ')).not.toMatch(/fore radius/);
    expect(preview(design(transition, body)).losses.join(' ')).not.toMatch(/fore radius/);
  });

  it('N8 names the reopened value once when CDX1 geometry changes below display precision', () => {
    const units = { ...INITIAL_UNITS, length: 'in' };
    const notes: string[] = [];
    const tail: ComponentNode = { type: 'transition', name: 'Tail', shape: 'conical',
      foreRadius: 1.0002 / 39.37, aftRadius: 0.02, length: 0.05 };
    const host: ComponentNode = { ...body, outerRadius: 1 / 39.37, length: 10 / 39.37, children: [
      { type: 'podset', instanceCount: 1, radiusMethod: 'coaxial',
        position: { method: 'top', offset: 10.0002 / 39.37 }, children: [tail] },
    ] };
    exportCdx1({ name: 'Tail', tree: design(host), notes, units });
    expect.soft(notes).toContainEqual(expect.stringMatching(/fore radius reopens at 1 in .*slightly smaller/));
    expect(notes).toContainEqual(expect.stringMatching(/front reopens at 10 in .*slightly closer to the nose/));
  });

  it('N8 names the reopened fore radius once across a CDX1 rounding boundary within notice tolerance', () => {
    // At this synthetic size, a one-ULP radius change crosses the four-place inch boundary.
    const outerRadius = 1e12;
    const foreRadius = outerRadius + outerRadius * Number.EPSILON;
    const transition: ComponentNode = { type: 'transition', name: 'Reducer', shape: 'conical',
      foreRadius, aftRadius: 0.02, length: 0.1 };
    const notes: string[] = [];
    const xml = exportCdx1({ name: 'Radius boundary', tree: design({ ...body, outerRadius }, transition), notes });
    const diameters = Array.from(xml.matchAll(/<Diameter>([^<]+)<\/Diameter>/g), match => Number(match[1]));
    expect(diameters[1]).not.toBe(diameters[0]);
    const reopenedFore = diameters[0]! / 39.37 / 2;
    expect(reopenedFore).toBeLessThan(foreRadius);
    expect(noticeEqual(foreRadius, reopenedFore)).toBe(true);
    expect(notes).toContainEqual(expect.stringMatching(/Reducer.*fore radius reopens at .*slightly smaller/));
  });

  it('N8 names the reopened tail station once across a CDX1 rounding boundary within notice tolerance', () => {
    const length = 1e12;
    const offset = length - length * Number.EPSILON;
    const tail: ComponentNode = { type: 'transition', name: 'Tail', shape: 'conical',
      foreRadius: body.outerRadius, aftRadius: 0.02, length: 0.05 };
    const host: ComponentNode = { ...body, length, children: [
      { type: 'podset', instanceCount: 1, radiusMethod: 'coaxial',
        position: { method: 'top', offset }, children: [tail] },
    ] };
    const notes: string[] = [];
    const xml = exportCdx1({ name: 'Tail boundary', tree: design(host), notes });
    const lengthIn = Number(xml.match(/<BodyTube>\s*<PartType>BodyTube<\/PartType>\s*<Length>([^<]+)/)?.[1]);
    expect(lengthIn).not.toBe(Number((offset * 39.37).toFixed(4)));
    expect(lengthIn / 39.37).toBeGreaterThan(offset);
    expect(noticeEqual(offset, lengthIn / 39.37)).toBe(true);
    expect(notes).toContainEqual(expect.stringMatching(/Tail.*front reopens at .*slightly farther from the nose/));
  });

  it('S1c-6/S1c-g2 counts the recreated stage and lug at the CDX1 import boundary', () => {
    const tubes = Array.from({ length: MAX_DESIGN_PARTS - 1 }, (_, i) => ({ ...body, id: `tube-${i}` }));
    const atLimit = design(...tubes);
    expect(preview(atLimit).losses.join(' ')).not.toMatch(/cannot reopen/);
    expect(flatten(importCdx1(exportCdx1({ name: 'At limit', tree: atLimit })).tree.components)).toHaveLength(MAX_DESIGN_PARTS);
    const overLimit = design(...tubes, body);
    const withLug = design({ ...body, children: [{ type: 'launchlug', length: 0.025, outerRadius: 0.003 }] }, ...tubes.slice(1));
    const count = (MAX_DESIGN_PARTS + 1).toLocaleString('en-US');
    for (const tree of [overLimit, withLug]) {
      const notes: string[] = [];
      const xml = exportCdx1({ name: 'Over limit', tree, notes });
      const warning = expect.stringMatching(new RegExp(`${count} parts.*cannot reopen`));
      expect(() => importCdx1(xml)).toThrow(/parts/);
      expect(notes).toContainEqual(warning);
      expect(preview(tree).losses).toContainEqual(warning);
    }
  }, 30000); // load-flaky under the full suite; passes alone (v0.229 integration)

  it('S1c-6/S1c-g2 counts the reconstructed fin can, tail pod, recovery and booster geometry', () => {
    const host: ComponentNode = { ...body, children: [
      { type: 'parachute', deployEvent: 'apogee', diameter: 0.2 },
      { type: 'parachute', deployEvent: 'never', diameter: 0.1 },
      { type: 'podset', instanceCount: 1, radiusMethod: 'coaxial', children: [
        { type: 'transition', foreRadius: 0.035, aftRadius: 0.04, length: 0.015 },
        { type: 'bodytube', outerRadius: 0.04, length: 0.07 },
      ] } as ComponentNode,
      { type: 'podset', instanceCount: 1, radiusMethod: 'coaxial', position: { method: 'top', offset: 0.5 }, children: [
        { type: 'transition', foreRadius: 0.04, aftRadius: 0.03, length: 0.08 },
      ] } as ComponentNode,
    ] };
    const tree = design(host);
    tree.components.push({ type: 'stage', children: [
      { type: 'transition', length: 0.1, foreRadius: 0.04, aftRadius: 0.05 },
      { ...body, id: 'booster-fore', outerRadius: 0.05 },
      { ...body, id: 'booster-aft', outerRadius: 0.05 },
      { type: 'transition', length: 0.1, foreRadius: 0.05, aftRadius: 0.03 },
    ] });
    const roundTrip = importCdx1(exportCdx1({ name: 'Recreated parts', tree }));
    const parts = flatten(roundTrip.tree.components);
    expect(parts).toContainEqual(expect.objectContaining({ type: 'innertube', rasaeroPart: 'fincanliner' }));
    const rebuilt = parts.length;
    expect(rebuilt).toBe(12); // Two stages, can with liner and shoulder, tail pod, one active chute, merged booster body.
    tree.components[0]!.children!.unshift(...Array.from({ length: MAX_DESIGN_PARTS + 1 - rebuilt },
      (_, i) => ({ ...body, id: `tube-${i}` })));
    expect(preview(tree).losses).toContainEqual(expect.stringContaining(`would import as ${(MAX_DESIGN_PARTS + 1).toLocaleString('en-US')} parts`));
  }, 30000); // load-flaky under the full suite; passes alone (v0.229 integration)

  it('S1c-9 round-trips distinct closely spaced Mach keys', () => {
    const first = importCdx1(cdx(tubeXml, '<MachAlt><Item>0.90001, 1000</Item><Item>0.90002, 2000</Item></MachAlt>'));
    const back = importCdx1(exportCdx1({ name: first.name, tree: first.tree, machAlt: first.machAlt }));
    expect(first.machAlt).toHaveLength(2);
    expect(back.machAlt).toEqual(first.machAlt);
  });

  it.each(['BodyTube', 'Transition', 'BoatTail', 'FinCan', 'Booster'])('S1c-13 discloses an omitted direct fin set on %s', tag => {
    const source = cdx(tubeXml + `<${tag}><Fin><Count>3</Count></Fin><Fin><Count>5</Count></Fin></${tag}>`);
    const opened = importCdx1(source);
    const fins = flatten(opened.tree.components).filter(n => n.type.endsWith('finset'));
    expect(fins.map(n => n['finCount'])).toEqual([3]);
    const parent = flatten(opened.tree.components).find(node => node.children?.includes(fins[0]!))!;
    expect(opened.noteTiers).toContainEqual(expect.objectContaining({
      kind: 'I03.ignored-elements', text: expect.stringContaining(`“${parent.name!}” (design part 2): kept the first fin set and omitted 1 additional fin set`),
    }));
  });

  it('W2I r3 S1c-13 distinguishes omitted fin sets on two generically named tubes', () => {
    const tubeWithFins = '<BodyTube><Length>20</Length><Diameter>4</Diameter><Fin/><Fin/></BodyTube>';
    const opened = importCdx1(cdx(tubeWithFins + tubeWithFins));
    expect(opened.noteTiers?.filter(note => note.kind === 'I03.ignored-elements').map(note => note.text)).toEqual([
      expect.stringContaining('“Body tube” (design part 1)'),
      expect.stringContaining('“Body tube” (design part 2)'),
    ]);
  });

  it('S1c-b2 names the reopened station of a recessed single-stage boat tail', () => {
    const tree = design({ ...body, children: [{
      type: 'podset', name: 'Recessed pod', instanceCount: 1, radiusMethod: 'coaxial', position: { method: 'top', offset: 0.4 },
      children: [{ type: 'transition', name: 'Recessed tail', foreRadius: 0.035, aftRadius: 0.025, length: 0.1 }],
    } as ComponentNode] });
    expect(preview(tree).losses).toContainEqual(expect.stringMatching(/Recessed tail.*400 mm.*500 mm.*inline/));
    const opened = importCdx1(exportCdx1({ name: 'Boat tail test', tree }));
    expect(opened.tree.components[0]!.children!.map(n => n.type)).toEqual(['bodytube', 'transition']);
  });

  it('W2I r3 S1c-b2 describes the inline shift with a downstream fin can', () => {
    const tail = { type: 'transition', name: 'Flush tail', foreRadius: 0.035, aftRadius: 0.025, length: 0.1 } as const;
    const host: ComponentNode = { ...body, children: [{
      type: 'podset', instanceCount: 1, radiusMethod: 'coaxial', position: { method: 'top', offset: 0.5 }, children: [tail],
    } as ComponentNode] };
    const aft: ComponentNode = { ...body, id: 'aft', outerRadius: 0.025, children: [{
      type: 'podset', instanceCount: 1, radiusMethod: 'coaxial', position: { method: 'bottom', offset: 0 },
      children: [{ type: 'bodytube', length: 0.2, outerRadius: 0.028 }],
    }] };
    expect(preview(design(host)).losses.join('\n')).not.toMatch(/places the tail inline/);
    const tree = design(host, aft);
    const reopened = importCdx1(exportCdx1({ name: 'Fin can test', tree }));
    const finCan = reopened.tree.components[0]?.children?.at(-1)?.children?.find(n => n.type === 'podset');
    expect(finCan?.['position']).toMatchObject({ method: 'bottom', offset: expect.closeTo(-0.1, 6) });
    expect(preview(tree).losses).toContainEqual(
      expect.stringMatching(/Flush tail.*places the tail inline.*moves the following inline airframe aft by 100 mm/));
  });

  it('W2I r2 S1c-b2 reports only the downstream shift when the saved station matches', () => {
    const host: ComponentNode = { ...body, length: 0.100001, children: [{
      type: 'podset', instanceCount: 1, radiusMethod: 'coaxial', position: { method: 'top', offset: 0.1 },
      children: [{ type: 'transition', name: 'Flush tail', foreRadius: 0.035, aftRadius: 0.025, length: 0.1 }],
    } as ComponentNode] };
    const { losses } = preview(design(host, { ...body, id: 'aft' }));
    expect(losses.join('\n')).not.toMatch(/Flush tail.*front moves/);
    expect(losses).toContainEqual(expect.stringMatching(/Flush tail.*moves .*aft by 100 mm/));
  });

  it.each([0.123, 0.3048])('W2I r3 S1c-b2 compares the serialized flush-tail station for a %s m tube', length => {
    const host: ComponentNode = { ...body, length, children: [{
      type: 'podset', instanceCount: 1, radiusMethod: 'coaxial', position: { method: 'top', offset: length },
      children: [{ type: 'transition', name: 'Flush tail', foreRadius: 0.035, aftRadius: 0.025, length: 0.1 }],
    }] };
    const staged = design(host);
    staged.components.push({ type: 'stage', children: [{ ...body, id: 'booster' }] });
    expect(preview(staged).losses.join('\n')).not.toMatch(/Flush tail.*front moves/);
    const { losses } = preview(design(host, { ...body, id: 'aft' }));
    expect(losses.join('\n')).not.toMatch(/Flush tail.*front moves/);
    expect(losses).toContainEqual(expect.stringMatching(/Flush tail.*moves .*aft by 100 mm/));
  });

  it('S1c-b4 opens a loadable CDX1 simulation with its own mass, nozzle and stored prediction', async () => {
    const row = MOTOR_DB.find(m => hasMassData(m) && m.diameter <= 54 && rasaeroManufacturerAbbrev(m.manufacturerAbbrev))!;
    const sim = (engine: string, weight: number, nozzle: number, altitude: number) =>
      `<Simulation><SustainerEngine>${engine}</SustainerEngine><SustainerLaunchWt>${weight}</SustainerLaunchWt>`
      + `<SustainerNozzleDiameter>${nozzle}</SustainerNozzleDiameter><MaxAltitude>${altitude}</MaxAltitude></Simulation>`;
    const source = cdx(tubeXml, '<SimulationList>' + sim('ZQ9999X  (AT)', 4, 0.5, 1000)
      + sim(`${row.designation}  (${rasaeroManufacturerAbbrev(row.manufacturerAbbrev)})`, 8, 1.5, 2000) + '</SimulationList>');
    const imported = importCdx1(source);
    expect(imported.chosenConfigId).toBe('rasaero-sim-1');
    const resolved = await resolveImportMotors(imported, async (ref) => ref.designation === 'ZQ9999X'
      ? { note: 'unmatched engine', missing: 'database' }
      : { note: '', motor: {
        label: ref.designation,
        spec: { designation: ref.designation, diameter: row.diameter / 1000, length: row.length / 1000,
          cgX: row.length / 2000, ejectionDelay: 5, times: [0, 1], thrusts: [1, 0],
          masses: [row.totalWeightG / 1000, row.totalWeightG / 2000] },
        meta: { label: ref.designation, motorId: row.motorId },
        ignition: { event: 'automatic', delay: 0 },
      } });
    const plan = planImport(imported, resolved, { launch: DEFAULT_CONDITIONS, text: { mass: String, length: String } });
    const second = imported.configs[1]!;
    const stage = plan.snapshot.tree.components[0]!;
    expect(plan.snapshot.activeConfigId).toBe(second.id);
    expect(Object.values(plan.snapshot.mountMotors).map(m => m.spec.designation)).toEqual([Object.values(second.motors)[0]!.designation]);
    expect(stage['nozzleExitDiameter']).toBe(second.nozzles?.[stage.id!]);
    expect(stage['overrideMass']).toBeCloseTo(second.stageMassOverrides![stage.id!]!.overrideMass!, 10);
    expect(plan.note.text).toMatch(/Simulation 1 was not opened.*ZQ9999X/);
    expect(plan.note.text).toMatch(/Simulation 2 was opened/);
    expect(plan.note.text).toMatch(/stored prediction for simulation 2.*2000 ft/);
    expect(plan.note.text).toMatch(/Applied from simulation 2/);
    expect(plan.note.text).toMatch(/Nozzle exit diameter:.*from simulation 2/);
    expect(plan.note.text).not.toMatch(/stored prediction for simulation 1|Applied from simulation 1|Applied WITH the motor still included/);
    expect(plan.snapshot.savedConfigs[0]?.unmatched).toEqual(['ZQ9999X']);
  });

  it('W2I r2 S1c-b10 says the negative pressure reading was ignored and keeps zero quiet', () => {
    const site = (pressure: number) => importCdx1(cdx(tubeXml, `<LaunchSite><Pressure>${pressure}</Pressure></LaunchSite>`));
    expect(site(-2).launch?.pressureHPa).toBeNull();
    expect(site(-2).noteTiers).toContainEqual(expect.objectContaining({
      kind: 'I25.pressure', text: expect.stringMatching(/pressure reading was ignored.*standard pressure for the site altitude/),
    }));
    expect(site(0).noteTiers?.some(n => n.kind === 'I25.pressure')).toBe(false);
  });

  it('W2I r3 S1c-b10 explains the standard-temperature fallback for a rejected reading', () => {
    const opened = importCdx1(cdx(tubeXml, '<LaunchSite><Temperature>-300</Temperature></LaunchSite>'));
    expect(opened.launch?.temperatureC).toBeNull();
    expect(opened.noteTiers).toContainEqual(expect.objectContaining({
      kind: 'I25.temperature', text: expect.stringMatching(/temperature reading was ignored.*standard temperature for the site altitude/),
    }));
  });

  it.each([true, false])('W2I r4 S1c-g1: a stored plugged delay is reported according to Auto delay (%s)', autoDelay => {
    const tree = design(body);
    tree.components.push({ type: 'stage', name: 'Booster', children: [{ ...body, id: 'lower', motorMount: true }] });
    const motors: Parameters<typeof checkFormatLoss>[1]['motors'] = {
      lower: { designation: 'Supported lower', manufacturer: 'AeroTech', diameter: 0.029, length: 0.2,
        delay: Infinity, ...(autoDelay ? { autoDelay: true } : {}) },
    };
    const notes: string[] = [];
    const xml = exportCdx1({ name: 'Charge separation test', tree, motors, notes });
    expect(xml).toContain('<Booster1Engine>');
    expect(xml).toContain('<Booster1SeparationDelay>0</Booster1SeparationDelay>');
    const separationNote = autoDelay ? 'Its charge or separation delay is not kept'
      : 'The plugged motor has no charge, so this stage would not separate';
    expect(notes).toContainEqual(expect.stringContaining(separationNote));
    expect(preview(tree, motors).losses).toContainEqual(expect.stringContaining(separationNote));
    expect(notes.some(note => note.includes('The plugged motor has no charge'))).toBe(!autoDelay);
  });

  it.each([
    ['omitted middle', 'Klima', true, /waits for burnout of the stage immediately below.*would stay unlit on reopening/],
    ['lowest exported', 'Klima', false, /reopens at launch with no delay.*no exported lower engine/],
    ['plugged middle', 'AeroTech', true, /lights as the stage below separates in the \.CDX1.*The lower motor is plugged, so “Upper” would stay unlit in the app/],
  ] as const)('N5 describes charge-relative ignition for %s', (_scenario, maker, hasBottom, timing) => {
    const tree = design({ ...body, id: 'upper' });
    tree.components.push(
      { type: 'stage', children: [{ ...body, id: 'middle' }] },
      { type: 'stage', children: [{ ...body, id: 'bottom' }] },
    );
    const motor = { designation: 'Upper', manufacturer: 'AeroTech', delay: 5, diameter: 0.029, length: 0.1 };
    const motors = {
      upper: { ...motor, ignitionEvent: 'ejectioncharge' as const },
      middle: { ...motor, designation: 'Middle', manufacturer: maker, delay: Infinity },
      ...(hasBottom ? { bottom: { ...motor, designation: 'Bottom' } } : {}),
    };
    const notes: string[] = [];
    const xml = exportCdx1({ name: 'Charge timing', tree, motors, notes });
    expect(xml).toContain('<SustainerIgnitionDelay>0</SustainerIgnitionDelay>');
    for (const lines of [notes, preview(tree, motors).losses]) {
      expect(lines.filter(note => note.startsWith('Motor “Upper”'))).toContainEqual(expect.stringMatching(timing));
      expect(lines.join('\n')).not.toContain('may ignite');
      expect(lines.join('\n')).not.toContain('ignition trigger/timing is not kept');
    }
  });

  it.each([[1, 'Booster1SeparationDelay', 'Booster2Delay'], [2, 'Booster2Delay', 'Booster1SeparationDelay']] as const)(
    'N6 writes zero burnout separation delay for omitted booster %s', (omitted, omittedTag, includedTag) => {
      const tree = design(body);
      for (const i of [1, 2]) tree.components.push({ type: 'stage', separationEvent: 'burnout', separationDelay: 3,
        children: [{ ...body, id: `booster${i}` }] });
      const motor = (i: number) => ({ designation: `Booster ${i}`, manufacturer: i === omitted ? 'Klima' : 'AeroTech' });
      const xml = exportCdx1({ name: 'Booster separation', tree, motors: { booster1: motor(1), booster2: motor(2) } });
      expect(xml).toContain(`<IncludeBooster${omitted}>False</IncludeBooster${omitted}>`);
      expect(xml).toContain(`<${omittedTag}>0</${omittedTag}>`);
      expect(xml).toContain(`<${includedTag}>3</${includedTag}>`);
    },
  );

  it.each([['burnout', 3], ['ejectioncharge', 3], ['ejectioncharge', Infinity]] as const)(
    'S1c-g1 leaves an omitted upper engine without %s timing (lower delay %s)', (ignitionEvent, delay) => {
      const tree = design({ ...body, id: 'upper', motorMount: true });
      tree.components.push({ type: 'stage', children: [{ ...body, id: 'lower', motorMount: true }] });
      const motors: Parameters<typeof checkFormatLoss>[1]['motors'] = {
        upper: { designation: 'Unsupported upper', manufacturer: 'Klima', diameter: 0.018, length: 0.1,
          delay: 3, ignitionEvent, ignitionDelay: 1.5 },
        lower: { designation: 'Supported lower', manufacturer: 'AeroTech', diameter: 0.029, length: 0.2, delay, autoDelay: true },
      };
      const notes: string[] = [];
      const xml = exportCdx1({ name: 'Timer test', tree, motors, notes });
      expect(xml).not.toContain('<SustainerEngine>');
      expect(xml).toContain('<SustainerIgnitionDelay>0</SustainerIgnitionDelay>');
      expect(notes.join(' ')).not.toMatch(/Unsupported upper.*(?:charge-relative ignition|may ignite)/);
      const { losses } = preview(tree, motors);
      expect(losses.join(' ')).toMatch(/no motor that fits.*Unsupported upper.*Choose the motor on RASAero’s Flight Simulation screen/);
      expect(losses.join('\n')).not.toMatch(/Unsupported upper.*(?:charge-relative ignition|ignition trigger|may ignite)/);
    });

  it('BH-6 writes the current name and preserves the rest of Comments', () => {
    const imported = importCdx1(cdx(tubeXml + '<Comments>\n Old &amp; name \nSecond line\nThird line</Comments>'));
    const unchanged = importCdx1(exportCdx1({ name: imported.name, tree: imported.tree }));
    expect(unchanged.tree.provenance?.comment).toBe(imported.tree.provenance?.comment);
    const back = importCdx1(exportCdx1({ name: 'New & better', tree: imported.tree }));
    expect(back.name).toBe('New & better');
    expect(back.tree.provenance?.comment).toBe(`New & better\n${imported.tree.provenance?.comment}`);
  });

  it('W2I r2 BH-6 warns before a generic name reopens under a different filename', async () => {
    const tree = { ...design(body), name: 'Rocket' };
    const xml = exportCdx1({ name: tree.name, tree });
    const opened = await openDesignFile(new TextEncoder().encode(xml).buffer, 'Old_name.CDX1', { presets: [] });
    expect(opened.fileRocketName).toBe('Rocket');
    expect(opened.tree.name).toBe('Old name');
    const filenameWarning = /“Rocket”.*reopens under the filename/;
    expect(preview(tree).losses).toContainEqual(expect.stringMatching(filenameWarning));
    expect(preview({ ...tree, name: 'Plastic Probe' }).losses.join('\n')).not.toMatch(/reopens under the filename/);
  });

  it.each(['', ' \t '])('W2I r2 BH-6 keeps Comments byte-stable with blank name %j', name => {
    const tree = { ...design(body), provenance: { comment: 'Old & note\nSecond line' } };
    const first = exportCdx1({ name, tree });
    const opened = importCdx1(first);
    expect(opened.tree.provenance?.comment).toBe(tree.provenance.comment);
    const second = exportCdx1({ name: opened.name, tree: opened.tree });
    expect(second).toBe(first);
    expect(exportCdx1({ name, tree: opened.tree })).toBe(first);
  });
});

it.each(['', '  '])('S7b-g4 names an unnamed booster in charge-separation export notices (%j)', name => {
  const tree: RocketTree = { components: [0, 1].map(i => ({ type: 'stage', id: `s${i}`, name,
    separationEvent: 'ejection', children: [
      ...(i === 0 ? [{ type: 'nosecone' as const, length: 0.15, aftRadius: 0.03 }] : []),
      { type: 'bodytube', id: `b${i}`, length: 0.5, outerRadius: 0.03, thickness: 0.001 },
    ] })) };
  const notes: string[] = [];
  exportCdx1({ name: 'Timing', tree, motors: { b1: { designation: 'Test', manufacturer: 'AeroTech', delay: Infinity } }, notes });
  expect(notes.find(n => n.includes('separation on the motor’s ejection charge'))).toMatch(/^Stage 2:/);
});

it.each([undefined, 0, 3, Infinity])('r2 discloses only actual charge-separation loss with booster delay %s', delay => {
  const notes: string[] = [];
  const tree: RocketTree = { components: ['Sustainer', 'Booster'].map((name, i) => ({
    type: 'stage', name, id: `s${i}`, separationEvent: 'ejection', children: [
      ...(i === 0 ? [{ type: 'nosecone' as const, length: 0.15, aftRadius: 0.03 }] : []),
      { type: 'bodytube', id: `b${i}`, length: 0.5, outerRadius: 0.03, thickness: 0.001 },
    ],
  })) };
  const motors: NonNullable<Parameters<typeof exportCdx1>[0]['motors']> = delay === undefined ? {} : { b1: { designation: 'Test', manufacturer: 'AeroTech', delay } };
  exportCdx1({ name: 'Timing', tree, motors, notes });
  // A stated charge is written as its time after burnout; only a plugged motor has none to write.
  expect(notes.some(n => n.includes('separation on the motor’s ejection charge'))).toBe(delay === Infinity);
  if (delay === Infinity) expect(notes.join(' ')).toContain('plugged');
});

it('r2 translates a charge-relative upper ignition to the lower delay plus its extra timer', () => {
  const tree: RocketTree = { components: [0, 1].map(i => ({
    type: 'stage', id: `s${i}`, children: [
      ...(i === 0 ? [{ type: 'nosecone' as const, length: 0.15, aftRadius: 0.03 }] : []),
      { type: 'bodytube', id: `b${i}`, length: 0.5, outerRadius: 0.03, thickness: 0.001 },
    ],
  })) };
  const xml = exportCdx1({ name: 'Timers', tree, motors: {
    b0: { designation: 'Test upper', manufacturer: 'AeroTech', ignitionEvent: 'ejectioncharge', ignitionDelay: 1.5 },
    b1: { designation: 'Test lower', manufacturer: 'AeroTech', delay: 3 },
  } });
  // The charge separates the stages 3 s after burnout; RASAero counts the other 1.5 s from there.
  expect(xml).toContain('<Booster1SeparationDelay>3</Booster1SeparationDelay>');
  expect(xml).toContain('<SustainerIgnitionDelay>1.5</SustainerIgnitionDelay>');
  expect(Object.values(importCdx1(xml).motors).map(m => [m.ignitionEvent, m.ignitionDelay])).toEqual([['burnout', 4.5], ['automatic', 0]]);
  const notes: string[] = [];
  exportCdx1({ name: 'Flown Auto timer', tree, motors: {
    b0: { designation: 'Test upper', manufacturer: 'AeroTech', ignitionEvent: 'ejectioncharge', ignitionDelay: 1.5 },
    b1: { designation: 'Test lower', manufacturer: 'AeroTech', delay: 3, autoDelay: true },
  }, notes });
  expect(notes.join(' ')).not.toContain('provisional');
  expect(notes.join(' ')).toContain('Auto');
});

it.each(['38-54 2-stage.CDX1', 'launch-stage-motorless.CDX1', 'Complex.Two-Stage.CDX1'])(
  'HF2 r5 reports the stage mass repair once per import: %s', name => {
    const loaded = importCdx1(fixture(name).replace(/<SustainerLaunchWt>[^<]*</g, '<SustainerLaunchWt>1e100<'));
    expect(loaded.notes.filter(n => /mass override.*over the limit/i.test(n))).toHaveLength(1);
    expect(loaded.configs.flatMap(c => Object.values(c.stageMassOverrides ?? {}))
      .every(v => v.overrideMass === undefined || v.overrideMass <= 1e15)).toBe(true);
  });

it('HF2 reports a child length repair once across RASAero configuration snapshots', () => {
  const loaded = importCdx1(fixture('MESOS_Last_Preflight_File.CDX1').replace(/<Length>[^<]*</, '<Length>100000<'));
  expect(loaded.notes.filter(n => /length.*over the limit/i.test(n))).toHaveLength(1);
});

it('HF2 bounds every RASAero stated launch-weight snapshot', () => {
  const loaded = importCdx1(fixture('MESOS_Last_Preflight_File.CDX1')
    .replace(/<SustainerLaunchWt>[^<]*</g, '<SustainerLaunchWt>1e100<'));
  const masses = loaded.configs.flatMap(c => Object.values(c.stageMassOverrides ?? {}).map(v => v.overrideMass ?? 0));
  expect(masses.length).toBeGreaterThan(0);
  expect(Math.max(...masses)).toBe(1e15);
  expect(loaded.notes.join(' ')).toMatch(/mass.*over the limit/i);
  expect(loaded.notes.find(n => n.startsWith('Applied from simulation')))
    .toContain(`${noticeQuantity('mass', 1e15, INITIAL_UNITS)} applied (file calculation:`);
});

describe('RASAero Modified Barrowman import note', () => {
  const xml = (value?: string) => `<RASAeroDocument><RocketDesign>
    <BodyTube><Length>20</Length><Diameter>3</Diameter></BodyTube>
    ${value === undefined ? '' : `<ModifiedBarrowman>${value}</ModifiedBarrowman>`}
    </RocketDesign></RASAeroDocument>`;
  const modelNotes = (value: string | undefined, aeroChoice?: AeroChoice) =>
    importCdx1(xml(value), { aeroChoice }).notes.filter((note) => note.includes('Modified Barrowman'));

  it.each(['kbf', 'auto', 'supersonic', 'hybrid'] as const)('False + %s gives exactly one historical note', (choice) => {
    expect(modelNotes('False', choice)).toEqual([
      'Modified Barrowman is off in this file. '
      + `When this import began, the app’s aerodynamics model was ${AERO_NAME[choice]}. `
      + 'Classic Extended Barrowman matches this setting. Importing leaves the app’s aerodynamics setting as it was.',
    ]);
  });

  it('False + Classic gives no note', () => {
    expect(modelNotes('False', 'eb')).toEqual([]);
  });

  it.each(['True', undefined, '', '0', 'not-a-boolean', 'False-ish'])('%s gives no note and imports safely', (value) => {
    for (const choice of ['eb', 'kbf', 'auto', 'supersonic', 'hybrid'] as const) {
      expect(modelNotes(value, choice)).toEqual([]);
    }
  });

  it('does not guess the model when the caller supplies no choice', () => {
    expect(modelNotes('False')).toEqual([]);
  });

  it('accepts whitespace/case variations and ignores a flag nested in a component', () => {
    expect(modelNotes(' false ', 'kbf')).toHaveLength(1);
    const nested = xml().replace('</BodyTube>', '<ModifiedBarrowman>False</ModifiedBarrowman></BodyTube>');
    expect(importCdx1(nested, { aeroChoice: 'kbf' }).notes.join(' ')).not.toContain('Modified Barrowman');
  });
});

function flatten(nodes: ComponentNode[]): ComponentNode[] {
  const out: ComponentNode[] = [];
  const walk = (ns: ComponentNode[]) => {
    for (const n of ns) {
      out.push(n);
      walk(n.children ?? []);
    }
  };
  walk(nodes);
  return out;
}

describe('RASAero import — desktop fixture files', () => {
  it('K4 caps engine-carrying imported configurations, excluding engine-less simulations', () => {
    const cdx = (count: number) => `<RASAeroDocument><RocketDesign>
      <BodyTube><PartType>BodyTube</PartType><Length>20</Length><Diameter>3</Diameter></BodyTube>
      </RocketDesign><SimulationList><Simulation/>
      ${'<Simulation><SustainerEngine>J350W  (AT)</SustainerEngine></Simulation>'.repeat(count)}
      </SimulationList></RASAeroDocument>`;
    expect(importCdx1(cdx(256)).configs).toHaveLength(256);
    expect(() => importCdx1(cdx(257)))
      .toThrow('This file would open as more than 256 flight configurations, past the 256 the app will open. Reduce the simulations in RASAero and save it again.');
  });

  it('imports the three-stage rocket as three stages', () => {
    const r = importCdx1(fixture('Three-stage rocket.CDX1'));
    expect(r.tree.components.length).toBe(3);
    expect(r.tree.components.map((s) => s.name)).toEqual(['Sustainer', 'Booster', 'Booster 2']);
    // Every booster stage has a body tube.
    for (const st of r.tree.components.slice(1)) {
      expect((st.children ?? []).some((c) => c.type === 'bodytube')).toBe(true);
    }
  });

  it('imports the complex two-stage design with inch→meter conversion', () => {
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    expect(r.tree.components.length).toBe(2);
    const all = flatten(r.tree.components);
    const nose = all.find((c) => c.type === 'nosecone')!;
    // Tangent Ogive → ogive with shape parameter 1.
    expect(nose['shape']).toBe('ogive');
    // RASAero geometry is inches: every radius must be plausible meters.
    for (const c of all) {
      for (const k of ['aftRadius', 'outerRadius', 'foreRadius']) {
        // Every radius that is present is checked — a NaN, which a typeof test
        // would have let through to here, fails the bound too.
        if (c[k] === undefined) continue;
        expect(c[k]).toBeGreaterThan(0.001);
        expect(c[k]).toBeLessThan(0.5);
      }
    }
    // Fins exist, and fins on the boat tail became freeform.
    expect(all.some((c) => c.type === 'trapezoidfinset')).toBe(true);
    const transitions = all.filter((c) => c.type === 'transition');
    expect(transitions.length).toBeGreaterThan(0);
    expect(transitions.every((t) => t['shape'] === 'conical')).toBe(true);
    const transFins = transitions.flatMap((t) => (t.children ?? []).filter((c) => c.type.endsWith('finset')));
    expect(transFins.every((f) => f.type === 'freeformfinset')).toBe(true);

    // Recovery slots became parachutes with deployment settings.
    const chutes = all.filter((c) => c.type === 'parachute');
    expect(chutes.length).toBe(2);
    expect(chutes.some((c) => c['deployEvent'] === 'apogee')).toBe(true);
    expect(chutes.some((c) => c['deployEvent'] === 'altitude')).toBe(true);

    // Honest notes: mass caveat. Motors now import as flight configurations
    // (see the simulations tests), so the old "add a mount" hint is gone.
    expect(r.notes.join(' ')).toMatch(/no material or wall data/);
    expect(r.notes.join(' ')).not.toMatch(/Motors in the RASAero file/);
  });

  it('imports the show-off design with its launch lug', () => {
    const r = importCdx1(fixture('Show-off.CDX1'));
    const all = flatten(r.tree.components);
    expect(all.some((c) => c.type === 'launchlug')).toBe(true);
  });
});

/**
 * The parts that OVERLAP instead of stacking. RASAero's part list is flat and
 * two of its kinds slide over/into the part they belong to, so they add NO
 * length to the airframe: a `<FinCan>` (a tube over the tube in front of it)
 * and a `<BoatTail>` sitting above a `<Booster>` (recessed into that booster).
 *
 * We used to stack both end to end. Measured with the shipped kernel, that
 * built @Buckeye's MESOS files 160.82 in long against the 147.32 in their own
 * `<Location>` fields imply (+9.2 %), Complex.Two-Stage 74.00 against 65.00
 * (+13.8 %) and Show-off 25.34 against 22.00 (+15.2 %) — with CP, CG and
 * stability all dragged aft with the length, and two phantom DISCONTINUITY
 * warnings at the joints that only existed because of the stacking.
 *
 * A stepped can takes over part of the host's original length. The recessed
 * boat tail stays in an inline pod above the booster.
 */
describe('RASAero import — stepped fin cans and recessed boat tails', () => {
  const IN = 39.37;
  const stageTubes = (stage: ComponentNode) => (stage.children ?? []).filter((c) => c.type === 'bodytube');
  const podsOn = (node: ComponentNode) =>
    (node.children ?? []).filter((c) => (c.type as string) === 'podset');

  it('checks four over-tube FinCan fins against a host rail button at 180°', () => {
    const xml = fixture('Complex.Two-Stage.CDX1').replace(/(<FinCan>[\s\S]*?<Count>)5<\/Count>/,
      (_, prefix: string) => `${prefix}4</Count>`);
    const { tree } = importCdx1(xml);
    const [host, canTube] = stageTubes(tree.components[0]!).slice(-2) as [ComponentNode, ComponentNode];
    const fins = canTube.children!.find(c => c.type.endsWith('finset'))!;
    const hostFins = host.children!.find(c => c.type.endsWith('finset'))!;
    expect(canTube['outerRadius']).toBeGreaterThan(host['outerRadius'] as number);
    expect(fins['finCount']).toBe(4);
    expect(hostFins.name).toBe('Fins');
    expect(fins.name).toBe('Fins');
    host.children!.push({ type: 'railbutton', id: 'rail', angleOffset: Math.PI });
    const findings = railInterferenceFindings(tree).filter(f => f.text.includes('a fin of “Fins”'));
    expect(findings).toHaveLength(1);
    const ids = findings[0]!.parts.map(p => p.id);
    expect(ids).toEqual(expect.arrayContaining(['rail', hostFins.id, fins.id]));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('replaces the covered tube exterior and retains its wall as a liner', () => {
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    const sustainer = r.tree.components[0]!;
    const [host, shoulder, can] = sustainer.children!.slice(-3) as [ComponentNode, ComponentNode, ComponentNode];
    expect(host.type).toBe('bodytube');
    expect(shoulder).toMatchObject({ type: 'transition', name: 'Fin can shoulder', shape: 'conical' });
    expect(can).toMatchObject({ type: 'bodytube', name: 'Fin can tube', rasaeroPart: 'fincan' });
    expect((shoulder['length'] as number) * IN).toBeCloseTo(0.25, 6);
    expect((shoulder['foreRadius'] as number) * 2 * IN).toBeCloseTo(3, 6);
    expect((shoulder['aftRadius'] as number) * 2 * IN).toBeCloseTo(3.25, 6);
    expect((can['length'] as number) * IN).toBeCloseTo(6, 6);
    const liner = can.children!.find(c => c.type === 'innertube')!;
    expect(liner).toMatchObject({ rasaeroPart: 'fincanliner', outerRadius: host['outerRadius'],
      thickness: host['thickness'], position: { method: 'bottom', offset: 0 } });
    expect((liner['length'] as number) * IN).toBeCloseTo(6.25, 6);
    const fins = can.children!.find((c) => c.type === 'trapezoidfinset')!;
    expect(fins['finCount']).toBe(5);
    expect((fins['rootChord'] as number) * IN).toBeCloseTo(6, 6);

    expect(r.notes.join(' ')).toMatch(/fin can replaces the covered end/);
  });

  it('recesses a boat tail into the booster below it', () => {
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    const sustainer = r.tree.components[0]!;
    expect((sustainer.children ?? []).some((c) => c.type === 'transition' && c.name === 'Boat tail'))
      .toBe(false);

    const host = stageTubes(sustainer).at(-1)!;
    const pod = podsOn(host).find((p) => p.name === 'Boat tail pod')!;
    expect(pod).toBeDefined();
    expect(pod['instanceCount']).toBe(1);
    expect(pod['radiusMethod']).toBe('free');
    // TOP / the host tube's own length — BoattailHandler.java:64-65 exactly, so
    // the pod's front sits on the host tube's aft face and the booster below
    // starts at the same station the boat tail does.
    expect(pod.position?.method).toBe('top');
    expect(pod.position?.offset).toBeCloseTo(host['length'] as number, 12);
    expect((pod.children ?? []).map((c) => [c.type, c.name])).toEqual([['transition', 'Boat tail']]);

    expect(r.notes.join(' ')).toMatch(/boat tail slides inside the booster below it.*pod on “Fin can tube”/);
  });

  it('a boat tail behind a fin can still narrows from the FIN CAN’s diameter', () => {
    // The fore radius of a .CDX1 transition is implicit — it comes from the
    // part in front of it. Once the fin can moved into a pod, the preceding
    // stage-level SIBLING became the host tube the can covers, and taking the
    // radius from there quietly shrank the boat tail's front: measured,
    // Complex.Two-Stage went 3.25 → 3.00 in and MESOS_Last_Preflight_File
    // 3.21 → 3.15 in, both contradicting the files' own <BoatTail><Diameter>.
    // The importer therefore tracks the airframe radius AT the station, which
    // the fin can updates even though it adds no length.
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    const bt = flatten(r.tree.components).find((c) => c.name === 'Boat tail')!;
    expect((bt['foreRadius'] as number) * 2 * IN).toBeCloseTo(3.25, 4); // the file's own <Diameter>
    expect((bt['aftRadius'] as number) * 2 * IN).toBeCloseTo(2.75, 4);
  });

  it('leaves a single-stage boat tail inline (no booster to recess into)', () => {
    // Desktop pod-ises EVERY boat tail; we deliberately do not. It is
    // numerically free either way (ARCAS-Long - 2 measures 53.5001 in /
    // CG 37.4201 / CP 40.6627 / 1.4412 cal both ways), but TreeSchematic
    // computes the drawing's total length from the TOP-LEVEL chain only, so a
    // pod hanging past its host tube would draw off the canvas edge and
    // mis-scale the whole schematic. With a booster below it the pod can never
    // overhang, which is why the rule is narrowed to that case.
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    const sustainer = r.tree.components[0]!;
    expect(r.tree.components.length).toBe(1);
    expect((sustainer.children ?? []).some((c) => c.type === 'transition' && c.name === 'Boat tail'))
      .toBe(true);
    expect(flatten(r.tree.components).some((c) => (c.type as string) === 'podset')).toBe(false);
  });

  it('mounts the sustainer motor at the aft face of the stepped can', () => {
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    const [host, mount] = stageTubes(r.tree.components[0]!).slice(-2) as [ComponentNode, ComponentNode];
    expect(mount.name).toBe('Fin can tube');
    expect(mount['motorMount']).toBe(true);
    expect(r.motors[mount.id!]!.designation).toBe('J90W');
    expect(host['motorMount']).toBeUndefined();
  });

  it('reports a booster whose stored <Location> disagrees with the parts above it', () => {
    // READ-ONLY. <Booster><Location> is the shoulder start, which is exactly
    // the running station once the overlapping parts stop inflating it. Across
    // the corpus it agrees everywhere except ThreeCarbYen-2018's second
    // booster, whose stored value sits one shoulder length ahead of the stack —
    // a <Location> RASAero never reflowed. Positioning from it would silently
    // move that design, so we say so and build from the parts.
    const stale = `<?xml version="1.0"?><RASAeroDocument><RocketDesign>
      <NoseCone><PartType>NoseCone</PartType><Length>10</Length><Diameter>3</Diameter>
        <Shape>Tangent Ogive</Shape><Location>0</Location></NoseCone>
      <BodyTube><PartType>BodyTube</PartType><Length>20</Length><Diameter>3</Diameter>
        <Location>10</Location></BodyTube>
      <Booster><PartType>Booster</PartType><Length>15</Length><Diameter>3</Diameter>
        <InsideDiameter>3</InsideDiameter><ShoulderLength>2</ShoulderLength>
        <Location>28</Location></Booster>
      </RocketDesign></RASAeroDocument>`;
    const bad = importCdx1(stale);
    expect(bad.notes.join(' ')).toMatch(/Booster: the file says it starts at 711\.201 mm \(28 in\), but the parts above it add up to 762\.002 mm \(30 in\)/);

    // …and it stays quiet on the files that agree, which is every other one.
    for (const name of ['Complex.Two-Stage.CDX1', 'Show-off.CDX1', 'Three-stage rocket.CDX1',
      'launch-stage-motorless.CDX1']) {
      expect(importCdx1(fixture(name)).notes.join(' '), name).not.toMatch(/but the parts above it add up to/);
    }
  });

  it('MEASURED: the kernel builds each fixture at the length its own file states', async () => {
    // Exact, re-measured with the shipped kernel — not tolerances to tune.
    // Complex.Two-Stage and Show-off MOVE (74.00 → 65.00 in and 25.34 → 22.00);
    // the other three are the regression control and must not budge.
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    const expected: [string, number][] = [
      ['Complex.Two-Stage.CDX1', 1.651003302], // 65.0000 in — was 74.0000
      ['Show-off.CDX1', 0.558801118], //           22.0000 in — was 25.3400
      ['ARCAS-Long - 2.CDX1', 1.358902718], //     53.5000 in — unchanged
      ['Three-stage rocket.CDX1', 0.560020320], // 22.0480 in — unchanged
      ['launch-stage-motorless.CDX1', 2.400304801], // 94.5000 in — unchanged
    ];
    for (const [name, lengthM] of expected) {
      resetEngine();
      const info = OrkRocket.buildTree(engineTree(importCdx1(fixture(name)).tree)).staticInfo();
      expect(info.length, name).toBeCloseTo(lengthM, 8);
    }
  }, 120000);

  it('MEASURED: the phantom joint warnings the stacking invented are gone', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    resetEngine();
    const complex = OrkRocket.buildTree(engineTree(importCdx1(fixture('Complex.Two-Stage.CDX1')).tree))
      .staticInfo().warningTexts;
    expect(complex.some((w) => /DISCONTINUITY/.test(w) && /Fin can|Boat tail/.test(w))).toBe(false);
    expect(complex.some((w) => /PODSET_OVERLAP/.test(w) && /Fin can/.test(w))).toBe(false);

    resetEngine();
    const showoff = OrkRocket.buildTree(engineTree(importCdx1(fixture('Show-off.CDX1')).tree))
      .staticInfo().warningTexts;
    expect(showoff.some((w) => /DISCONTINUITY/.test(w))).toBe(false);
  }, 120000);
});

describe('RASAero fin-can round trips', () => {
  const IN = 39.37;
  const tubeXml = '<BodyTube><Length>20</Length><Diameter>3</Diameter></BodyTube>';
  const canXml = '<FinCan><Length>4</Length><Diameter>3.2</Diameter>';
  const design = (parts: string) => `<RASAeroDocument><RocketDesign>${parts}</RocketDesign></RASAeroDocument>`;
  const fields = ['Length', 'Diameter', 'InsideDiameter', 'ShoulderLength', 'Location', 'Offset'];
  const allCanFields = (xml: string) => Array.from(parseXml(xml, 'RASAero').querySelectorAll('FinCan'),
    can => fields.map(field => Number(can.querySelector(`:scope > ${field}`)!.textContent)));
  const canFields = (xml: string) => allCanFields(xml)[0];
  const lossesFor = (tree: RocketTree) => checkFormatLoss('cdx1', { tree, launch: DEFAULT_CONDITIONS, motors: {},
    configs: [], activeConfigId: null, flightData: {}, measured: { massKg: null, cgM: null } }).losses;
  const fitMotor = (designation: string, diameterMm: number, lengthMm: number): MountMotor => ({
    label: designation, meta: { label: designation }, ignition: { event: 'automatic', delay: 0 },
    spec: { designation, diameter: diameterMm / 1000, length: lengthMm / 1000, ejectionDelay: 0, cgX: lengthMm / 2000,
      times: [0, 1], thrusts: [1, 1], masses: [1, 1] },
  });
  const canFixtures = readdirSync(join(here, '__fixtures__')).filter(name => /\.CDX1$/i.test(name)
    && fixture(name).includes('<FinCan>'));

  it('Dec21:S13b-1 preserves a stepped fin can and its liner through .rkt and back to .CDX1', async () => {
    const name = 'MESOS_Last_Preflight_File.CDX1';
    const original = importCdx1(fixture(name));
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    resetEngine();
    const built = OrkRocket.buildTree(engineTree(original.tree));
    const compInfo = rktComponentInfo(original.tree, id => built.componentInfo(id));
    const rkt = exportRkt({ name, tree: original.tree, compInfo });
    const reopened = importRkt(rkt);
    const parts = cdx1WrittenParts(reopened.tree);
    expect([...parts.steppedCans]).toHaveLength(1);
    expect([...parts.canLiners]).toHaveLength(1);
    const actual = canFields(exportCdx1({ name, tree: reopened.tree }))!;
    const expected = canFields(exportCdx1({ name, tree: original.tree }))!;
    expect(actual).toEqual(expected.map(value => expect.closeTo(value, 9)));
    const tags = /(<mmrsim-rasaero-part>)(fincan|fincanliner)(<\/mmrsim-rasaero-part>)/g;
    for (const invalidMarker of [() => 'other', (part: string) => part === 'fincan' ? 'fincanliner' : 'fincan']) {
      const invalid = importRkt(rkt.replaceAll(tags, (_, start: string, part: string, end: string) => start + invalidMarker(part) + end));
      const tubes = flatten(invalid.tree.components).filter(n => n.name === 'Fin can tube' || n.name === 'Fin can liner');
      expect(tubes.map(n => n.type).sort()).toEqual(['bodytube', 'innertube']);
      for (const tube of tubes) expect(tube).not.toHaveProperty('rasaeroPart');
      expect([...cdx1WrittenParts(invalid.tree).steppedCans]).toHaveLength(0);
    }
  });

  it.each(canFixtures)('keeps the fin-can fields and host fin location in %s through .ork and .CDX1', name => {
    const original = fixture(name);
    const loaded = importCdx1(original);
    if (name === 'Complex.Two-Stage.CDX1') {
      // The strict booster writer refuses the fixture's widening aft flare.
      expect(() => exportCdx1({ name, tree: loaded.tree })).toThrow(/transitions/);
      const booster = loaded.tree.components[1]!;
      expect(booster.children!.at(-1)!.type).toBe('transition');
      booster.children!.pop();
    }
    const { tree } = importOrk(exportOrk({ name, tree: loaded.tree }));
    const parts = cdx1WrittenParts(tree);
    expect([...parts.steppedCans].map(n => n.name)).toEqual(['Fin can tube']);
    expect([...parts.canLiners].map(n => n.name)).toEqual(['Fin can liner']);
    const saved = exportCdx1({ name, tree });
    expect(canFields(saved)).toEqual(canFields(original));
    const hostFinLocation = (xml: string) => {
      const parts = Array.from(parseXml(xml, 'RASAero').querySelector('RocketDesign')!.children);
      return parts[parts.findIndex(part => part.tagName === 'FinCan') - 1]?.querySelector('Fin > Location')?.textContent;
    };
    expect(hostFinLocation(saved)).toBe(hostFinLocation(original));
    const reopened = importCdx1(saved);
    expect(canFields(exportCdx1({ name, tree: reopened.tree }))).toEqual(canFields(original));
    expect(cdx1WrittenParts(reopened.tree).canLiners.size).toBe(1);
  });

  it('rejects uppercase .ork fin-can markers and keeps valid markers before an invalid repeat', () => {
    const loaded = importCdx1(design(tubeXml + canXml + '</FinCan>'));
    const saved = exportOrk({ name: loaded.name, tree: loaded.tree });
    const markers = (xml: string) => flatten(importOrk(xml).tree.components).flatMap(n => n['rasaeroPart'] ?? []);
    const repeated = saved.replace(/<rasaeropart>[^<]+<\/rasaeropart>/g, '$&<rasaeropart>bogus</rasaeropart>');
    const uppercase = saved.replace(/<rasaeropart>([^<]+)<\/rasaeropart>/g,
      (_, value: string) => `<rasaeropart>${value.toUpperCase()}</rasaeropart>`);
    expect(markers(repeated)).toEqual(['fincan', 'fincanliner']);
    expect(markers(uppercase)).toEqual([]);
  });

  it('keeps the MESOS stated launch weights on their original basis', () => {
    const { tree } = importCdx1(fixture('MESOS_Last_Preflight_File.CDX1'));
    const weights = tree.components.map(stage => (stage[STATED_STAGE_FIGURES] as StatedStageFigures).launchKg!);
    expect(weights[0]! * 2.20462262).toBeCloseTo(23.31, 8);
    expect((weights[0]! + weights[1]!) * 2.20462262).toBeCloseTo(87.05, 8);
  });

  it('keeps a shoulderless can inside the flush tolerance and uses a pod outside it or when the host is too short', () => {
    const input = (loc: number, length = 4) => importCdx1(design(tubeXml + canXml.replace('>4<', `>${length}<`)
      + `<Location>${loc}</Location><Offset>-${length}</Offset></FinCan>`));
    const stepped = input(20.001);
    expect(stepped.tree.components[0]!.children!.map(c => c.type)).toEqual(['bodytube', 'bodytube']);
    expect(canFields(exportCdx1({ name: stepped.name, tree: stepped.tree }))).toEqual([4, 3.2, 3, 0, 20, -4]);
    for (const legacy of [input(20.0011), input(20, 20), input(20, 21)]) {
      expect(legacy.tree.components[0]!.children!.map(c => c.type)).toEqual(['bodytube']);
      expect(legacy.tree.components[0]!.children![0]!.children![0]!.type).toBe('podset');
      expect(cdx1WrittenParts(legacy.tree).canLiners.size).toBe(0);
      expect(exportCdx1({ name: legacy.name, tree: legacy.tree })).toContain('<FinCan>');
    }
  });

  it('keeps the assumed guide at the shortened host midpoint and recomputes the lug separation', () => {
    const equipment = '<LaunchLugDiameter>0.25</LaunchLugDiameter><LaunchLugLength>0.5</LaunchLugLength>'
      + '<RailGuideDiameter>0.4</RailGuideDiameter><RailGuideHeight>0.2</RailGuideHeight>';
    const loaded = importCdx1(design(tubeXml.replace('</BodyTube>', equipment + '</BodyTube>')
      + canXml + '<ShoulderLength>1</ShoulderLength></FinCan>'));
    const saved = exportCdx1({ name: loaded.name, tree: loaded.tree });
    const writtenEquipment = parseXml(saved, 'RASAero').querySelector('BodyTube')!;
    expect(writtenEquipment.querySelector('LaunchLugLength')?.textContent).toBe('0.5');
    expect(writtenEquipment.querySelector('RailGuideHeight')?.textContent).toBe('0.2');
    const host = loaded.tree.components[0]!.children![0]!;
    const lug = host.children!.find(c => c.type === 'launchlug')!;
    const guide = host.children!.find(c => c['rasaeroHardware'] === 'railguide')!;
    expect(host['length']).toBeCloseTo(15 / IN, 10);
    expect(lug.position).toEqual({ method: 'top', offset: 0.0254 });
    expect(lug['instanceSeparation']).toBeCloseTo(14.5 / IN - 0.0508, 10);
    expect(guide.position).toEqual({ method: 'middle', offset: 0 });
  });

  it('keeps unplaced hardware at the shortened host midpoint without warning of a guide or shoe wake', () => {
    const nose = '<NoseCone><Length>10</Length><Diameter>3</Diameter></NoseCone>';
    const hostXml = '<BodyTube><Length>12</Length><Diameter>3</Diameter>'
      + '<RailGuideDiameter>0.5</RailGuideDiameter><RailGuideHeight>0.5</RailGuideHeight><LaunchShoeArea>0.25</LaunchShoeArea>'
      + '<Protuberance><StreamlinedNoBaseDrag>0.25</StreamlinedNoBaseDrag></Protuberance></BodyTube>';
    const fin = '<Fin><Count>3</Count><Chord>4</Chord><TipChord>2</TipChord><Span>3</Span>'
      + '<SweepDistance>1</SweepDistance><Location>4</Location></Fin>';
    const { tree } = importCdx1(design(nose + hostXml + canXml + fin + '</FinCan>'));
    const host = tree.components[0]!.children![1]!;
    expect(host['length']).toBeCloseTo(8 / IN, 10);
    expect(host.children).toHaveLength(3);
    for (const child of host.children!) expect(child.position).toEqual({ method: 'middle', offset: 0 });
    expect(wakeShadowWarnings(tree).join('\n')).not.toMatch(/RASAero rail guides|RASAero launch shoes/);
    // A known aft shift would put the hardware close enough to shadow the fins.
    host.children!.find(c => c['rasaeroHardware'] === 'railguide')!.position!.offset = 2 / IN;
    expect(wakeShadowWarnings(tree).join('\n')).toContain('RASAero rail guides');
  });

  it.each([[1, 0.25], [2, 0]])('bounds a %s in lug pair on a shortened 1.5 in host', (length, margin) => {
    const hostXml = '<BodyTube><Length>6</Length><Diameter>3</Diameter>'
      + `<LaunchLugDiameter>0.25</LaunchLugDiameter><LaunchLugLength>${length}</LaunchLugLength></BodyTube>`;
    const { tree } = importCdx1(design(hostXml + canXml.replace('>4<', '>4.5<') + '</FinCan>'));
    const host = tree.components[0]!.children![0]!;
    const lug = host.children![0]!;
    expect(host['length']).toBeCloseTo(1.5 / IN, 10);
    expect(lug.position?.method).toBe('top');
    expect(lug.position?.offset).toBeCloseTo(margin / IN, 10);
    expect(lug['instanceSeparation']).toBe(0);
  });

  it('round-trips a second consecutive fin can as a pod on the first', () => {
    const first = canXml.replace('>4<', '>6<') + '<ShoulderLength>1</ShoulderLength><Location>20</Location><Offset>-6</Offset></FinCan>';
    const second = '<FinCan><Length>2</Length><Diameter>3.4</Diameter><ShoulderLength>0.5</ShoulderLength>'
      + '<Location>20</Location><Offset>-2</Offset></FinCan>';
    const assertParts = (tree: RocketTree) => {
      const chain = tree.components[0]!.children!;
      expect(chain.map(n => n.type)).toEqual(['bodytube', 'transition', 'bodytube']);
      const can = chain[2]!;
      expect(can['length']).toBeCloseTo(6 / IN, 10);
      expect(can.children?.find(n => n['rasaeroPart'] === 'fincanliner')?.['length']).toBeCloseTo(7 / IN, 10);
      const pod = can.children?.find(n => n.type === 'podset');
      expect(pod?.position).toEqual({ method: 'bottom', offset: 0 });
      expect(pod?.children?.at(-1)?.['length']).toBeCloseTo(2 / IN, 10);
    };
    const loaded = importCdx1(design(tubeXml + first + second));
    assertParts(loaded.tree);
    const saved = exportCdx1({ name: loaded.name, tree: loaded.tree });
    expect(allCanFields(saved)).toEqual([[6, 3.2, 3, 1, 20, -6], [2, 3.4, 3.2, 0.5, 20, -2]]);
    assertParts(importCdx1(saved).tree);
  });

  it('treats negative fin-can shoulder length as zero', () => {
    const { tree } = importCdx1(design(tubeXml + canXml + '<ShoulderLength>-1</ShoulderLength></FinCan>'));
    const chain = tree.components[0]!.children!;
    expect(chain.map(n => n.type)).toEqual(['bodytube', 'bodytube']);
    expect(chain[0]!['length']).toBeCloseTo(16 / IN, 10);
    expect(chain[1]!.children?.[0]?.['length']).toBeCloseTo(4 / IN, 10);
  });

  it('ignores an out-of-range inside diameter when the can has no shoulder', () => {
    const { tree } = importCdx1(design(tubeXml + canXml + '<InsideDiameter>4</InsideDiameter></FinCan>'));
    expect(tree.components[0]!.children!.map(n => n.type)).toEqual(['bodytube', 'bodytube']);
  });

  it.each([
    ['zero covered length', 0, 3.2, 3, 0],
    ['negative can length', -1, 3.2, 3, 3],
    ['can narrower than the host', 4, 2.9, 2.8, 1],
    ['inside diameter wider than the can', 4, 3.2, 3.5, 1],
  ])('uses pod geometry for %s', (_reason, length, diameter, inside, shoulder) => {
    const can = `<FinCan><Length>${length}</Length><Diameter>${diameter}</Diameter>`
      + `<InsideDiameter>${inside}</InsideDiameter><ShoulderLength>${shoulder}</ShoulderLength></FinCan>`;
    const { tree } = importCdx1(design(tubeXml + can));
    const chain = tree.components[0]!.children!;
    expect(chain.map(n => n.type)).toEqual(['bodytube']);
    expect(chain[0]!['length']).toBeCloseTo(20 / IN, 10);
    expect(chain[0]!.children?.[0]?.type).toBe('podset');
  });

  it.each(['marker', 'narrow can', 'narrowing shoulder', 'shoulder mismatch', 'shoulder fins'])('exports plain parts when an edit breaks the pattern: %s', edit => {
    const loaded = importCdx1(design(tubeXml + canXml + '<ShoulderLength>1</ShoulderLength></FinCan>'));
    const [host, shoulder, can] = loaded.tree.components[0]!.children! as [ComponentNode, ComponentNode, ComponentNode];
    const losses = () => lossesFor(loaded.tree).join('\n');
    expect(losses()).not.toMatch(/Fin can liner|Inner parts \(inner tubes\)/);
    expect(lossesFor(loaded.tree).find(note => note.startsWith('Component and stage names')) ?? '').not.toContain('Fin can tube');
    if (edit === 'marker') delete can['rasaeroPart'];
    if (edit === 'narrow can') {
      const radius = (host['outerRadius'] as number) - 0.001;
      can['outerRadius'] = radius;
      shoulder['aftRadius'] = radius;
      shoulder['foreRadius'] = radius - 0.001;
    }
    if (edit === 'narrowing shoulder') shoulder['foreRadius'] = (can['outerRadius'] as number) + 0.001;
    if (edit === 'shoulder mismatch') shoulder['aftRadius'] = (can['outerRadius'] as number) + 0.001;
    if (edit === 'shoulder fins') shoulder.children = [{ type: 'trapezoidfinset' }];
    const saved = exportCdx1({ name: loaded.name, tree: loaded.tree });
    expect(saved).not.toContain('<FinCan>');
    expect((saved.match(/<BodyTube>/g) ?? [])).toHaveLength(2);
    expect(saved).toContain('<Transition>');
    expect(losses()).toMatch(/Inner parts \(inner tubes\)/);
  });

  it('refuses an edited non-conical fin-can shoulder', () => {
    const loaded = importCdx1(design(tubeXml + canXml + '<ShoulderLength>1</ShoulderLength></FinCan>'));
    loaded.tree.components[0]!.children![1]!['shape'] = 'ogive';
    expect(() => exportCdx1({ name: loaded.name, tree: loaded.tree })).toThrow(/transitions must be conical/);
  });

  it.each([
    ['radius', { outerRadius: 0.03 }],
    ['length', { length: 0.14 }],
    ['position method', { position: { method: 'top', offset: 0 } }],
    ['position offset', { position: { method: 'bottom', offset: 0.002 } }],
    ['radial position', { radialPosition: 0.001 }],
    ['cluster', { cluster: '3-ring' }],
    ['fill', { filled: true }],
    ['children', { children: [{ type: 'masscomponent', id: 'liner-mass' }] }],
    ['thickness', { thickness: 0.005 }],
    ['material', { materialName: 'Fiberglass' }],
    ['density', { density: 1850 }],
  ])('discloses a liner edit to %s as CDX1 format loss', (_field, edit) => {
    const { tree } = importCdx1(design(tubeXml + canXml + '<ShoulderLength>1</ShoulderLength></FinCan>'));
    const liner = tree.components[0]!.children!.at(-1)!.children!.find(n => n['rasaeroPart'] === 'fincanliner')!;
    Object.assign(liner, edit);
    const notes = lossesFor(tree).join('\n');
    expect(cdx1WrittenParts(tree).canLiners.size).toBe(0);
    expect(notes).toMatch(/Inner parts \(inner tubes(?:, mass objects)?\)/);
    expect(notes).toMatch(/Materials and walls[^\n]*“Fin can liner”/);
  });

  it.each([
    ['the remaining host', 1e-6, 4 / IN, 4 / IN],
    ['the covered section', 16 / IN, 1e-6, 0],
  ])('discloses liner loss when CDX1 precision removes %s', (_part, hostLength, canLength, linerLength) => {
    const loaded = importCdx1(design(tubeXml + canXml + '</FinCan>'));
    const [host, can] = loaded.tree.components[0]!.children!;
    host!['length'] = hostLength;
    can!['length'] = canLength;
    can!.children![0]!['length'] = linerLength;
    const saved = exportCdx1({ name: loaded.name, tree: loaded.tree });
    expect(cdx1WrittenParts(importCdx1(saved).tree).canLiners.size).toBe(0);
    expect(lossesFor(loaded.tree).join('\n')).toMatch(/Inner parts \(inner tubes\)/);
  });

  it.each(['Complex.Two-Stage.CDX1', 'Show-off.CDX1'])('estimates the same motor room as the flush pod in %s', name => {
    const source = fixture(name);
    const { tree } = importCdx1(source);
    const legacy = importCdx1(source.replace(/(<FinCan>[\s\S]*?<Offset>)([^<]+)/,
      (_, prefix: string, offset: string) => prefix + (Number(offset) + 0.01)));
    const can = tree.components[0]!.children!.find(n => n['rasaeroPart'] === 'fincan')!;
    const host = legacy.tree.components[0]!.children!.find(n => n.children?.some(p => p.name === 'Fin can'))!;
    host.children!.find(p => p.name === 'Fin can')!.position!.offset = 0;
    const room = estimateMotorRoom(tree, can.id!);
    const previous = estimateMotorRoom(legacy.tree, host.id!);
    expect(room?.lengthM).toBeCloseTo(previous!.lengthM, 10);
    expect(room?.limitedBy).toBe(previous!.limitedBy);
    expect(room!.lengthM).toBeGreaterThan(can['length'] as number);
  });

  const minimumDiameterCan = (diameter = 2.40) => importCdx1(design(
    '<BodyTube><Length>30</Length><Diameter>2.26</Diameter></BodyTube>'
    + `<FinCan><Length>6</Length><Diameter>${diameter}</Diameter><ShoulderLength>0.5</ShoulderLength></FinCan>`)).tree;

  it.each([2.40, 2.50])('checks a 54 mm case through both assumed walls on a %s in stepped can', diameter => {
    const tree = minimumDiameterCan(diameter);
    const can = tree.components[0]!.children!.at(-1)!;
    const motor = fitMotor('54 mm case', 54, 326);
    expect(measureMotorRoom(tree, can.id!, motor.spec.diameter)?.lengthM).toBeCloseTo(30 / IN, 10);
    expect(motorFitWarnings(tree, [[can.id!, motor]])).toEqual([]);
  });

  it.each([
    ['a measured fin can', { boreAssumed: false }],
    ['an assumed-bore tube without the can marker', { rasaeroPart: undefined }],
  ])('keeps the restrictive forward bore for %s', (_kind, edit) => {
    const tree = minimumDiameterCan();
    const can = tree.components[0]!.children!.at(-1)!;
    Object.assign(can, edit);
    expect(measureMotorRoom(tree, can.id!, 0.054)).toMatchObject({ limitedBy: 'Fin can shoulder' });
    expect(measureMotorRoom(tree, can.id!, 0.054)!.lengthM).toBeLessThan(0.326);
  });

  it('keeps a measured host wall as a real motor obstruction', () => {
    const tree = minimumDiameterCan();
    const [host, , can] = tree.components[0]!.children!;
    host!['boreAssumed'] = false;
    expect(measureMotorRoom(tree, can!.id!, 0.054)).toMatchObject({ limitedBy: 'Body tube' });
  });

  it('limits the unloaded estimate when the measured host has no open bore', () => {
    const { tree } = importCdx1(design(tubeXml + canXml + '</FinCan>'));
    const [host, can] = tree.components[0]!.children!;
    host!['boreAssumed'] = false;
    host!['thickness'] = host!['outerRadius'];
    expect(estimateMotorRoom(tree, can!.id!)).toMatchObject({ limitedBy: 'Body tube' });
  });

  it.each([
    ['a measured wall', { thickness: 0.003 }, 0.054],
    ['an ogive shape', { shape: 'ogive' }, 0.054],
    ['an aft radius that no longer meets the can', { aftRadius: 0.029 }, 0.054],
    ['a profile that widens going forward', { foreRadius: 0.035 }, 0.0585],
  ])('keeps the shoulder wall when it has %s', (_kind, edit, diameter) => {
    const tree = minimumDiameterCan();
    const [, shoulder, can] = tree.components[0]!.children!;
    Object.assign(shoulder!, edit);
    expect(measureMotorRoom(tree, can!.id!, diameter)).toMatchObject({ limitedBy: 'Fin can shoulder' });
  });

  it('matches the flush pod mass, CG and inertias to 1e-9 relative', async () => {
    const { OrkRocket } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    const shape = tubeXml + canXml + '<ShoulderLength>1</ShoulderLength>';
    const stepped = importCdx1(design(shape + '</FinCan>')).tree;
    const legacy = importCdx1(design(shape + '<Location>21</Location><Offset>-4</Offset></FinCan>')).tree;
    const pod = legacy.components[0]!.children![0]!.children![0]!;
    expect(pod.type).toBe('podset');
    pod.position!.offset = 0;
    const compare = (tree: RocketTree) => {
      const rocket = OrkRocket.buildTree(engineTree(tree));
      try { return rocket.staticInfo(); } finally { rocket.release(); }
    };
    const actual = compare(stepped);
    const expected = compare(legacy);
    for (const key of ['massEmpty', 'cgEmpty', 'rotationalInertiaEmpty', 'longitudinalInertiaEmpty'] as const) {
      expect(Math.abs(actual[key] / expected[key] - 1), key).toBeLessThan(1e-9);
    }
  });

  it.each([
    ['Complex.Two-Stage.CDX1', 1, 0.941, 0.950],
    ['Show-off.CDX1', (1 / 2.73) ** 2, 0.950, 0.958],
    ['MESOS_Last_Preflight_File.CDX1', (3.75 / 4.68) ** 2, 0.964, 0.970],
  ] as const)('uses exposed base area and removes covered friction in %s', async (name, areaRatio, classicRatio, modifiedRatio) => {
    const { OrkRocket } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    const xml = fixture(name);
    const stepped = importCdx1(xml);
    const legacy = importCdx1(xml.replace(/(<FinCan>[\s\S]*?<Offset>)([^<]+)/,
      (_, prefix: string, offset: string) => prefix + (Number(offset) + 0.01)));
    const pod = flatten(legacy.tree.components).find(n => n.type === 'podset' && n.name === 'Fin can')!;
    pod.position!.offset = 0;
    const fitNotes = (result: typeof stepped, configIndex: number) => {
      // The MESOS curve headers in statedLaunchWeight.test.ts supply the
      // dimensions that the shipped catalogue lacks.
      const mesosMotors = new Map([['M787', fitMotor('M787', 75, 954)], ['O4374', fitMotor('O4374', 114, 1508)]]);
      const mounts = Object.entries(result.configs[configIndex]!.motors).flatMap<readonly [string, MountMotor]>(([id, ref]) => {
        const known = name === 'MESOS_Last_Preflight_File.CDX1' ? mesosMotors.get(ref.designation) : undefined;
        if (known) return [[id, known]];
        const entry = findDbMotor(ref.designation);
        return entry ? [[id, fitMotor(ref.designation, entry.diameter, entry.length)]] : [];
      });
      if (name === 'MESOS_Last_Preflight_File.CDX1') expect(mounts.map(([, motor]) => motor.label)).toEqual(['M787', 'O4374']);
      const fit = motorFitWarnings(result.tree, mounts);
      return fit.map(w => ({ key: w.key, motor: w.sources?.at(-1)?.name, evidence: 'motorFit' in w ? w.motorFit : undefined }));
    };
    stepped.configs.forEach((_, index) => {
      const prior = fitNotes(legacy, index);
      for (const warning of fitNotes(stepped, index)) {
        expect(prior, JSON.stringify(warning)).toContainEqual(warning);
      }
    });
    const mach = 0.3;
    const law = 0.12 + 0.13 * mach * mach;
    for (const model of ['classic', 'kbf', 'supersonic']) {
      const sweep = (tree: RocketTree) => {
        const rocket = OrkRocket.buildTree(engineTree(tree));
        try {
          rocket.setRogersModifiedBarrowman(model === 'kbf');
          rocket.setSupersonicAero(model === 'supersonic');
          return rocket.dragSweep({ machMin: mach, machMax: mach, machStep: 1 }).powerOff;
        } finally {
          rocket.release();
        }
      };
      const actual = sweep(stepped.tree);
      const before = sweep(legacy.tree);
      expect(actual.base[0]! / (law * areaRatio), model).toBeCloseTo(1, 9);
      expect(Math.abs(actual.base[0]! - before.base[0]!), model).toBeLessThan(1e-9);
      // Three decimal places match the measured fixture ratios. The comparison
      // is against the same file with a flush, overlapping legacy pod.
      expect(actual.friction[0]! / before.friction[0]!, model)
        .toBeCloseTo(model === 'classic' ? classicRatio : modifiedRatio, 3);
    }
  });
});

describe('RASAero import — supersonic airfoils, launch site, simulations', () => {
  it('imports the ARCAS double-wedge airfoil, deriving the TE chamfer', () => {
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    const fins = flatten(r.tree.components).find((c) => c.type === 'trapezoidfinset')!;
    expect(fins['crossSection']).toBe('airfoil'); // desktop parity for supersonic sections
    expect(fins['airfoilSection']).toBe('doublewedge');
    expect(fins['airfoilLeDiamond']).toBeCloseTo(1.4863 / 39.37, 6); // FX1
    // TE = (Chord + TipChord)/2 − FX1; the file's stale <FX3> 0.465 matches nothing.
    expect(fins['airfoilTeDiamond']).toBeCloseTo(0.0326695, 6);
    expect(fins['finLeRadius']).toBeUndefined(); // LERadius 0
  });

  it('imports the ARCAS launch site in SI (pressure 0 = unset)', () => {
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    expect(r.launch!.launchAltitudeM).toBeCloseTo(3933 / 3.28084, 3); // FEET
    expect(r.launch!.temperatureC).toBeCloseTo((80 - 32) * 5 / 9, 6); // °F
    expect(r.launch!.launchRodLengthM).toBeCloseTo(12 / 3.28084, 4); // FEET, not inches
    expect(r.launch!.launchRodAngleDeg).toBe(0);
    expect(r.launch!.windAverage).toBe(0);
    expect(r.launch!.pressureHPa).toBeNull(); // unset → explicit ISA, never absent
  });

  // Weather build, step 2: the format has no rod direction, so a RASAero rail
  // leans into the wind — stated as aim 0, so an opened .CDX1 cannot keep the
  // Rod aim of the design open before it.
  it('opens the launch site at Rod aim 0, over the aim of the design before it', () => {
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    expect(Object.hasOwn(r.launch!, 'launchRodAimDeg')).toBe(true);
    expect(r.launch!.launchRodAimDeg).toBe(0);
    expect({ ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg: 90, ...r.launch }.launchRodAimDeg).toBe(0);
  });

  it('reports what the ARCAS import dropped, and invents no motors', () => {
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    // Its only <Simulation> carries no engines: no mounts, no configurations.
    expect(r.motors).toEqual({});
    expect(r.configs).toEqual([]);
    expect(r.chosenConfigId).toBeNull();
    const joined = r.notes.join(' ');
    expect(joined).toMatch(/protuberance/i);
    expect(joined).toMatch(/BluntRadius/);
  });

  /**
   * §7.5e. Chuck Rogers' ARCAS carries `<StreamlinedWithBaseDrag>0.178</…>` —
   * the four fin-root anchors, entered as one total frontal area in square
   * inches. It used to reach us as a note and nothing else, and the validation
   * fixture records the omission as "kernel CD reads LOW".
   */
  it('imports the ARCAS <Protuberance> as a real component, area exact', () => {
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    const prots = flatten(r.tree.components).filter((c) => (c.type as string) === 'protuberance');
    expect(prots).toHaveLength(1);
    const p = prots[0]!;
    expect(p['dragClass']).toBe('streamlinedbase');
    expect(p['count']).toBe(1);
    // Equal-area square (Rogers' own convention), so the area survives exactly.
    const IN2 = 39.37 * 39.37;
    expect((p['width'] as number) * (p['height'] as number) * IN2).toBeCloseTo(0.178, 9);
    expect(p['width']).toBe(p['height']);
    // It hangs off the body tube that declared it, not the stage.
    const tube = flatten(r.tree.components).find((c) => c.type === 'bodytube')!;
    expect((tube.children ?? []).some((c) => c.id === p.id)).toBe(true);
    // …and the note SAYS it imported, with the area, instead of the old
    // "protuberance drag is not modeled".
    expect(r.notes.join(' ')).toContain('Imported 1 RASAero protuberance on Body tube (114.839 mm² [0.178 in²])');
    expect(r.notes.join(' ')).not.toMatch(/protuberance drag is not modeled/);
  });

  it('adds no general protuberances without a block, independently of launch hardware', () => {
    for (const f of ['RMA53D02 - 2.CDX1', 'Show-off.CDX1', 'Three-stage rocket.CDX1']) {
      const r = importCdx1(fixture(f));
      expect(flatten(r.tree.components).filter((c) => (c.type as string) === 'protuberance' && !c['rasaeroHardware']))
        .toHaveLength(0);
    }
  });

  /**
   * The desktop's own two-stage sample carries BOTH kinds on one tube:
   * 0.25 in² with base drag and 0.25 in² of inclined flat plate at 30°.
   * Two entries, two components, and the plate angle arrives in RADIANS.
   */
  it('imports both protuberance kinds from one <Protuberance> block', () => {
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    const prots = flatten(r.tree.components).filter((c) => (c.type as string) === 'protuberance' && !c['rasaeroHardware']);
    expect(prots).toHaveLength(2);
    const IN2 = 39.37 * 39.37;
    const base = prots.find((p) => p['dragClass'] === 'streamlinedbase')!;
    const plate = prots.find((p) => p['dragClass'] === 'plate')!;
    expect((base['width'] as number) * (base['height'] as number) * IN2).toBeCloseTo(0.25, 9);
    expect((plate['width'] as number) * (plate['height'] as number) * IN2).toBeCloseTo(0.25, 9);
    expect(plate['plateAngle']).toBeCloseTo(Math.PI / 6, 12); // 30° as radians
    expect(base['plateAngle']).toBeUndefined();
    // Straight back out, both slots, degrees at the file boundary again. Only
    // the stage that owns them — this two-stage sample's BOOSTER has extra
    // transitions the exporter refuses for unrelated reasons.
    const owner = r.tree.components.find(
      (s) => flatten([s]).some((c) => c.id === base.id))!;
    const out = exportCdx1({ name: 'Complex', tree: { name: 'Complex', components: [owner] } });
    expect(out).toMatch(/<StreamlinedWithBaseDrag>0\.25<\/StreamlinedWithBaseDrag>/);
    expect(out).toMatch(/<InclinedPlate1Angle>30<\/InclinedPlate1Angle>/);
    expect(out).toMatch(/<InclinedPlate1FrontalArea>0\.25<\/InclinedPlate1FrontalArea>/);
  });

  it('round-trips protuberances back out to <Protuberance>, summed per class', () => {
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    const out = exportCdx1({ name: 'ARCAS', tree: r.tree });
    expect(out).toMatch(/<Protuberance>/);
    expect(out).toMatch(/<StreamlinedWithBaseDrag>0\.178<\/StreamlinedWithBaseDrag>/);
    expect(out).toMatch(/<StreamlinedNoBaseDrag>0<\/StreamlinedNoBaseDrag>/);
    expect(out).toMatch(/<InclinedPlate1Angle>0<\/InclinedPlate1Angle>/);
    // …and re-importing our own output gives the same area back.
    const back = importCdx1(out);
    const p = flatten(back.tree.components).find((c) => (c.type as string) === 'protuberance')!;
    const IN2 = 39.37 * 39.37;
    expect((p['width'] as number) * (p['height'] as number) * IN2).toBeCloseTo(0.178, 9);
  });

  it('exports inclined plates grouped by angle into RASAero\'s two slots', () => {
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    const tube = flatten(r.tree.components).find((c) => c.type === 'bodytube')!;
    const plate = (deg: number, side: number, count: number): ComponentNode => ({
      type: 'protuberance', dragClass: 'plate', plateAngle: (deg * Math.PI) / 180,
      width: side, height: side, length: side, count, mass: 0,
      position: { method: 'middle', offset: 0 },
    } as unknown as ComponentNode);
    // 30° twice (must SUM), 60° once, 20° once — three distinct angles into two
    // slots, so the smallest total folds into its nearest kept angle.
    const s = 0.01;
    tube.children = [...(tube.children ?? []),
      plate(30, s, 2), plate(30, s, 1), plate(60, s, 4), plate(20, s, 1)];
    const out = exportCdx1({ name: 'ARCAS', tree: r.tree });
    const IN2 = 39.37 * 39.37;
    const a = (n: number) => n * s * s * IN2;
    const angle1 = /<InclinedPlate1Angle>([\d.]+)<\/InclinedPlate1Angle>/.exec(out)![1]!;
    const area1 = /<InclinedPlate1FrontalArea>([\d.]+)<\/InclinedPlate1FrontalArea>/.exec(out)![1]!;
    const angle2 = /<InclinedPlate2Angle>([\d.]+)<\/InclinedPlate2Angle>/.exec(out)![1]!;
    const area2 = /<InclinedPlate2FrontalArea>([\d.]+)<\/InclinedPlate2FrontalArea>/.exec(out)![1]!;
    expect(Number(angle1)).toBeCloseTo(60, 1); // 4 units — the largest
    expect(Number(area1)).toBeCloseTo(a(4), 3);
    expect(Number(angle2)).toBeCloseTo(30, 1); // 2 + 1 summed
    // The lone 20° (1 unit) folds into 30°, the nearest kept angle: 3 + 1 = 4.
    expect(Number(area2)).toBeCloseTo(a(4), 3);
    // Nothing lost: the two slots carry every square inch that went in.
    expect(Number(area1) + Number(area2)).toBeCloseTo(a(8), 3);
  });

  it('imports the ARCAS Mach-Alt conditions table, deduplicated and SI', () => {
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    // The file writes its ten rows SIX times over (60 <Item>s) — RASAero's
    // editor repeats the block per grid page. Undeduplicated, the repeats make
    // the engine's Mach interpolator walk a non-monotone ladder.
    expect(r.machAlt).toHaveLength(10);
    expect(r.machAlt!.map(([m]) => m)).toEqual([0, 0.42, 0.9, 1.05, 1.2, 1.5, 2, 4, 5, 25]);
    // Feet → metres, and Mach-ascending (the engine interpolates assuming it).
    expect(r.machAlt![2]![1]).toBeCloseTo(25000 / 3.28084, 3); // 25 kft at M0.9
    expect(r.machAlt![9]![1]).toBeCloseTo(122500 / 3.28084, 3);
    for (let i = 1; i < r.machAlt!.length; i++) {
      expect(r.machAlt![i]![0]).toBeGreaterThan(r.machAlt![i - 1]![0]);
    }
    // Same table the validation harness carries by hand for the two ARCAS
    // cells (validation/anchors.json `machAlt`, ft already converted) — so the
    // in-app comparison now runs at the harness's own tunnel-Re conditions
    // without anyone retyping them. Agreement to 1 cm.
    const harness: [number, number][] = [[0, 0], [0.42, 0.3], [0.9, 7620], [1.05, 9296.4],
      [1.2, 10058.4], [1.5, 11277.6], [2, 13411.2], [4, 17983.2], [5, 19202.4]];
    for (const [i, [mach, altM]] of harness.entries()) {
      expect(r.machAlt![i]![0]).toBe(mach);
      expect(Math.abs(r.machAlt![i]![1] - altM)).toBeLessThan(0.01);
    }
    // And it's advertised, or nobody would know to switch conditions.
    expect(r.notes.join(' ')).toMatch(/Mach-Alt conditions table \(10 points/);
  });

  it('imports the RMA Mach-Alt table (already unique) and leaves table-less files alone', () => {
    const rma = importCdx1(fixture('RMA53D02 - 2.CDX1'));
    expect(rma.machAlt).toHaveLength(5);
    expect(rma.machAlt!.map(([m]) => m)).toEqual([0, 2.5, 5, 10, 25]);
    expect(rma.machAlt![2]![1]).toBeCloseTo(4750 / 3.28084, 3); // the one non-zero row
    // The note quotes the table's HIGHEST altitude, not its last row (which is
    // back at sea level here).
    expect(rma.notes.join(' ')).toMatch(/5 points, to 1447\.8 m \[4750 ft\]/);
    // Files with no <MachAlt> element carry no table and gain no note.
    const plain = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    expect(plain.machAlt).toBeUndefined();
    expect(plain.notes.join(' ')).not.toMatch(/Mach-Alt/);
  });

  it('drops ambiguous comma-decimal Mach-Alt rows and warns about file conditions', () => {
    const xml = fixture('RMA53D02 - 2.CDX1').replace(/<MachAlt>\s*<Item>/,
      '<MachAlt><Item>0,5, 4750</Item><Item>');
    const r = importCdx1(xml);
    expect(r.machAlt![0]).toEqual([0, 0]);
    expect(r.noteTiers?.some(n => n.kind === 'I04.unreadable-numbers' && /Mach-Alt.*dropped.*file.*conditions/s.test(n.text))).toBe(true);
  });
  it('reads no hex or blank Mach-Alt field as a number', () => {
    // `Number('0x10')` is 16 and `Number(' ')` is 0, so these two rows used to
    // become Mach 16 and Mach 0 (audit 2026-09-22). Decimal only, as xmlNum.
    const xml = fixture('RMA53D02 - 2.CDX1').replace(/<MachAlt>\s*<Item>/,
      '<MachAlt><Item>0x10, 1000</Item><Item> , 2000</Item><Item>');
    const table = importCdx1(xml).machAlt!;
    expect(table.map(([m]) => m)).toEqual([0, 2.5, 5, 10, 25]);
    expect(table[0]![1]).toBe(0); // the file's own Mach 0 row, not the blank one's 2000 ft
  });

  it('imports the RMA hexagonal-blunt-base airfoil (no TE chamfer)', () => {
    const r = importCdx1(fixture('RMA53D02 - 2.CDX1'));
    const fins = flatten(r.tree.components).find((c) => c.type === 'trapezoidfinset')!;
    expect(fins['airfoilSection']).toBe('hexbluntbase');
    expect(fins['crossSection']).toBe('airfoil');
    expect(fins['airfoilLeDiamond']).toBeCloseTo(0.189 / 39.37, 7);
    expect(fins['airfoilTeDiamond']).toBeUndefined();
  });

  it('turns each engine-carrying simulation into a flight configuration', () => {
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    expect(r.configs.length).toBe(2);
    expect(r.chosenConfigId).toBe(r.configs[0]!.id);
    expect(r.configs[0]!.isDefault).toBe(true);
    expect(r.configs[1]!.isDefault).toBe(false);

    // RASAero's mount for a stage is its aft-most body tube.
    const lastTube = (stage: ComponentNode): ComponentNode => {
      const tubes = (stage.children ?? []).filter((c) => c.type === 'bodytube');
      return tubes[tubes.length - 1]!;
    };
    const sustainerMount = lastTube(r.tree.components[0]!);
    const boosterMount = lastTube(r.tree.components[1]!);
    expect(sustainerMount['motorMount']).toBe(true);
    expect(boosterMount['motorMount']).toBe(true);

    const cfg1 = r.configs[0]!;
    const sus = cfg1.motors[sustainerMount.id!]!;
    expect(sus.designation).toBe('J90W');
    expect(sus.manufacturer).toBe('AT');
    expect(sus.delay).toBe(Infinity); // RASAero is apogee-deploy: plugged
    expect(sus.ignitionEvent).toBe('burnout'); // upper stage lights at booster burnout
    const boo = cfg1.motors[boosterMount.id!]!;
    expect(boo.designation).toBe('I170G');
    expect(boo.ignitionEvent).toBe('automatic'); // bottom stage
    expect(boo.delay).toBe(0);
    // IncludeBooster1 True: separation 2 s after burnout, keyed by the stage.
    expect(cfg1.separations[r.tree.components[1]!.id!])
      .toEqual({ separationEvent: 'burnout', separationDelay: 2, separationAltitude: 200 });

    const cfg2 = r.configs[1]!;
    expect(cfg2.motors[sustainerMount.id!]!.designation).toBe('J180T');
    expect(cfg2.motors[boosterMount.id!]!.designation).toBe('I215R');

    // The first engine-carrying simulation is the applied configuration.
    expect(r.motors).toEqual(cfg1.motors);
  });

  it('resolves chosen separation while retaining the booster component default', () => {
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    expect(r.tree.components[1]!['separationEvent']).toBeUndefined();
    const booster = resolveFlightState(r.tree, r.configs.map(c => ({ ...c, motors: {} })),
      r.chosenConfigId, {}, {}).tree.components[1]!;
    expect(booster['separationEvent']).toBe('burnout');
    expect(booster['separationDelay']).toBe(2); // Booster1SeparationDelay
  });

  it('Dec21:S1d-b4 clamps a negative booster separation delay on open', () => {
    const xml = fixture('Complex.Two-Stage.CDX1').replace('<Booster1SeparationDelay>2</Booster1SeparationDelay>',
      '<Booster1SeparationDelay>-0.25</Booster1SeparationDelay>');
    const r = importCdx1(xml);
    const booster = resolveFlightState(r.tree, r.configs.map(c => ({ ...c, motors: {} })),
      r.chosenConfigId, {}, {}).tree.components[1]!;
    expect(booster.separationDelay ?? 0).toBe(0);
    expect(r.notes.join('\n')).toMatch(/booster.*separation delay.*-0\.25 s.*0 s/i);
  });

  it('reports a negative delay with the simulation that states it, each value of its own', () => {
    const two = fixture('Complex.Two-Stage.CDX1'); const sim = /<Simulation>[\s\S]*?<\/Simulation>/.exec(two)![0];
    const stating = (delay: string) => sim.replace(/<SustainerIgnitionDelay>[^<]*</, `<SustainerIgnitionDelay>${delay}<`);
    const opened = importCdx1(two.replace(/<SimulationList>[\s\S]*<\/SimulationList>/, `<SimulationList>${stating('2')}${stating('-0.5')}${stating('-3')}</SimulationList>`));
    expect(opened.notes.filter(note => note.includes('ignition delay of'))).toEqual([
      expect.stringContaining('simulation 2\'s ignition delay of -0.5 s was set to 0 s'),
      expect.stringContaining('simulation 3\'s ignition delay of -3 s was set to 0 s'),
    ]);
  });

  it('clamps negative ignition delays, with a caution only for a motor that waits for the stage below', () => {
    const xml = fixture('Complex.Two-Stage.CDX1')
      .replace(/<SustainerIgnitionDelay>[^<]*<\/SustainerIgnitionDelay>/g, '<SustainerIgnitionDelay>-0.5</SustainerIgnitionDelay>')
      .replace(/<Booster1IgnitionDelay>[^<]*<\/Booster1IgnitionDelay>/g, '<Booster1IgnitionDelay>-0.25</Booster1IgnitionDelay>');
    const opened = importCdx1(xml);
    expect(opened.noteTiers?.filter(note => note.kind === 'I25.ignition-delay')).toEqual([
      expect.objectContaining({ tier: 'caution', text: expect.stringMatching(/Sustainer.*-0\.5 s/i) }),
    ]); // the booster lights at launch and never used its delay
    expect(Object.values(opened.motors).map(motor => motor.ignitionDelay)).toEqual([2, 0]); // 2 s to separation, then 0 s
    const alone = importCdx1(xml.replace(/<IncludeBooster1>True/g, '<IncludeBooster1>False'));
    expect(alone.noteTiers?.filter(note => note.kind === 'I25.ignition-delay')).toEqual([]);
  });

  it('flies sustainer-only when IncludeBooster1 is False (desktop enableMotorMount parity)', () => {
    const xml = fixture('Complex.Two-Stage.CDX1')
      .replace(/<IncludeBooster1>True<\/IncludeBooster1>/g, '<IncludeBooster1>False</IncludeBooster1>');
    const r = importCdx1(xml);
    expect(r.configs.length).toBe(2);
    const lastTube = (stage: ComponentNode): ComponentNode => {
      const tubes = (stage.children ?? []).filter((c) => c.type === 'bodytube');
      return tubes[tubes.length - 1]!;
    };
    const sustainerMount = lastTube(r.tree.components[0]!);
    for (const cfg of r.configs) {
      expect(Object.keys(cfg.motors)).toEqual([sustainerMount.id]);
      expect(cfg.separations).toEqual({});
    }
    // The excluded booster's tube gets no mount flag and its stage no separation.
    expect(lastTube(r.tree.components[1]!)['motorMount']).toBeUndefined();
    expect(r.tree.components[1]!['separationEvent']).toBeUndefined();
    expect(r.tree.components[1]!['separationDelay']).toBeUndefined();
  });
});

describe('RASAero export', () => {
  const design = {
    name: 'CdxOut',
    tree: {
      name: 'CdxOut',
      components: [
        {
          type: 'stage' as const, id: 's0', name: 'Sustainer',
          children: [
            { type: 'nosecone' as const, id: 'n', length: 0.3, aftRadius: 0.0508, thickness: 0.002, shape: 'haack', shapeParameter: 0 },
            {
              type: 'bodytube' as const, id: 'b', length: 1.0, outerRadius: 0.0508, thickness: 0.001,
              children: [
                { type: 'trapezoidfinset' as const, id: 'f', finCount: 4, rootChord: 0.15, tipChord: 0.07, sweep: 0.05, height: 0.11, thickness: 0.004, crossSection: 'airfoil', position: { method: 'bottom' as const, offset: 0 } },
                { type: 'parachute' as const, id: 'p', diameter: 0.9, deployEvent: 'apogee' },
              ],
            },
          ],
        },
      ],
    },
    launchMassKg: 4.5,
    launchCgM: 0.85,
  };

  it('writes a valid CDX1 that round-trips through our importer', () => {
    const xml = exportCdx1(design);
    expect(xml).toContain('<FileVersion>2</FileVersion>');
    expect(xml).toContain('<Shape>Von Karman Ogive</Shape>');
    // 4-inch airframe: 0.0508 m radius → 4 in diameter (trailing zeros stripped).
    expect(xml).toMatch(/<Diameter>4(\.000\d?)?<\/Diameter>/);
    expect(xml).toContain('<AirfoilSection>Subsonic NACA</AirfoilSection>');
    expect(xml).toContain('<SustainerLaunchWt>9.9208</SustainerLaunchWt>');

    const back = importCdx1(xml);
    const all = flatten(back.tree.components);
    const nose = all.find((c) => c.type === 'nosecone')!;
    expect(nose['shape']).toBe('haack');
    expect(nose['length']).toBeCloseTo(0.3, 3);
    const fins = all.find((c) => c.type === 'trapezoidfinset')!;
    expect(fins['finCount']).toBe(4);
    expect(fins['rootChord']).toBeCloseTo(0.15, 3);
    const chute = all.find((c) => c.type === 'parachute')!;
    expect(chute['deployEvent']).toBe('apogee');
  });

  it('rejects fin counts RASAero cannot hold (3–8)', () => {
    const bad = structuredClone(design);
    (bad.tree.components[0]!.children![1]!.children![0] as ComponentNode)['finCount'] = 2;
    expect(() => exportCdx1(bad)).toThrow(/3–8 fins/);
  });

  it('converts trapezoid-shaped freeform fins instead of dropping them', () => {
    const d = {
      name: 'FF',
      tree: {
        components: [{
          type: 'stage' as const, id: 's', name: 'Sustainer',
          children: [
            { type: 'nosecone' as const, id: 'n', length: 0.2, aftRadius: 0.025, thickness: 0.002, shape: 'ogive' },
            {
              type: 'bodytube' as const, id: 'b', length: 0.6, outerRadius: 0.025, thickness: 0.001,
              children: [{
                type: 'freeformfinset' as const, id: 'f', finCount: 3, thickness: 0.003,
                points: [[0, 0], [0.04, 0.06], [0.09, 0.06], [0.12, 0]] as [number, number][],
                position: { method: 'bottom' as const, offset: 0 },
              }],
            },
          ],
        }],
      },
    };
    const xml = exportCdx1(d);
    expect(xml).toContain('<Fin>');
    const back = importCdx1(xml);
    const fins = flatten(back.tree.components).find((c) => c.type === 'trapezoidfinset')!;
    expect(fins['rootChord']).toBeCloseTo(0.12, 3);
    expect(fins['tipChord']).toBeCloseTo(0.05, 3);
    expect(fins['sweep']).toBeCloseTo(0.04, 3);
    expect(fins['height']).toBeCloseTo(0.06, 3);
  });

  it('throws (never silently drops) fins RASAero cannot represent', () => {
    const withFin = (fin: ComponentNode) => ({
      name: 'X',
      tree: {
        components: [{
          type: 'stage' as const, id: 's', name: 'Sustainer',
          children: [
            { type: 'nosecone' as const, id: 'n', length: 0.2, aftRadius: 0.025, thickness: 0.002, shape: 'ogive' },
            { type: 'bodytube' as const, id: 'b', length: 0.6, outerRadius: 0.025, thickness: 0.001, children: [fin] },
          ],
        }],
      },
    });
    expect(() => exportCdx1(withFin({
      type: 'freeformfinset', id: 'f', finCount: 3, thickness: 0.003,
      points: [[0, 0], [0.02, 0.04], [0.05, 0.06], [0.09, 0.05], [0.12, 0]],
    } as ComponentNode))).toThrow(/trapezoid/i);
    expect(() => exportCdx1(withFin({
      type: 'ellipticalfinset', id: 'f', finCount: 3, rootChord: 0.08, height: 0.05, thickness: 0.003,
    } as ComponentNode))).toThrow(/elliptical/i);
  });

  it('round-trips booster shoulder and boat-tail geometry', () => {
    const d = {
      name: 'B',
      tree: {
        components: [
          {
            type: 'stage' as const, id: 's0', name: 'Sustainer',
            children: [
              { type: 'nosecone' as const, id: 'n', length: 0.2, aftRadius: 0.02, thickness: 0.002, shape: 'conical' },
              { type: 'bodytube' as const, id: 'b0', length: 0.5, outerRadius: 0.02, thickness: 0.001 },
            ],
          },
          {
            type: 'stage' as const, id: 's1', name: 'Booster',
            children: [
              { type: 'transition' as const, id: 'sh', length: 0.05, foreRadius: 0.02, aftRadius: 0.03, thickness: 0.002, shape: 'conical' },
              { type: 'bodytube' as const, id: 'b1', length: 0.4, outerRadius: 0.03, thickness: 0.001 },
              { type: 'transition' as const, id: 'bt', length: 0.06, foreRadius: 0.03, aftRadius: 0.02, thickness: 0.002, shape: 'conical' },
            ],
          },
        ],
      },
    };
    const xml = exportCdx1(d);
    expect(xml).toContain('<ShoulderLength>1.9685</ShoulderLength>'); // 0.05 m in inches
    const back = importCdx1(xml);
    const booster = back.tree.components[1]!;
    const trans = (booster.children ?? []).filter((c) => c.type === 'transition');
    expect(trans.length).toBe(2);
    expect(trans[0]!['length']).toBeCloseTo(0.05, 3);
    expect(trans[1]!['length']).toBeCloseTo(0.06, 3);
    expect(trans[1]!['aftRadius']).toBeCloseTo(0.02, 3);
  });

  it('rejects non-conical transitions', () => {
    const bad = structuredClone(design);
    const children = bad.tree.components[0]!.children! as ComponentNode[];
    children.push({
      type: 'transition', id: 't', length: 0.1, foreRadius: 0.0508, aftRadius: 0.03, shape: 'ogive',
    } as ComponentNode);
    expect(() => exportCdx1(bad)).toThrow(/conical/);
  });

  it('round-trips a double-wedge supersonic airfoil (AirfoilSection/LERadius/FX1)', () => {
    const d = structuredClone(design);
    const fin = d.tree.components[0]!.children![1]!.children![0] as ComponentNode;
    fin['airfoilSection'] = 'doublewedge';
    fin['finLeRadius'] = 0.002;
    fin['airfoilLeDiamond'] = 0.03;
    fin['airfoilTeDiamond'] = 0.08; // = (0.15 + 0.07)/2 − 0.03, RASAero-consistent
    const xml = exportCdx1(d);
    expect(xml).toContain('<AirfoilSection>Double Wedge</AirfoilSection>');
    expect(xml).toContain('<LERadius>0.0787</LERadius>'); // 0.002 m in inches
    expect(xml).toContain('<FX1>1.1811</FX1>'); // 0.03 m in inches
    expect(xml).toContain('<FX3>0</FX3>'); // derived for a double wedge, never written
    const back = importCdx1(xml);
    const fins = flatten(back.tree.components).find((c) => c.type === 'trapezoidfinset')!;
    expect(fins['airfoilSection']).toBe('doublewedge');
    expect(fins['finLeRadius']).toBeCloseTo(0.002, 5);
    expect(fins['airfoilLeDiamond']).toBeCloseTo(0.03, 5);
    expect(fins['airfoilTeDiamond']).toBeCloseTo(0.08, 5);
  });

  it.each([undefined, 0])('S1d-b7 discloses when CDX1 fills in a double-wedge trailing edge (%s)', airfoilTeDiamond => {
    const d = structuredClone(design);
    const fin = d.tree.components[0]!.children![1]!.children![0] as ComponentNode;
    Object.assign(fin, { name: 'Wedge', rootChord: 0.1, tipChord: 0.06, airfoilSection: 'doublewedge', airfoilLeDiamond: 0.03, airfoilTeDiamond });
    const back = importCdx1(exportCdx1(d));
    expect(flatten(back.tree.components).find(n => n.type === 'trapezoidfinset')?.['airfoilTeDiamond']).toBeCloseTo(0.05, 5);
    expect(checkFormatLoss('cdx1', { tree: d.tree, launch: DEFAULT_CONDITIONS, motors: {}, configs: [],
      activeConfigId: null, measured: { massKg: null, cgM: null }, flightData: {} }).losses)
      .toContain('Doublewedge trailing edge is derived by the reader: “Wedge”.');
  });

  it('S1d-b7 discloses when CDX1 rounding creates a double-wedge trailing edge', () => {
    const d = structuredClone(design);
    const fin = d.tree.components[0]!.children![1]!.children![0] as ComponentNode;
    Object.assign(fin, { name: 'Wedge', rootChord: 0.09, tipChord: 0.054, airfoilSection: 'doublewedge', airfoilLeDiamond: 0.072 });
    delete fin.airfoilTeDiamond;
    const xml = exportCdx1(d);
    expect(xml).toContain('<Chord>3.5433</Chord>');
    expect(xml).toContain('<TipChord>2.126</TipChord>');
    expect(xml).toContain('<FX1>2.8346</FX1>');
    const back = importCdx1(xml);
    const te = flatten(back.tree.components).find(n => n.type === 'trapezoidfinset')?.airfoilTeDiamond;
    expect(te).toBeGreaterThan(0);
    expect(te).toBeLessThan(0.000002);
    expect(checkFormatLoss('cdx1', { tree: d.tree, launch: DEFAULT_CONDITIONS, motors: {}, configs: [],
      activeConfigId: null, measured: { massKg: null, cgM: null }, flightData: {} }).losses)
      .toContain('Doublewedge trailing edge is derived by the reader: “Wedge”.');
  });

  it('writes FX3 for a hexagonal airfoil and reads it back', () => {
    const d = structuredClone(design);
    const fin = d.tree.components[0]!.children![1]!.children![0] as ComponentNode;
    fin['airfoilSection'] = 'hexagonal';
    fin['airfoilLeDiamond'] = 0.03;
    fin['airfoilTeDiamond'] = 0.04;
    const xml = exportCdx1(d);
    expect(xml).toContain('<AirfoilSection>Hexagonal</AirfoilSection>');
    expect(xml).toContain('<FX3>1.5748</FX3>'); // 0.04 m in inches
    const back = importCdx1(xml);
    const fins = flatten(back.tree.components).find((c) => c.type === 'trapezoidfinset')!;
    expect(fins['airfoilSection']).toBe('hexagonal');
    expect(fins['airfoilTeDiamond']).toBeCloseTo(0.04, 5);
  });

  it('writes the launch panel into <LaunchSite> and round-trips it', () => {
    const launch = {
      launchAltitudeM: 3933 / 3.28084, temperatureC: 26.6667, pressureHPa: 850,
      launchRodAngleDeg: 5, launchRodLengthM: 3.6576, windAverage: 4.4704,
    };
    const xml = exportCdx1({ ...design, launch });
    expect(xml).toMatch(/<Altitude>3933(\.\d+)?<\/Altitude>/); // FEET
    const statedInHg = Number(/<Pressure>([^<]+)<\/Pressure>/.exec(xml)?.[1]);
    expect(statedInHg * 33.8639).toBeCloseTo(850 * 101325 / isaPressurePa(launch.launchAltitudeM), 2);
    expect(xml).toMatch(/<RodLength>12(\.\d+)?<\/RodLength>/); // FEET
    expect(xml).toMatch(/<Temperature>80(\.\d+)?<\/Temperature>/); // °F
    expect(xml).toMatch(/<WindSpeed>10(\.\d+)?<\/WindSpeed>/); // mph
    const back = importCdx1(xml);
    expect(back.launch!.launchAltitudeM).toBeCloseTo(3933 / 3.28084, 2);
    expect(back.launch!.pressureHPa).toBeCloseTo(850, 1);
    expect(back.launch!.launchRodAngleDeg).toBeCloseTo(5, 6);
    expect(back.launch!.launchRodLengthM).toBeCloseTo(3.6576, 4);
    expect(back.launch!.windAverage).toBeCloseTo(4.4704, 4);
  });

  it.each([...PAD_PRESSURE_HPA_RANGE, PAD_PRESSURE_HPA_RANGE[1] - 0.0001])(
    'S1d-b2 keeps %s hPa in range after save and reopen', pressureHPa => {
      const launch = { ...DEFAULT_CONDITIONS, pressureHPa };
      const back = importCdx1(exportCdx1({ ...design, launch }));
      expect(back.launch?.pressureHPa).toBeCloseTo(pressureHPa, 2);
      expect(back.noteTiers?.some(n => n.kind === 'I25.pressure')).not.toBe(true);
    });

  it('round-trips the 28–31 inHg equivalents across sites from 0 to 3,000 m', () => {
    for (const altitudeM of [...Array.from({ length: 11 }, (_, i) => i * 300), 500, 500.000001, 500.00002]) {
      for (const inHg of [28, 28.00002, 28.25, 29, 30, 30.99998, 31]) {
        const pressureHPa = inHg * 33.8639 * isaPressurePa(altitudeM) / 101325;
        const launch = { ...DEFAULT_CONDITIONS, launchAltitudeM: altitudeM, pressureHPa };
        const notes: string[] = [];
        const xml = exportCdx1({ ...design, launch, notes });
        const opened = importCdx1(xml);
        const reopened = importCdx1(exportCdx1({ ...design, launch: opened.launch }));
        // Normal four-decimal inHg precision can move the first reading by 0.0017 hPa.
        const context = `${inHg} inHg at ${altitudeM} m`;
        expect(Math.abs(opened.launch!.pressureHPa! - pressureHPa), context).toBeLessThanOrEqual(0.0017);
        expect(reopened.launch?.pressureHPa, context).toBeCloseTo(opened.launch!.pressureHPa!, 8);
        expect(notes.join(' '), context).not.toContain('normal CDX1 altimeter band');
      }
    }
  });

  it.each([[920, 300], [900, 500]])('keeps %s hPa at %s m through open–save–open', (pressureHPa, launchAltitudeM) => {
    const notes: string[] = [];
    const xml = exportCdx1({ ...design, launch: { ...DEFAULT_CONDITIONS, pressureHPa, launchAltitudeM }, notes });
    const opened = importCdx1(xml);
    expect(opened.launch?.pressureHPa).toBeCloseTo(pressureHPa, 2);
    expect(importCdx1(exportCdx1({ ...design, launch: opened.launch })).launch?.pressureHPa).toBeCloseTo(pressureHPa, 2);
    expect(notes.join(' ')).not.toContain('Station pressure');
  });

  it('discloses an out-of-band export that the app cannot convert back to station pressure', () => {
    const launch = { ...DEFAULT_CONDITIONS, launchAltitudeM: 1200, pressureHPa: 1100 };
    const notes: string[] = [];
    const xml = exportCdx1({ ...design, launch, notes });
    const statedInHg = Number(/<Pressure>([^<]+)<\/Pressure>/.exec(xml)?.[1]);
    expect(statedInHg * 33.8639).toBeCloseTo(1100 * 101325 / isaPressurePa(1200), 2);
    const standard = noticeQuantity('pressure', isaPressurePa(1200), INITIAL_UNITS);
    expect(notes).toContainEqual(expect.stringContaining(
      `leaves Station pressure blank and flies the standard site pressure (${standard})`,
    ));
    expect(importCdx1(xml).launch?.pressureHPa).toBeNull();
  });

  it('names the station reading that comes back from a below-band equivalent', () => {
    const launch = { ...DEFAULT_CONDITIONS, launchAltitudeM: 500, pressureHPa: 890 };
    const notes: string[] = [];
    const xml = exportCdx1({ ...design, launch, notes });
    const reopenedHPa = importCdx1(xml).launch!.pressureHPa!;
    expect(reopenedHPa).toBeCloseTo(890 * 101325 / isaPressurePa(500), 2);
    expect(notes).toContainEqual(expect.stringContaining(
      `sets Station pressure to ${noticeQuantity('pressure', reopenedHPa * 100, INITIAL_UNITS)}.`,
    ));
  });

  it('keeps extra pressure digits when rounding at a positive altitude would cross 28 inHg', () => {
    const altitudeM = 500;
    const inHg = 27.99998;
    const pressureHPa = inHg * 33.8639 * isaPressurePa(altitudeM) / 101325;
    const notes: string[] = [];
    const xml = exportCdx1({ ...design, launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: altitudeM, pressureHPa }, notes });
    expect(Number(/<Pressure>([^<]+)<\/Pressure>/.exec(xml)?.[1])).toBeCloseTo(inHg, 8);
    const reopened = importCdx1(xml);
    expect(reopened.launch?.pressureHPa).toBeCloseTo(inHg * 33.8639, 8);
    expect(notes).toContainEqual(expect.stringContaining(
      `sets Station pressure to ${noticeQuantity('pressure', reopened.launch!.pressureHPa! * 100, INITIAL_UNITS)}.`,
    ));
  });

  // …and a save says what it cannot carry, only when that loses a flight.
  it('says a Rod aim was not saved — only when the tilted rod is aimed off the wind', () => {
    expect(cdx1RodAimNote({ launchRodAngleDeg: 5, launchRodAimDeg: 90 })).toBe(
      "RASAero has no rod direction, so this file's launch rail points straight into the wind; "
      + 'Rod aim (90°) was not saved.');
    expect(cdx1RodAimNote({ launchRodAngleDeg: 5, launchRodAimDeg: 150, windAverage: 4 })).toBe(
      "RASAero has no rod direction, so this file's launch rail points straight downwind; "
      + 'Rod aim (150°) was not saved.');
    expect(cdx1RodAimNote({ launchRodAngleDeg: 5, launchRodAimDeg: (15 * Math.PI / 180) / (Math.PI / 180) }))
      .toMatch(/Rod aim \(15°\)/);
    for (const l of [
      { launchRodAngleDeg: 5, launchRodAimDeg: 0 }, { launchRodAngleDeg: 5 },
      { launchRodAngleDeg: 0, launchRodAimDeg: 90 }, { launchRodAngleDeg: 5, launchRodAimDeg: 360 },
      { launchRodAngleDeg: 5, launchRodAimDeg: 180, windAverage: 4 }, { launchRodAngleDeg: 5, launchRodAimDeg: -180, windAverage: 4 }, // a negative wind speed says it
    ]) expect(cdx1RodAimNote(l), JSON.stringify(l)).toBeNull();
    // Without a wind there is no sign to carry it: the rail comes back aimed the other way.
    for (const windAverage of [0, undefined]) expect(cdx1RodAimNote({ launchRodAngleDeg: 5, launchRodAimDeg: 180, ...(windAverage === undefined ? {} : { windAverage }) }))
      .toBe("RASAero has no rod direction, so this file's launch rail points straight into the wind; Rod aim (180°) was not saved.");
    // The file itself is the same either way: <LaunchSite> has no direction.
    const at = (launchRodAimDeg: number) => exportCdx1({
      ...design, launch: { ...DEFAULT_CONDITIONS, launchRodAngleDeg: 5, launchRodAimDeg } });
    expect(at(90)).toBe(at(0));
    expect(at(170)).toBe(at(180));
  });

  it('a tailwind travels as a negative wind speed, both ways (Users Manual p. 78)', () => {
    const wind = (launchRodAimDeg: number, launchRodAngleDeg = 5, windAverage = 4.4704) => {
      const xml = exportCdx1({ ...design, launch: { ...DEFAULT_CONDITIONS, launchRodAngleDeg, launchRodAimDeg, windAverage } });
      return { stated: Number(/<WindSpeed>([^<]*)</.exec(xml)![1]), back: importCdx1(xml) };
    };
    const tail = wind(180);
    expect(tail.stated).toBeCloseTo(-10, 4);
    expect(tail.back.launch).toMatchObject({ launchRodAimDeg: 180, launchRodAngleDeg: 5 });
    expect(tail.back.launch!.windAverage).toBeCloseTo(4.4704, 4);
    expect(tail.back.notes.filter(note => note.includes('tailwind'))).toHaveLength(1);
    const head = wind(0);
    expect(head.stated).toBeCloseTo(10, 4);
    expect(head.back.launch!.launchRodAimDeg).toBe(0);
    expect(head.back.notes.join(' ')).not.toContain('tailwind');
    expect(wind(180, 0).stated).toBeCloseTo(-10, 4); // a vertical rail flies the same either way; the file keeps its sign
    expect(wind(180, 0).back.launch!.launchRodAimDeg).toBe(180);
    expect(wind(180, 5, 0).stated).toBe(0);
  });

  it('defaults <LaunchSite> fields: null pressure→0, null temperature at a sea-level site→59', () => {
    const xml = exportCdx1({ ...design, launch: { temperatureC: null, pressureHPa: null } });
    expect(xml).toContain('<Pressure>0</Pressure>'); // RASAero's own "unset"
    expect(xml).toContain('<Temperature>59</Temperature>'); // no unset in the format
    // No launch at all leaves pressure unset as well.
    const bare = exportCdx1(design);
    expect(bare).toContain('<Pressure>0</Pressure>');
    expect(bare).toContain('<Temperature>59</Temperature>');
    expect(bare).toContain('<RodLength>10</RodLength>');
  });

  it('preserves airfoil and launch site through ARCAS import→export→import', () => {
    const first = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    const xml = exportCdx1({ name: first.name, tree: first.tree, launch: first.launch });
    const back = importCdx1(xml);
    const fins = flatten(back.tree.components).find((c) => c.type === 'trapezoidfinset')!;
    expect(fins['airfoilSection']).toBe('doublewedge');
    expect(fins['airfoilLeDiamond']).toBeCloseTo(1.4863 / 39.37, 6);
    expect(fins['airfoilTeDiamond']).toBeCloseTo(0.0326695, 6);
    expect(back.launch!.launchAltitudeM).toBeCloseTo(first.launch!.launchAltitudeM!, 2);
    expect(back.launch!.temperatureC).toBeCloseTo(first.launch!.temperatureC!, 3);
    expect(back.launch!.launchRodLengthM).toBeCloseTo(first.launch!.launchRodLengthM!, 3);
    expect(back.launch!.pressureHPa).toBeNull(); // unset → explicit ISA, never absent
  });

  it('writes the Mach-Alt table back in feet — once each, not RASAero’s repeats', () => {
    const first = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    const xml = exportCdx1({ name: first.name, tree: first.tree, machAlt: first.machAlt });
    expect(xml).toContain('<Item>0.9, 25000</Item>');
    expect(xml).toContain('<Item>25, 122500</Item>');
    expect(xml.match(/<Item>/g)).toHaveLength(10); // the file had 60
    const back = importCdx1(xml);
    expect(back.machAlt).toEqual(first.machAlt);
  });

  it('S1d-b5 preserves distinct close Mach keys and their altitudes through save and reopen', () => {
    const xml = exportCdx1(design).replace('<MachAlt></MachAlt>',
      '<MachAlt><Item>0.30001, 1000</Item><Item>0.30004, 2000</Item><Item>1e-8, 500</Item></MachAlt>');
    const opened = importCdx1(xml);
    expect(opened.machAlt?.map(([mach]) => mach)).toEqual([1e-8, 0.30001, 0.30004]);
    const back = importCdx1(exportCdx1({ ...design, machAlt: opened.machAlt }));
    expect(back.machAlt).toEqual(opened.machAlt);
  });

  it('writes the empty <MachAlt> element when the design has no table', () => {
    // RASAero's own "unset", and what every export did before the table existed.
    expect(exportCdx1(design)).toContain('<MachAlt></MachAlt>');
  });

  it('keeps top/middle-positioned fins in place instead of snapping them to the tube bottom', () => {
    const d = structuredClone(design);
    const fin = d.tree.components[0]!.children![1]!.children![0] as ComponentNode;
    fin['position'] = { method: 'top', offset: 0 }; // fins at the tube TOP
    const back = importCdx1(exportCdx1(d));
    const fins = flatten(back.tree.components).find((c) => c.type === 'trapezoidfinset')!;
    // Tube 1.0 m, root 0.15 m: bottom-referenced offset −0.85 puts the fin
    // front edge at the tube top (the old code exported offset 0 = bottom).
    expect(fins.position?.method).toBe('bottom');
    expect(fins.position?.offset).toBeCloseTo(-0.85, 6);
  });

  it('every bundled .CDX1 fixture builds in the kernel', async () => {
    // The regression this pins: a fin with TipChord 0 on a boat tail produced a
    // repeated tip point, which the kernel refuses as a self-intersection —
    // buildTree died (then with "Unknown format conversion: g", from a %g log
    // line patched on 2026-09-22) and the design had no CG/CP/Simulate.
    // Import-only assertions were green throughout, so the build is the test.
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    for (const name of ['Complex.Two-Stage.CDX1', 'Show-off.CDX1', 'Three-stage rocket.CDX1',
      'ARCAS-Long - 2.CDX1', 'RMA53D02 - 2.CDX1']) {
      resetEngine();
      const r = importCdx1(fixture(name));
      const info = OrkRocket.buildTree(engineTree(r.tree)).staticInfo();
      expect(Number.isFinite(info.mass), `${name}: mass`).toBe(true);
      expect(info.mass, `${name}: mass > 0`).toBeGreaterThan(0);
      expect(Number.isFinite(info.cp), `${name}: cp`).toBe(true);
    }
  }, 120000);

  /**
   * ACCEPTANCE for the protuberance component (§7.5e), measured end to end:
   * open Chuck Rogers' own "ARCAS-Long - 2.CDX1", lower it, and see what the
   * kernel's total CD actually does — against the same design with the
   * protuberance removed.
   *
   * RE-MEASURED 2026-08-25 after the streamlined classes became
   * body-CD-referenced (RASAero's Streamlined Protuberance Method, TRF 197641
   * #1 — see treeModel.protuberanceCd):
   *
   *   frontal area 0.178 in² of a 2.25 in body (3.976 in² reference)
   *     ⇒ area ratio 0.044768
   *   body CD at Mach 0.3, fins stripped: 0.311401 without base drag,
   *     0.354024 with it
   *   ⇒ ΔCD = 0.354024 × 0.044768 = +0.0158488 at Mach 0.3 — which is what the
   *     property panel quotes and what the scalar `overrideCD` carries.
   *     (It was +0.0098489 under the retired flat Cd 0.22.)
   *
   * RE-MEASURED AGAIN 2026-09-04, when the Mach-flatness went (v0.103). The
   * comment this replaces predicted RASAero's own per-Mach answer for this
   * design — area ratio × the body CD at each Mach, Re-matched to the file's
   * Mach–Alt table — as +0.015808 at M0.3, +0.015857 at M0.6, +0.018063 at
   * M1.0 and +0.013111 at M1.8. The kernel now delivers 0.01580732,
   * 0.01585695, 0.01806251 and 0.01311074 at those four Mach numbers: the
   * prediction, reproduced to six decimals, because it is the same arithmetic
   * done in the right place. Over the whole M0.05–5.0 grid the increment runs
   * +0.0060402 (M5.0) to +0.0206119 (M1.10) — a 3.41× swing where the frozen
   * scalar charged 0.0158488 at all 198 points.
   *
   * The reference the kernel uses is the SymmetricComponent half of friction +
   * pressure + base, accumulated in place. On this design that reproduces the
   * separately built stripped rocket below to 1.1e-16 absolute at every one of
   * the 198 points, and `lengthAerodynamic` is 1.3589027178054358 m with the
   * fins and without — which is why the two are identical and not merely close.
   *
   * RE-MEASURED 2026-10-08 (OpenRocket #3237, decision 70: body skin-friction
   * fineness taken on the DIAMETER, all models). Body friction rises by
   * (1+R/L)/(1+R/2L), so the body-CD reference and everything proportional to it
   * moved: body CD at M0.3 0.311401 -> 0.314104 without base, 0.354024 ->
   * 0.356727 with it; quoted increment 0.0158488 -> 0.0159699 (+0.76 %);
   * delivered 0.0159279 / 0.0159665 / 0.0181676 / 0.0132012 at M0.3 / 0.6 /
   * 1.0 / 1.8; grid +0.0060865 (M5.0) to +0.0207165 (M1.10); panel-vs-flown
   * gap 0.26 % as before. The area ratio and the method are unchanged; the
   * figures above this note are the earlier measurements, kept as history.
   *
   * And the things that must NOT move: friction, pressure and base CD, mass,
   * CG, CP, the reference diameter and the aerodynamic length — a protuberance
   * is drag and nothing else, exactly as RASAero prints it.
   */
  it('ARCAS: the imported protuberance delivers its frontal-area drag and nothing else', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { bodyDragReference, engineTree, protuberanceDeliveredCd, protuberanceFrontalArea, referenceArea } =
      await import('../tree/treeModel.js');
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    const prot = flatten(r.tree.components).find((c) => (c.type as string) === 'protuberance')!;
    const expected = protuberanceDeliveredCd(r.tree, prot);
    expect(expected).toBeCloseTo(0.0159699, 7);
    // …and it IS the method, not a number: area ratio × this body's own CD.
    const body = bodyDragReference(r.tree);
    expect(body.measured).toBe(true);
    expect(body.noBase).toBeCloseTo(0.3141045, 6);
    expect(body.withBase).toBeCloseTo(0.356727, 6);
    const ratio = protuberanceFrontalArea(prot) / referenceArea(r.tree);
    expect(ratio).toBeCloseTo(0.044768, 6);
    expect(expected).toBeCloseTo(ratio * body.withBase, 12);
    // The retired constant was 1.61× low on this design.
    expect(expected / (0.22 * ratio)).toBeCloseTo(1.6215, 3);

    const strip = (ns: ComponentNode[], types: string[]): ComponentNode[] => ns
      .filter((n) => !types.includes(n.type as string))
      .map((n) => (n.children ? { ...n, children: strip(n.children, types) } : n));
    const clone = () => JSON.parse(JSON.stringify(r.tree.components)) as ComponentNode[];
    // The same rocket with the bump removed — what the delta is measured against.
    const without = { ...r.tree, components: strip(clone(), ['protuberance']) };
    // Rogers' "Rocket Body Only" (TRF 197641 #1: "the simple expedient of removing
    // the Fins from the rocket"): the reference the kernel accumulates in place.
    const bodyOnly = { ...r.tree, components: strip(clone(), ['protuberance', 'trapezoidfinset']) };

    // The file's own Mach-Alt table (its rows are the harness's arcas machAlt).
    const opts = {
      machMin: 0.05, machMax: 5, machStep: 0.025, aoaDeg: 0,
      machAlt: r.machAlt ?? undefined,
    };
    const run = (t: typeof r.tree) => {
      resetEngine();
      const rocket = OrkRocket.buildTree(engineTree(t));
      return { info: rocket.staticInfo(), sweep: rocket.dragSweep(opts) };
    };
    const a = run(r.tree);
    const b = run(without);
    const bodyRun = run(bodyOnly);
    // Stripping the fins must not move the aerodynamic length, or Re moves with it
    // and the stripped rocket stops being the kernel's own in-place reference.
    expect(bodyRun.info.lengthAerodynamic).toBe(a.info.lengthAerodynamic);

    // Drag: the METHOD at every Mach on the grid — area ratio × this body's own CD
    // including base drag — not the Mach 0.3 reading held for the whole flight.
    const delivered = a.sweep.machs.map((_, i) =>
      a.sweep.powerOff.total[i]! - b.sweep.powerOff.total[i]!);
    for (let i = 0; i < a.sweep.machs.length; i++) {
      expect(delivered[i]!).toBeCloseTo(ratio * bodyRun.sweep.powerOff.total[i]!, 9);
      // …and it is ALL override: the three computed buckets do not move.
      expect(a.sweep.powerOff.friction[i]!).toBeCloseTo(b.sweep.powerOff.friction[i]!, 12);
      expect(a.sweep.powerOff.pressure[i]!).toBeCloseTo(b.sweep.powerOff.pressure[i]!, 12);
      expect(a.sweep.powerOff.base[i]!).toBeCloseTo(b.sweep.powerOff.base[i]!, 12);
    }
    // AT THE QUOTING MACH THE PANEL AND THE KERNEL DIFFER SLIGHTLY ON THIS DESIGN,
    // and that is a real, stated limit rather than a rounding artifact. The panel
    // quotes `protuberanceDeliveredCd`, which is ratio x the APP's stripped-rocket
    // probe; the kernel charges ratio x the body CD it accumulates IN PLACE. Those
    // agree to 0-1 ulp on a body-only fixture, but this one's fins overhang the
    // airframe, and `getLengthAerodynamic()` - which sets both the Reynolds number
    // and the roughness limit - shortens when the fins come off. Measured here:
    // panel 0.01584884, flown 0.01580732, a 0.26 % gap, i.e. 0.0000415 of CD
    // (2026-10-08, after #3237: panel 0.01596987, flown 0.01592791, 0.26 %, 0.0000420).
    // THE FLOWN NUMBER IS THE TRUTH; the panel's is an estimate of it.
    const at = (m: number) => a.sweep.machs.findIndex((x) => Math.abs(x - m) < 1e-9);
    expect(delivered[at(0.3)]!).toBeCloseTo(expected, 4);
    expect(Math.abs(delivered[at(0.3)]! - expected) / expected).toBeLessThan(0.005);
    // …and the four points the previous, Mach-flat version of this test predicted
    // RASAero would give, which are now what the kernel actually delivers.
    expect(delivered[at(0.3)]!).toBeCloseTo(0.0159279, 7);
    expect(delivered[at(0.6)]!).toBeCloseTo(0.0159665, 7);
    expect(delivered[at(1.0)]!).toBeCloseTo(0.0181676, 7);
    expect(delivered[at(1.8)]!).toBeCloseTo(0.0132012, 7);
    // The whole curve: a 3.4× swing, where the frozen scalar had a span of exactly 1.
    expect(Math.min(...delivered)).toBeCloseTo(0.0060865, 7);   // M5.0
    expect(Math.max(...delivered)).toBeCloseTo(0.0207165, 7);   // M1.10, transonic peak
    expect(Math.max(...delivered) / Math.min(...delivered)).toBeGreaterThan(3);
    // Statics: untouched, to the last bit.
    expect(a.info.mass).toBe(b.info.mass);
    expect(a.info.cg).toBe(b.info.cg);
    expect(a.info.cp).toBe(b.info.cp);
    expect(a.info.cna).toBe(b.info.cna);
    expect(a.info.refDiameter).toBe(b.info.refDiameter);
    expect(a.info.lengthAerodynamic).toBe(b.info.lengthAerodynamic);
    expect(a.info.warningTexts).toEqual(b.info.warningTexts);
  }, 120000);

  it('resolves a transition fore radius from the part in front, not its own <Diameter>', () => {
    // .CDX1 stores <Diameter> as a duplicate of <RearDiameter> on a transition;
    // the real front diameter is implicit. Taking it literally made every
    // mid-body transition a cylinder and stepped the airframe.
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    const parts = flatten(r.tree.components);
    const transitions = parts.filter((c) => c.type === 'transition' && c.name === 'Transition');
    expect(transitions.length).toBeGreaterThanOrEqual(2);
    // 3" tube -> 2.5" tube, then 2.5" -> 3": both are real tapers, not cylinders.
    for (const t of transitions) {
      expect(t['foreRadius']).not.toBeCloseTo(t['aftRadius'] as number, 9);
    }
  });

  it('writes the stepped fin can and recessed boat tail in Show-off at their original stations', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    const first = importCdx1(fixture('Show-off.CDX1'));
    const xml = exportCdx1({ name: 'Show-off', tree: first.tree });

    const finCan = /<FinCan>[\s\S]*?<\/FinCan>/.exec(xml)![0];
    expect(finCan).toMatch(/<PartType>FinCan<\/PartType>/);
    expect(finCan).toMatch(/<Length>2\.34<\/Length>/);
    expect(finCan).toMatch(/<Diameter>2\.73<\/Diameter>/);
    expect(finCan).toMatch(/<InsideDiameter>1\.5<\/InsideDiameter>/);
    expect(finCan).toMatch(/<ShoulderLength>0\.23<\/ShoulderLength>/);
    // Location is the HOST tube's aft station and Offset is the can's front
    // measured back from it — the file's own convention, −<Length> when flush.
    expect(finCan).toMatch(/<Location>8<\/Location>/);
    expect(finCan).toMatch(/<Offset>-2\.34<\/Offset>/);
    expect(finCan).toMatch(/<Fin>/); // the fins came back with it

    const boatTail = /<BoatTail>[\s\S]*?<\/BoatTail>/.exec(xml)![0];
    expect(xml.indexOf('</FinCan>')).toBeLessThan(xml.indexOf('<BoatTail>'));
    expect(boatTail).toMatch(/<PartType>BoatTail<\/PartType>/);
    expect(boatTail).toMatch(/<Location>19<\/Location>/);
    expect(boatTail).toMatch(/<RearDiameter>0\.25<\/RearDiameter>/);

    // <Booster><Location> is the SHOULDER start, not the body start — 19 here,
    // the same station the recessed boat tail claims. We used to add the
    // shoulder length, which walked the booster one shoulder aft on every
    // export → import.
    const booster = /<Booster>[\s\S]*?<\/Booster>/.exec(xml)![0];
    expect(booster).toMatch(/<Location>19<\/Location>/);

    // …and the whole trip is length-neutral, which is the point.
    const back = importCdx1(xml);
    resetEngine();
    const a = OrkRocket.buildTree(engineTree(first.tree)).staticInfo();
    resetEngine();
    const b = OrkRocket.buildTree(engineTree(back.tree)).staticInfo();
    expect(b.length).toBeCloseTo(a.length, 6);
    expect(b.length * 39.37).toBeCloseTo(22, 6);
  }, 120000);
});

describe('RASAero engine export (gated — see CDX1_ENGINE_EXPORT)', () => {
  // Single-stage with the mount tube id 'b'; the shipped RASAero list spells
  // this AeroTech motor J350W-L. Take the loaded case from the app catalogue.
  const j350 = MOTOR_DB.find(row => row.designation === 'J350W' && row.manufacturerAbbrev === 'AeroTech')!;
  const j350Motor = { designation: j350.designation, manufacturer: j350.manufacturerAbbrev,
    diameter: j350.diameter / 1000, length: j350.length / 1000 };
  const design = {
    name: 'EngineOut',
    tree: {
      name: 'EngineOut',
      components: [
        {
          type: 'stage' as const, id: 's0', name: 'Sustainer',
          children: [
            { type: 'nosecone' as const, id: 'n', length: 0.3048, aftRadius: 0.0381, thickness: 0.002, shape: 'ogive' },
            {
              type: 'bodytube' as const, id: 'b', length: 0.9144, outerRadius: 0.0381, thickness: 0.001,
              children: [
                { type: 'trapezoidfinset' as const, id: 'f', finCount: 3, rootChord: 0.1524, tipChord: 0.0762, sweep: 0.0762, height: 0.0762, thickness: 0.0032, position: { method: 'bottom' as const, offset: 0 } },
                { type: 'parachute' as const, id: 'p', diameter: 0.9144, deployEvent: 'apogee' },
              ],
            },
          ],
        },
      ],
    },
    launchMassKg: 2.72,
    launchCgM: 0.762,
    motors: { b: j350Motor },
  };

  it('writes the catalogue spelling by default', () => {
    expect(CDX1_ENGINE_EXPORT).toBe(true);
    const xml = exportCdx1(design);
    expect(xml).toContain('<SustainerEngine>J350W-L  (AT)</SustainerEngine>');
    expect(xml).toContain('<IncludeBooster1>False</IncludeBooster1>');
  });

  it('still writes no engine string when the caller opts out', () => {
    const xml = exportCdx1({ ...design, engineExport: false });
    expect(xml).not.toContain('Engine>');
  });

  it('writes the desktop engine string (two spaces) directly before SustainerLaunchWt', () => {
    const xml = exportCdx1({ ...design, engineExport: true });
    // RASAeroCommonConstants.OPENROCKET_TO_RASAERO_MOTOR parity:
    // 'DESIGNATION  (ABBREV)', exactly two spaces.
    expect(xml).toContain('<SustainerEngine>J350W-L  (AT)</SustainerEngine>\n<SustainerLaunchWt>');
    // A motorless single-stage sim still claims no boosters.
    expect(xml).toContain('<IncludeBooster1>False</IncludeBooster1>');
    expect(xml).toContain('<IncludeBooster2>False</IncludeBooster2>');
  });

  it('round-trips the engine through our own importer as a flight configuration', () => {
    const back = importCdx1(exportCdx1({ ...design, engineExport: true }));
    expect(back.configs.length).toBe(1);
    const motors = Object.values(back.configs[0]!.motors);
    expect(motors.length).toBe(1);
    expect(findDbMotor(motors[0]!.designation, undefined, MOTOR_DB, motors[0]!.manufacturer, motors[0]!.matchContext)).toBe(j350);
    expect(motors[0]!.manufacturer).toBe('AT');
    expect(motors[0]!.delay).toBe(Infinity); // RASAero is apogee-deploy: plugged
  });

  it('omits (never guesses) engines whose manufacturer RASAero does not document', () => {
    const xml = exportCdx1({
      ...design,
      motors: { b: { designation: 'D9', manufacturer: 'Klima' } },
      engineExport: true,
    });
    // A name RASAero's database lacks is the NRE — the whole reason for the gate.
    expect(xml).not.toContain('Engine>');
    expect(xml).toContain('<SustainerLaunchWt>'); // block still complete
  });

  it('maps manufacturers to RASAero abbreviations (desktop RASAeroCommonConstants parity)', () => {
    expect(rasaeroManufacturerAbbrev('AeroTech')).toBe('AT'); // thrustcurve abbrev
    expect(rasaeroManufacturerAbbrev('AeroTech-RMS')).toBe('AT'); // .eng variant
    expect(rasaeroManufacturerAbbrev('Cesaroni')).toBe('CTI');
    expect(rasaeroManufacturerAbbrev('Cesaroni Technology Inc.')).toBe('CTI'); // .ork full name
    expect(rasaeroManufacturerAbbrev('Estes')).toBe('ES');
    expect(rasaeroManufacturerAbbrev('Loki')).toBe('LR');
    expect(rasaeroManufacturerAbbrev('R.A.T.T. Works')).toBe('RTW'); // punctuation-normalized
    expect(rasaeroManufacturerAbbrev('Klima')).toBeNull(); // not in RASAero's set
    expect(rasaeroManufacturerAbbrev('EX')).toBeNull();
    expect(rasaeroManufacturerAbbrev(undefined)).toBeNull();
  });

  it('writes a booster engine with IncludeBooster1 True and round-trips both motors', () => {
    const twoStage = {
      name: 'TwoUp',
      tree: {
        components: [
          {
            type: 'stage' as const, id: 's0', name: 'Sustainer',
            children: [
              { type: 'nosecone' as const, id: 'n', length: 0.25, aftRadius: 0.0381, thickness: 0.002, shape: 'ogive' },
              { type: 'bodytube' as const, id: 'b0', length: 0.7, outerRadius: 0.0381, thickness: 0.001 },
            ],
          },
          {
            type: 'stage' as const, id: 's1', name: 'Booster',
            children: [
              {
                type: 'bodytube' as const, id: 'b1', length: 0.5, outerRadius: 0.0381, thickness: 0.001,
                children: [
                  { type: 'trapezoidfinset' as const, id: 'f1', finCount: 3, rootChord: 0.12, tipChord: 0.05, sweep: 0.05, height: 0.07, thickness: 0.003, position: { method: 'bottom' as const, offset: 0 } },
                ],
              },
            ],
          },
        ],
      },
      motors: {
        b0: { ...j350Motor, ignitionEvent: 'BURNOUT', ignitionDelay: 1.25 },
        b1: { designation: 'K550W', manufacturer: 'AeroTech' },
      },
      engineExport: true,
    };
    const xml = exportCdx1(twoStage);
    expect(xml).toContain('<SustainerIgnitionDelay>1.25</SustainerIgnitionDelay>');
    expect(xml).toContain('<Booster1Engine>K550W  (AT)</Booster1Engine>\n<Booster1LaunchWt>');
    expect(xml).toContain('<IncludeBooster1>True</IncludeBooster1>');
    expect(xml).toContain('<IncludeBooster2>False</IncludeBooster2>');
    const back = importCdx1(xml);
    expect(back.configs.length).toBe(1);
    const designations = Object.values(back.configs[0]!.motors)
      .map(m => findDbMotor(m.designation, undefined, MOTOR_DB, m.manufacturer, m.matchContext)?.designation).sort();
    expect(designations).toEqual(['J350W', 'K550W']);

    const kit = { ...labelMotor('G77R/L', 'AeroTech'), commonName: 'G77', propInfo: 'Redline' };
    const reload = { ...labelMotor('G77R', 'AeroTech'), commonName: 'G77', propInfo: 'Redline', type: 'reload' as const };
    const reopened = importCdx1(xml.replace('K550W  (AT)', 'G77-4R/L  (AT)'), { catalogue: [reload, kit] });
    expect(Object.values(reopened.configs[0]!.motors)).toContainEqual(expect.objectContaining({ designation: 'G77R/L', delay: 4 }));
  });

  const g80 = { ...MOTOR_DB.find(row => row.designation === 'G80T' && row.manufacturerAbbrev === 'AeroTech')!, delays: '6,7,8,9,10,11,12,13,14' };
  const g80Tree: RocketTree = { components: ['upper', 'lower'].map(id => ({
    type: 'stage', id, children: [{ type: 'bodytube', id: `${id}-tube`, length: 0.5, outerRadius: 0.0381, thickness: 0.001 }],
  })) };
  const g80Motor = { designation: g80.designation, manufacturer: g80.manufacturerAbbrev,
    diameter: g80.diameter / 1000, length: g80.length / 1000 };

  it.each([
    ['K270W', 'K270W', 'reload', 'P', Infinity, undefined],
    ['I599N', 'I599N', 'reload', 'P', Infinity, undefined],
    ['K480W', 'K480W', 'reload', '4,6,8,P', Infinity, undefined],
    ['E6-6', 'E6', 'SU', '4,6,8,P', 6, 6],
    ['G101T-8', 'G101T', 'reload', '5,8,12', 8, 8],
    ['J350W-OLD-10', 'J350W-OLD', 'reload', '6,10,14', 10, 10],
    ['I599N-P', 'I599N', 'reload', 'P', Infinity, 'plugged'],
    ['I599N-7', 'I599N', 'reload', 'P', 7, 7],
    ['I170G-7', 'I170G', 'reload', '4,6,8,10', 7, 7],
  ] as const)('reads the booster delay for %s and retains a bare factory-plugged setting on save', (name, designation, type, delays, delay, statedDelay) => {
    const row = { ...labelMotor(designation, 'AeroTech'), type, delays };
    const xml = fixture('Complex.Two-Stage.CDX1').replace('I170G  (AT)', name + '  (AT)');
    const imported = importCdx1(xml, { catalogue: [row] });
    const config = imported.configs[0]!;
    const ref = Object.values(config.motors).find(ref => ref.designation === designation)!;
    expect(ref.delay).toBe(delay);
    expect(ref.statedDelay).toBe(statedDelay);
    if (statedDelay === undefined) {
      const dimensions = MOTOR_DB.find(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === designation)!;
      const saved = exportCdx1({ tree: g80Tree, name: 'Plugged booster', motors: {
        'lower-tube': { designation, manufacturer: 'AeroTech', diameter: dimensions.diameter / 1000, length: dimensions.length / 1000, delay: ref.delay },
      } });
      const listed = cdx1MotorName({ designation, manufacturer: 'AeroTech', diameter: dimensions.diameter / 1000, length: dimensions.length / 1000 });
      expect(saved).toContain(`<Booster1Engine>${listed.kind === 'exact' || listed.kind === 'common' ? listed.entry.name : 'no listed name'}  (AT)</Booster1Engine>`);
      expect(Object.values(importCdx1(saved, { catalogue: [row] }).configs[0]!.motors))
        .toContainEqual(expect.objectContaining({ designation, delay: Infinity }));
      expect(Object.values(importCdx1(xml, { catalogue: [row], legacyRktDefaults: true }).configs[0]!.motors))
        .toContainEqual(expect.objectContaining({ designation, delay: 0 }));
    }
  });

  it('loads a bare single-use E6 on a booster at 0 s, like any other motor sold with a charge', () => {
    for (const [designation, type, delays] of [['E6', 'SU', '4,6,8,P'], ['D13W', 'reload', '4,7,10']] as const) {
      const row = { ...labelMotor(designation, 'AeroTech'), type, delays };
      const xml = fixture('Complex.Two-Stage.CDX1').replace('I170G  (AT)', designation + '  (AT)');
      const refs = Object.values(importCdx1(xml, { catalogue: [row] }).configs[0]!.motors).filter(ref => ref.designation === designation);
      expect(refs.map(ref => [ref.delay, ref.statedDelay]), designation).toEqual([[0, undefined]]);
    }
  });

  it('writes the raw G80T key and reads its four purchase aliases', () => {
    const notes: string[] = [];
    const g80Cdx = exportCdx1({ name: 'G80T booster', tree: g80Tree, notes,
      motors: { 'lower-tube': { ...g80Motor, delay: 9 } } });
    expect(g80Cdx).toContain('<Booster1Engine>G80T  (AT)</Booster1Engine>');
    expect(notes).toContain('.CDX1 drops the 9 s ejection delay for G80T. Save .ork to keep the motor delay.');
    const parsedG80 = importCdx1(g80Cdx, { catalogue: [g80] });
    expect(Object.values(parsedG80.configs[0]!.motors)).toContainEqual(expect.objectContaining({ designation: 'G80T', delay: 0 }));

    for (const [name, delay] of [['G80-7T', 7], ['G80-10T', 10], ['G80-13T', 13], ['G80T-14A', 14]] as const) {
      const parsed = importCdx1(g80Cdx.replace('G80T  (AT)', `${name}  (AT)`), { catalogue: [g80] });
      expect(Object.values(parsed.configs[0]!.motors)).toContainEqual(expect.objectContaining({ designation: 'G80T', delay }));
    }
  });

  it.each([
    ['the 9 s ejection delay', { delay: 9 }],
    ['the Auto (optimal) ejection delay', { delay: 14, autoDelay: true }],
    ['the plugged setting', { delay: Infinity }],
  ] as const)('discloses the G80T loss of %s once in the CDX1 preview', (phrase, selection) => {
    const motors = { 'lower-tube': { ...g80Motor, ...selection } };
    const losses = checkFormatLoss('cdx1', { tree: g80Tree, motors, launch: DEFAULT_CONDITIONS,
      configs: [], activeConfigId: null, measured: { massKg: null, cgM: null }, flightData: {} }).losses;
    expect(losses.filter(note => note.includes('G80T') && /ejection delay|plugged setting/.test(note))).toEqual([
      `.CDX1 drops ${phrase} for G80T. Save .ork to keep the motor delay.`,
    ]);
  });

  it('round-trips staged separation timers (Booster1SeparationDelay / Booster2Delay)', () => {
    // v0.071 made the ignition delays survive a .CDX1 round trip; the
    // separation timers were still hard-coded 0 on export, so a staged design
    // silently lost part of its staging every time it was written out.
    const mkStage = (id: string, name: string, delay: number) => ({
      type: 'stage' as const, id: `s_${id}`, name,
      separationEvent: 'burnout', separationDelay: delay,
      children: [
        {
          type: 'bodytube' as const, id, length: 0.5, outerRadius: 0.0381, thickness: 0.001,
          children: [
            { type: 'trapezoidfinset' as const, id: `f_${id}`, finCount: 3, rootChord: 0.12, tipChord: 0.05, sweep: 0.05, height: 0.07, thickness: 0.003, position: { method: 'bottom' as const, offset: 0 } },
          ],
        },
      ],
    });
    const xml = exportCdx1({
      ...design,
      tree: {
        ...design.tree,
        components: [...design.tree.components, mkStage('b1', 'Booster', 3), mkStage('b2', 'Booster 2', 1.5)],
      },
      launchStages: [{ mass: 1, cg: 0.4 }, { mass: 2, cg: 0.6 }, { mass: 2.72, cg: 0.762 }],
      motors: {
        ...design.motors,
        b1: { designation: 'K550W', manufacturer: 'AeroTech' },
        b2: { designation: 'L850W', manufacturer: 'AeroTech' },
      },
      engineExport: true,
    });
    expect(xml).toContain('<Booster1SeparationDelay>3</Booster1SeparationDelay>');
    expect(xml).toContain('<Booster2Delay>1.5</Booster2Delay>');
    // The importer keeps timers in configurations; the flight projection uses them.
    const back = importCdx1(xml);
    const flown = resolveFlightState(back.tree, back.configs.map(c => ({ ...c, motors: {} })), back.chosenConfigId, {}, {}).tree;
    expect(flown.components[1]!['separationEvent']).toBe('burnout');
    expect(flown.components[1]!['separationDelay']).toBe(3);
    expect(flown.components[2]!['separationEvent']).toBe('burnout');
    expect(flown.components[2]!['separationDelay']).toBe(1.5);
    const repaired = importCdx1(xml.replace('<Booster2Delay>1.5</Booster2Delay>', '<Booster2Delay>-0.5</Booster2Delay>'));
    expect(repaired.noteTiers?.filter(note => note.kind === 'I25.separation-delay')).toEqual([
      expect.objectContaining({ tier: 'caution', text: expect.stringMatching(/Booster 2.*-0\.5 s/i) }),
    ]);
    expect(resolveFlightState(repaired.tree, repaired.configs.map(c => ({ ...c, motors: {} })),
      repaired.chosenConfigId, {}, {}).tree.components[2]?.separationDelay ?? 0).toBe(0);
  });

  it('writes 0 for a separation delay RASAero cannot express (non-burnout event)', () => {
    // The field means "seconds after this booster's burnout"; an
    // ejection-charge separation's delay counts from a different event, so it
    // stays at RASAero's own 0 — the same guard the ignition delays apply.
    const booster = {
      type: 'stage' as const, id: 's1', name: 'Booster',
      separationDelay: 3, // kernel-default ejection event, no separationEvent set
      children: [
        {
          type: 'bodytube' as const, id: 'b1', length: 0.5, outerRadius: 0.0381, thickness: 0.001,
          children: [
            { type: 'trapezoidfinset' as const, id: 'f1', finCount: 3, rootChord: 0.12, tipChord: 0.05, sweep: 0.05, height: 0.07, thickness: 0.003, position: { method: 'bottom' as const, offset: 0 } },
          ],
        },
      ],
    };
    const xml = exportCdx1({
      ...design,
      tree: { ...design.tree, components: [...design.tree.components, booster] },
      launchStages: [{ mass: 1, cg: 0.4 }, { mass: 2.72, cg: 0.762 }],
      motors: { ...design.motors, b1: { designation: 'K550W', manufacturer: 'AeroTech' } },
      engineExport: true,
    });
    expect(xml).toContain('<Booster1SeparationDelay>0</Booster1SeparationDelay>');
  });

  it('writes the cumulative loaded mass and nose-referenced CG in both stage cells', () => {
    // RASAero's per-stage cells are the vehicle from the nose down to that
    // stage: a RASAero-written two-stage file carries sustainer 4.06 lb / CG
    // 35.96 in against booster1 5.64 lb / CG 43.06 in
    // (__fixtures__/Complex.Two-Stage.CDX1). Each prefix has its own loaded figures.
    const booster = {
      type: 'stage' as const, id: 's1', name: 'Booster',
      children: [
        {
          type: 'bodytube' as const, id: 'b1', length: 0.5, outerRadius: 0.0381, thickness: 0.001,
          children: [
            { type: 'trapezoidfinset' as const, id: 'f1', finCount: 3, rootChord: 0.12, tipChord: 0.05, sweep: 0.05, height: 0.07, thickness: 0.003, position: { method: 'bottom' as const, offset: 0 } },
          ],
        },
      ],
    };
    const xml = exportCdx1({
      ...design,
      tree: { ...design.tree, components: [...design.tree.components, booster] },
      launchStages: [{ mass: 1, cg: 0.4 }, { mass: 2.72, cg: 0.762 }],
      motors: { ...design.motors, b1: { designation: 'K550W', manufacturer: 'AeroTech' } },
      engineExport: true,
    });
    expect(xml).toContain('<SustainerLaunchWt>2.2046</SustainerLaunchWt>');
    expect(xml).toContain('<SustainerCG>15.748</SustainerCG>');
    expect(xml).not.toContain('<SustainerLaunchWt>5.9966</SustainerLaunchWt>');
    expect(xml).toContain('<Booster1LaunchWt>5.9966</Booster1LaunchWt>'); // 2.72 kg → lb
    expect(xml).toContain('<Booster1CG>29.9999</Booster1CG>'); // 0.762 m → in
    expect(xml).toContain('<Booster2LaunchWt>0</Booster2LaunchWt>'); // no third stage
    // The booster is still claimed, with its engine — unchanged behaviour.
    expect(xml).toContain('<Booster1Engine>K550W  (AT)</Booster1Engine>');
    expect(xml).toContain('<IncludeBooster1>True</IncludeBooster1>');
  });

  it('a three-stage design fills all three cumulative cells', () => {
    const mkStage = (id: string, name: string) => ({
      type: 'stage' as const, id: `s_${id}`, name,
      children: [
        {
          type: 'bodytube' as const, id, length: 0.5, outerRadius: 0.0381, thickness: 0.001,
          children: [
            { type: 'trapezoidfinset' as const, id: `f_${id}`, finCount: 3, rootChord: 0.12, tipChord: 0.05, sweep: 0.05, height: 0.07, thickness: 0.003, position: { method: 'bottom' as const, offset: 0 } },
          ],
        },
      ],
    });
    const xml = exportCdx1({
      ...design,
      tree: {
        ...design.tree,
        components: [...design.tree.components, mkStage('b1', 'Booster'), mkStage('b2', 'Booster 2')],
      },
      launchStages: [{ mass: 1, cg: 0.4 }, { mass: 2, cg: 0.6 }, { mass: 2.72, cg: 0.762 }],
      motors: {
        ...design.motors,
        b1: { designation: 'K550W', manufacturer: 'AeroTech' },
        b2: { designation: 'L850W', manufacturer: 'AeroTech' },
      },
      engineExport: true,
    });
    expect(xml).toContain('<SustainerLaunchWt>2.2046</SustainerLaunchWt>');
    expect(xml).toContain('<Booster1LaunchWt>4.4092</Booster1LaunchWt>');
    expect(xml).toContain('<Booster1CG>23.622</Booster1CG>');
    expect(xml).toContain('<Booster2LaunchWt>5.9966</Booster2LaunchWt>');
    expect(xml).toContain('<Booster2CG>29.9999</Booster2CG>');
    expect(xml).toContain('<IncludeBooster2>True</IncludeBooster2>');
  });

  it('keeps the single-stage sustainer cells (the RASAero-proven combination)', () => {
    const xml = exportCdx1({ ...design, engineExport: true });
    expect(xml).toContain('<SustainerLaunchWt>5.9966</SustainerLaunchWt>');
    expect(xml).toContain('<SustainerCG>29.9999</SustainerCG>');
    expect(xml).toContain('<Booster1LaunchWt>0</Booster1LaunchWt>');
    expect(xml).toContain('<Booster1CG>0</Booster1CG>');
  });
});

/**
 * A RASAero file's first <Simulation> is often a sustainer-only study, with
 * <IncludeBooster1>False</IncludeBooster1> or an engine string we cannot parse.
 * Opening it left the launch stage motorless: the rocket sat on the pad and the
 * kernel aborted with "no motors ignited", while a later simulation in the very
 * same file flew.
 */
describe('RASAero — which simulation gets opened', () => {
  /**
   * A real two-stage file from the beta corpus. Its FIRST <Simulation> carries
   * <IncludeBooster1>False</IncludeBooster1>, so the launch stage gets no motor
   * and the rocket cannot leave the pad — the kernel aborts with "no motors
   * ignited" and the user sees a two-point flight to 0 m. Later simulations in
   * the same file fly.
   */
  it('skips a first simulation that leaves the launch stage without a motor', () => {
    const r = importCdx1(fixture('launch-stage-motorless.CDX1'));
    // More than one configuration is declared, and the applied one is NOT the first.
    expect(r.configs.length).toBeGreaterThan(1);
    expect(r.chosenConfigId).not.toBe(r.configs[0]!.id);
    // A motor is on a mount inside the LAST stage — the one that has to light first.
    const stages = r.tree.components.filter((c) => c.type === 'stage');
    const bottomMounts = new Set<string>();
    const walk = (nodes: ComponentNode[]) => {
      for (const n of nodes) {
        if (n['motorMount'] === true && n.id) bottomMounts.add(n.id);
        walk(n.children ?? []);
      }
    };
    walk(stages[stages.length - 1]?.children ?? []);
    expect(Object.keys(r.motors).some((id) => bottomMounts.has(id))).toBe(true);
    // …and the note names both simulations by their number IN THE FILE.
    expect(r.notes.join(' ')).toMatch(/Simulation 1 in this file puts no motor on the launch stage/);
    expect(r.notes.join(' ')).toMatch(/Simulation \d+ was opened instead/);
  });

  it('never opens a silently unflyable configuration when every simulation excludes the booster', () => {
    // The silent variant of the case above: EVERY simulation carries
    // <IncludeBooster1>False</IncludeBooster1>, so no configuration motors the
    // tree's bottom stage at all. The sustainer used to be keyed 'burnout' —
    // waiting on a booster that never lights — so the kernel aborted "no
    // motors ignited" with no explanatory note anywhere.
    const xml = fixture('Complex.Two-Stage.CDX1')
      .replace(/<IncludeBooster1>True<\/IncludeBooster1>/g, '<IncludeBooster1>False</IncludeBooster1>');
    const r = importCdx1(xml);
    expect(r.configs.length).toBe(2);
    // Each configuration's lone motor (the sustainer's) ignites at LAUNCH.
    for (const cfg of r.configs) {
      const motors = Object.values(cfg.motors);
      expect(motors).toHaveLength(1);
      expect(motors[0]!.ignitionEvent).toBe('launch');
    }
    // …and the import says what happened and what to do about it.
    expect(r.notes.join(' ')).toMatch(/Booster is excluded in RASAero simulation 1/);
    expect(r.notes.join(' ')).toMatch(/flies along unpowered/);
  });

  it('drops the slot ignition delay when a motor is rekeyed to launch', () => {
    // SustainerIgnitionDelay counts from the stage BELOW's burnout, and RASAero
    // ignores it in a sim that excludes that stage. Keeping it on the rekeyed
    // 'launch' motor made the delay launch-clock-relative instead: a
    // SustainerIgnitionDelay=8 file whose sims all set IncludeBooster1=False
    // imported as a rocket sitting on the pad for 8 s — a flight RASAero never
    // produces.
    const xml = fixture('Complex.Two-Stage.CDX1')
      .replace(/<IncludeBooster1>True<\/IncludeBooster1>/g, '<IncludeBooster1>False</IncludeBooster1>')
      .replace(/<SustainerIgnitionDelay>0<\/SustainerIgnitionDelay>/g, '<SustainerIgnitionDelay>8</SustainerIgnitionDelay>');
    const r = importCdx1(xml);
    for (const cfg of r.configs) {
      const m = Object.values(cfg.motors)[0]!;
      expect(m.ignitionEvent).toBe('launch');
      expect(m.ignitionDelay).toBe(0);
    }
  });

  it('leaves a file whose first simulation is flyable alone', () => {
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    expect(r.chosenConfigId).toBe(r.configs[0]?.id ?? null);
    expect(r.notes.join(' ')).not.toMatch(/opened instead/);
  });
});

/**
 * The measured launch weight and CG (`<SustainerLaunchWt>` / `<SustainerCG>`
 * and the Booster1/Booster2 twins). These used to be read only to print a note
 * saying they were NOT applied, and the fabricated 2 mm-wall mass distribution
 * flew instead — 36 of the 39 corpus files carrying one imported at under HALF
 * their own stated loaded weight, which made them statically unstable
 * (docs/research/trf-file-corpus-2026-08-25.md §1). Every assertion below is on
 * a field that did not exist on these nodes before that fix.
 */
describe('RASAero import — measured launch weight and CG', () => {
  const LB = 2.20462262;
  const IN = 39.37;
  const lbToKg = (lb: number) => lb / LB;
  /** The catalog mass the app will actually load for a designation, in kg —
      sourced from the same `findDbMotor` the importer and App both call, so a
      motor-database refresh moves the expectation with the code. */
  const motorKg = async (designation: string): Promise<number> => {
    const { findDbMotor } = await import('./motorDb.js');
    return findDbMotor(designation)!.totalWeightG / 1000;
  };

  it('inverts RASAero’s CUMULATIVE stack weights on a RASAero-written two-stage file', async () => {
    // Complex.Two-Stage.CDX1, simulation 1: sustainer 4.06 lb / J90W,
    // booster1 5.64 lb / I170G. Booster1LaunchWt is the WHOLE STACK plus both
    // motors, so the booster's own mass needs the sustainer's 4.06 lb taken
    // out as well as its own motor — the inversion desktop's
    // applyBooster1MassOverride does and our exporter's comment describes.
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    const [sustainer, booster] = r.tree.components as [ComponentNode, ComponentNode];
    const j90w = await motorKg('J90W');
    const i170g = await motorKg('I170G');

    expect(sustainer['overrideMass']).toBeCloseTo(lbToKg(4.06) - j90w, 9);
    expect(sustainer['overrideSubcomponentsMass']).toBe(true);
    expect(booster['overrideMass']).toBeCloseTo(lbToKg(5.64) - i170g - lbToKg(4.06), 9);
    expect(booster['overrideSubcomponentsMass']).toBe(true);
    // Reading the cell as the booster's OWN loaded weight would give this,
    // 5.6x too heavy — the failure the cumulative inversion exists to prevent.
    expect(booster['overrideMass']).not.toBeCloseTo(lbToKg(5.64) - i170g, 3);
    // The note carries the arithmetic in the file's own units.
    expect(r.notes.join(' ')).toMatch(/Applied from simulation 1.*1842 g \(4\.06 lb\) − J90W.*= 989 g \(2\.18 lb\)/);
    expect(r.notes.join(' ')).toMatch(/2558 g \(5\.64 lb\) − I170G 528 g \(1\.16 lb\) − 1842 g \(4\.06 lb\) above = 189 g \(6\.66 oz\)/);
    // …and the note that used to say the opposite is gone.
    expect(r.notes.join(' ')).not.toMatch(/not applied to the stages/);
  });

  it('safely reads older app exports with 0 above the last stage', async () => {
    // Older app versions filled only the bottom stage's cumulative cells —
    // handed one loaded mass for the whole rocket, they wrote 0 into every
    // stage above, RASAero's own "not entered". Reading that 0 back as a real
    // stated weight subtracts nothing from the booster's cumulative cell and
    // drops the WHOLE stack's mass onto the booster alone, on top of the
    // sustainer's un-overridden fabricated mass: heavier every pass, CG wrong,
    // and a stable design flipped unstable. Desktop has the same hole; we
    // keep accepting the older files safely.
    // Exactly the shape older app versions emitted for a two-stage design: the bottom
    // stage's cumulative cells filled, the sustainer's zeroed. Built by
    // zeroing one cell of a real RASAero file so nothing else varies.
    const ours = fixture('Complex.Two-Stage.CDX1')
      .replace(/<SustainerLaunchWt>[^<]*</, '<SustainerLaunchWt>0<');
    const stages = importCdx1(ours).tree.components as ComponentNode[];

    // Nothing above the bottom stage stated a weight, so nothing above it is
    // overridden — the honest outcome, not an invented one.
    expect(stages[0]?.['overrideMass']).toBeUndefined();
    // And the booster must NOT quietly absorb the whole stack. Before the
    // guard it took 5.64 lb − its own motor − 0, i.e. the sustainer's mass too.
    const i170g = await motorKg('I170G');
    expect(stages[1]?.['overrideMass'] ?? 0).not.toBeCloseTo(lbToKg(5.64) - i170g, 6);
    expect(stages[1]?.['overrideMass']).toBeUndefined();
  });

  /**
   * The backout lookup must resolve to the SAME catalogue row the app will
   * mount. Until 2026-09-21 it passed the designation alone while
   * `matchImportedMotor` also passed the manufacturer (motorMatch.ts:192), so
   * on a designation two makers share the mass subtracted here could come
   * from a different motor than the one that flies. 33 designations in the
   * shipped catalogue are shared; H130W is the cleanest — AeroTech's is 237 g
   * and KBA's 709 g, and both publish a mass, so the override lands either
   * way and a regression reads as a 472 g airframe, not as a skip.
   */
  it('backs out the motor the manufacturer names, not the first of that designation', async () => {
    const { findDbMotor } = await import('./motorDb.js');
    const kba = findDbMotor('H130W', undefined, undefined, 'KBA')!;
    const at = findDbMotor('H130W', undefined, undefined, 'AT')!;
    // Guard the premise: if a catalogue refresh ever unshares this
    // designation the test must fail loudly rather than pass vacuously.
    expect(kba.manufacturerAbbrev).toBe('KBA');
    expect(kba.totalWeightG).not.toBeCloseTo(at.totalWeightG, 1);

    const f = fixture('Wildman_Mach 2 this one.CDX1')
      .replaceAll('<SustainerEngine>K805G  (AT)</SustainerEngine>',
        '<SustainerEngine>H130W  (KBA)</SustainerEngine>');
    const sustainer = (importCdx1(f).tree.components as ComponentNode[])[0]!;
    const stated = lbToKg(7.3);
    expect(sustainer['overrideMass']).toBeCloseTo(stated - kba.totalWeightG / 1000, 9);
    expect(sustainer['overrideMass']).not.toBeCloseTo(stated - at.totalWeightG / 1000, 3);
  });

  it('takes the weights from the CHOSEN simulation, not the first one', () => {
    // launch-stage-motorless.CDX1's simulation 1 leaves the launch stage
    // unpowered, so the importer opens simulation 2 — and 2 states 3.5 lb
    // where 1 states 3. Desktop applies the FIRST simulation's numbers; we
    // deliberately differ, because the motor backed out of the weight has to
    // be the motor actually loaded, and that is the chosen configuration's.
    const r = importCdx1(fixture('launch-stage-motorless.CDX1'));
    expect(r.notes.join(' ')).toMatch(/Simulation 2 was opened instead/);
    const sustainer = r.tree.components[0]!;
    expect((sustainer['overrideMass'] as number) * LB).toBeCloseTo(3.5 - 2.725, 3);
    expect((sustainer['overrideMass'] as number) * LB).not.toBeCloseTo(3 - 2.725, 3);
    expect(r.notes.join(' ')).toMatch(/Applied from simulation 2/);
  });

  it('treats a LaunchWt of 0 as RASAero’s "not entered", and still uses the CG', () => {
    // ARCAS-Long - 2.CDX1: SustainerLaunchWt 0 with SustainerCG 37.42 and no
    // engine. Desktop skips the mass override on 0 and applies the CG
    // unchanged (no motor to back out) — so do we.
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    const sustainer = r.tree.components[0]!;
    expect(sustainer['overrideMass']).toBeUndefined();
    expect(sustainer['overrideSubcomponentsMass']).toBeUndefined();
    expect(sustainer['overrideCGX']).toBeCloseTo(37.42 / IN, 9);
    expect(sustainer['overrideSubcomponentsCG']).toBe(true);
    // With a stage still on its computed mass, the 2 mm-wall caveat stands.
    expect(r.notes.join(' ')).toMatch(/walls default to 2 mm \(0\.079 in\); review masses/);
  });

  it('skips a booster whose LaunchWt is 0 even with IncludeBooster1 True', () => {
    // Show-off.CDX1 keeps IncludeBooster1 True over a 0 Booster1LaunchWt —
    // RASAero's own "not entered", not a real zero.
    const r = importCdx1(fixture('Show-off.CDX1'));
    for (const st of r.tree.components) {
      expect(st['overrideMass']).toBeUndefined();
      expect(st['overrideCGX']).toBeUndefined();
    }
    // And the sustainer's 1 lb is skipped for a different reason worth saying
    // out loud: Apogee's 1/4A2 is catalogued with no loaded weight, so it
    // cannot be backed out — and App cannot load it either.
    expect(r.notes.join(' ')).toMatch(/1\/4A2/);
    expect(r.notes.join(' ')).toMatch(/isn’t in the motor database with a loaded weight/);
  });

  it('never overrides with a mass the subtraction cannot produce', () => {
    // launch-stage-motorless.CDX1 simulation 2: Booster1LaunchWt 14 lb with an
    // M1350W (10.6 lb) on it and 3.5 lb of sustainer above — 14 − 10.6 − 3.5 =
    // −0.1 lb. Desktop would write a mass here; a negative one is exactly the
    // authoritative-looking wrong number the guards exist for.
    const r = importCdx1(fixture('launch-stage-motorless.CDX1'));
    const booster = r.tree.components[1]!;
    expect(booster['overrideMass']).toBeUndefined();
    expect(booster['overrideCGX']).toBeUndefined();
    expect(r.notes.join(' ')).toMatch(/NOT applied from the RASAero simulation/);
    expect(r.notes.join(' ')).toMatch(/leaves -45\.3 g \(-1\.6 oz\), which is not a mass/);
  });

  it('applies the booster CG once the airframe matches RASAero’s own', () => {
    // HISTORY, because this test used to assert the opposite. Complex.Two-Stage's
    // booster CG landed 6.06 in AHEAD of the booster's own front and was
    // skipped — not because the file disagreed with itself, but because OUR
    // airframe disagreed with RASAero's: we stacked the fin can behind its tube
    // and the boat tail above the booster, which pushed the booster stage 9 in
    // aft of where the file puts it. Both are inline pods now, the booster
    // starts at the 55 in its own <Location> states, and the back-transform
    // lands inside the stage. The skip line is gone with its cause.
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    const booster = r.tree.components[1]!;
    expect(booster['overrideCGX']).toBeCloseTo(0.138803089, 9); // 5.465 in from the booster's own front
    expect(booster['overrideSubcomponentsCG']).toBe(true);
    expect(booster['overrideMass']).toBeDefined();
    expect(r.notes.join(' ')).toMatch(/CG 138\.803 mm \(5\.465 in\) from its own front/);
    expect(r.notes.join(' ')).not.toMatch(/which is outside the stage/);
  });

  it('still refuses a back-transformed CG that lands outside the stage', () => {
    // The guard itself, on the same file with its booster CG moved 2 in aft.
    // The back-transform is a lever — 43.06 in lands 5.46 in into the booster,
    // 45.00 in lands 31.77 in into a 10.00 in stage — so a stated CG that
    // cannot be true is not a small error, and writing it anyway would be
    // exactly the authoritative-looking wrong number these guards exist for.
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1')
      .replace('<Booster1CG>43.06</Booster1CG>', '<Booster1CG>45</Booster1CG>'));
    const booster = r.tree.components[1]!;
    expect(booster['overrideCGX']).toBeUndefined();
    expect(booster['overrideSubcomponentsCG']).toBeUndefined();
    expect(booster['overrideMass']).toBeDefined(); // mass is frame-independent
    expect(r.notes.join(' ')).toMatch(/<Booster1CG> of 1143 mm \(45 in\) works out to .*which is outside the stage/);
  });

  it('applies nothing at all to a file with no <Simulation> block', () => {
    for (const name of ['Three-stage rocket.CDX1', 'RMA53D02 - 2.CDX1']) {
      const r = importCdx1(fixture(name));
      for (const st of r.tree.components) {
        expect(st['overrideMass'], name).toBeUndefined();
        expect(st['overrideCGX'], name).toBeUndefined();
      }
      expect(r.notes.join(' '), name).not.toMatch(/Applied from/);
    }
  });

  it('ACCEPTANCE: the kernel flies the file’s own loaded mass and CG', async () => {
    // End to end, in the real kernel: write a .CDX1 whose simulation states a
    // 4.5 kg rocket balancing at 0.85 m with a J90W in it, read it back, load
    // that motor — and the rocket the kernel builds must weigh and balance
    // exactly what the file said. That is the whole point of backing the motor
    // out of the cell: put it back and you get the author's numbers.
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    const { findDbMotor } = await import('./motorDb.js');

    const single = {
      name: 'Weighed',
      tree: {
        name: 'Weighed',
        components: [{
          type: 'stage' as const, id: 's0', name: 'Sustainer',
          children: [
            { type: 'nosecone' as const, id: 'n', length: 0.3, aftRadius: 0.0508, thickness: 0.002, shape: 'ogive', shapeParameter: 1 },
            {
              type: 'bodytube' as const, id: 'b', length: 1.0, outerRadius: 0.0508, thickness: 0.001,
              children: [{
                type: 'trapezoidfinset' as const, id: 'f', finCount: 4, rootChord: 0.15, tipChord: 0.07,
                sweep: 0.05, height: 0.11, thickness: 0.004, position: { method: 'bottom' as const, offset: 0 },
              }],
            },
          ],
        }],
      },
      launchMassKg: 4.5,
      launchCgM: 0.85,
      motors: { b: { designation: 'J90W', manufacturer: 'AeroTech' } },
      engineExport: true,
    };
    const back = importCdx1(exportCdx1(single));
    const stage = back.tree.components[0]!;
    expect(stage['overrideMass']).toBeDefined();
    expect(stage['overrideCGX']).toBeDefined();

    const db = findDbMotor('J90W')!;
    // The MotorSpec fetchMotorSpec would build for this catalog entry: the
    // loaded mass is totalWeightG and the CG is the geometric middle.
    const spec = {
      designation: db.designation,
      diameter: db.diameter / 1000,
      length: db.length / 1000,
      times: [0, 1],
      thrusts: [90, 0],
      masses: [db.totalWeightG / 1000, (db.totalWeightG - db.propWeightG) / 1000],
      cgX: db.length / 2000,
      ejectionDelay: 0,
    };
    const mountId = Object.keys(back.motors)[0]!;
    resetEngine();
    const rocket = OrkRocket.buildTree(engineTree(back.tree));
    rocket.setMotorById(mountId, spec);
    const info = rocket.staticInfo();
    // 4 decimals is the .CDX1 cell's own precision (pounds and inches, fmt()).
    expect(info.mass).toBeCloseTo(4.5, 4);
    expect(info.cg).toBeCloseTo(0.85, 4);
    // …and the dry structure is the loaded rocket minus exactly that motor.
    expect(info.massEmpty).toBeCloseTo(4.5 - db.totalWeightG / 1000, 4);
  }, 120000);

  it('ACCEPTANCE: the kernel honours the stage overrides on a two-stage file', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    const sum = r.tree.components.reduce((a, st) => a + (st['overrideMass'] as number), 0);
    resetEngine();
    const info = OrkRocket.buildTree(engineTree(r.tree)).staticInfo();
    // Subcomponents-overriding stage masses: the whole airframe IS the sum,
    // with none of the 2 mm-wall mass surviving underneath.
    expect(info.massEmpty).toBeCloseTo(sum, 9);
    // For scale: 2.60 lb of airframe where the 2 mm walls made 1.12 lb.
    expect(info.massEmpty * LB).toBeCloseTo(2.5965, 3);
  }, 120000);
});

/**
 * RASAero's two <Recovery> slots are ordered by WHEN THEY FIRE — slot 1 is the
 * first event of the descent, which is why importCdx1 reads slot 1 back as
 * 'Drogue' and slot 2 as 'Main'. The exporter used to fill them in TREE order,
 * and a conventional dual-deploy is laid out main-first (payload bay ahead of
 * the booster tube), so the MAIN took slot 1 — a file RASAero's own editor
 * cannot author, in which the drogue never deploys.
 */
describe('RASAero export — dual-deploy recovery slot order', () => {
  const dualDeploy = (mainProps: Record<string, unknown>, drogueProps: Record<string, unknown>) => {
    const main: ComponentNode = { type: 'parachute', id: 'main', name: 'Main', diameter: 1.5, cd: 0.8 };
    const drogue: ComponentNode = { type: 'parachute', id: 'drogue', name: 'Drogue', diameter: 0.45, cd: 0.8 };
    Object.assign(main, mainProps);
    Object.assign(drogue, drogueProps);
    return {
      name: 'DualDeploy',
      tree: {
        name: 'DualDeploy',
        components: [{
          type: 'stage' as const, id: 's0', name: 'Sustainer',
          children: [
            { type: 'nosecone' as const, id: 'n', length: 0.3, aftRadius: 0.0508, thickness: 0.002, shape: 'ogive' },
            // The payload bay comes FIRST in the tree, which is where a
            // dual-deploy main lives — the tree position that used to win slot 1.
            { type: 'bodytube' as const, id: 'pay', length: 0.5, outerRadius: 0.0508, thickness: 0.001, children: [main] },
            {
              type: 'bodytube' as const, id: 'b', length: 0.9, outerRadius: 0.0508, thickness: 0.001,
              children: [
                { type: 'trapezoidfinset' as const, id: 'f', finCount: 3, rootChord: 0.15, tipChord: 0.07, sweep: 0.05, height: 0.11, thickness: 0.004, position: { method: 'bottom' as const, offset: 0 } },
                drogue,
              ],
            },
          ],
        }],
      },
      launchMassKg: 4.5,
      launchCgM: 0.85,
    };
  };

  // 213.36 m = 700 ft, the usual main altitude; the drogue is at apogee.
  const conventional = () => dualDeploy(
    { deployEvent: 'altitude', deployAltitude: 213.36 },
    { deployEvent: 'apogee' },
  );

  it('writes the apogee chute into slot 1 and the altitude chute into slot 2', () => {
    const xml = exportCdx1(conventional());
    expect(xml).toContain('<EventType1>Apogee</EventType1>');
    expect(xml).toContain('<EventType2>Altitude</EventType2>');
    // The canopies follow their events: slot 1 gets the drogue's 0.45 m
    // (17.7165 in), slot 2 the main's 1.5 m (59.055 in).
    expect(xml).toContain('<Size1>17.7165</Size1>');
    expect(xml).toContain('<Size2>59.055</Size2>');
    // Apogee deployment carries no altitude; 213.36 m is 700 ft.
    expect(xml).toContain('<Altitude1>0</Altitude1>');
    expect(xml).toContain('<Altitude2>700</Altitude2>');
  });

  it('round-trips the two chutes without swapping their names', () => {
    const back = importCdx1(exportCdx1(conventional()));
    const chutes = flatten(back.tree.components).filter((c) => c.type === 'parachute');
    expect(chutes.map((c) => c.name)).toEqual(['Drogue', 'Main']);
    const drogue = chutes[0]!;
    const main = chutes[1]!;
    expect(drogue['deployEvent']).toBe('apogee');
    expect(drogue['diameter']).toBeCloseTo(0.45, 4);
    expect(main['deployEvent']).toBe('altitude');
    expect(main['diameter']).toBeCloseTo(1.5, 4);
    expect(main['deployAltitude']).toBeCloseTo(213.36, 2);
  });

  it('puts the higher-altitude chute first when both deploy on altitude', () => {
    const back = importCdx1(exportCdx1(dualDeploy(
      { deployEvent: 'altitude', deployAltitude: 213.36 }, // 700 ft
      { deployEvent: 'altitude', deployAltitude: 457.2 }, // 1500 ft — opens first
    )));
    const chutes = flatten(back.tree.components).filter((c) => c.type === 'parachute');
    expect(chutes[0]!['deployAltitude']).toBeCloseTo(457.2, 2);
    expect(chutes[1]!['deployAltitude']).toBeCloseTo(213.36, 2);
  });

  it('never lets a chute RASAero cannot express take slot 1 from a real event', () => {
    // 'ejection' has no RASAero event type and exports as None. Tree order puts
    // it first; the real apogee event must still own slot 1.
    const xml = exportCdx1(dualDeploy({ deployEvent: 'ejection' }, { deployEvent: 'apogee' }));
    expect(xml).toContain('<EventType1>Apogee</EventType1>');
    expect(xml).toContain('<Event1>True</Event1>');
    expect(xml).toContain('<EventType2>None</EventType2>');
    expect(xml).toContain('<Event2>False</Event2>');
  });

  it('RECOV-CASE reads a mixed-case event the way the kernel flies it', () => {
    // The kernel lower-cases the event, so "Altitude" and "APOGEE" fly as altitude
    // and apogee; the writer and its loss check read them as written and sent
    // both chutes out as None, the drogue in slot 2.
    const design = dualDeploy({ deployEvent: 'Altitude', deployAltitude: 213.36, deployDelay: 1 }, { deployEvent: 'APOGEE' });
    const xml = exportCdx1(design);
    expect(xml).toContain('<EventType1>Apogee</EventType1>');
    expect(xml).toContain('<EventType2>Altitude</EventType2>');
    expect(xml).toContain('<Altitude2>700</Altitude2>');
    const losses = checkFormatLoss('cdx1', { tree: design.tree, motors: {}, launch: DEFAULT_CONDITIONS,
      configs: [], activeConfigId: null, measured: { massKg: null, cgM: null }, flightData: {} }).losses.join(' ');
    expect(losses).not.toContain('Unsupported parachute events');
    expect(cdx1RecoveryDelayNote(design.tree)).toContain('(1 s)');
  });
});

/**
 * RASAero II is a .NET application and writes numbers in the culture of the
 * machine it ran on. A comma decimal separator makes every geometry read
 * unparseable, and this importer's fallbacks are real dimensions (Diameter
 * 4 in, Length 12 in) — so the design used to arrive plausible and completely
 * wrong with the banner saying nothing.
 */
describe('RASAero import — unreadable numbers are reported, not swallowed', () => {
  it('B5b S1b-10 reports empty and whitespace numeric elements while absent stays silent', () => {
    for (const field of ['<Diameter/>', '<Diameter>  </Diameter>', '']) {
      const r = importCdx1(`<RASAeroDocument><FileVersion>2</FileVersion><RocketDesign>
        <NoseCone><Length>4</Length><Diameter>1</Diameter><Shape>Tangent Ogive</Shape></NoseCone>
        <BodyTube><Length>10</Length>${field}</BodyTube></RocketDesign></RASAeroDocument>`);
      const note = r.notes.find((n) => n.startsWith('Could not read'));
      if (field) expect(note).toContain('<Diameter> “(blank)”');
      else expect(note).toBeUndefined();
    }
  });

  const unreadable = `<RASAeroDocument>
  <FileVersion>2</FileVersion>
  <RocketDesign>
    <NoseCone><PartType>NoseCone</PartType><Length>4.5.1</Length><Diameter>1,0,736</Diameter>
      <Shape>Tangent Ogive</Shape><BluntRadius>0</BluntRadius><Location>0</Location></NoseCone>
    <BodyTube><PartType>BodyTube</PartType><Length>18.2 in</Length><Diameter>1.0,736</Diameter>
      <LaunchLugDiameter>0</LaunchLugDiameter><LaunchLugLength>0</LaunchLugLength></BodyTube>
  </RocketDesign>
</RASAeroDocument>`;

  it('names every tag it could not read, once each', () => {
    const note = importCdx1(unreadable).notes.find((n) => n.startsWith('Could not read'));
    expect(note).toBeDefined();
    // Two distinct tags across four elements — one entry per TAG, not per part,
    // or a 20-part file produces 60 notes nobody reads.
    expect(note).toMatch(/Could not read 2 numbers/);
    expect(note).toContain('<Length> “4.5.1”');
    expect(note).toContain('<Diameter> “1,0,736”');
  });

  const commaNote = 'This file writes its numbers with a decimal comma. The app reads them; desktop OpenRocket 24.12 does not.';
  const withComma = (point: string) => point.replace(/>(-?\d*)\.(\d+(?:E[+-]?\d+)?)</gi, '>$1,$2<').replace(/(<Item>)([^<]*)/g, (_all, tag: string, row: string) => tag + row.replace(/\./g, ','));

  it('reads a file from a machine with a decimal comma like the same file with a point', () => {
    // Every number of real files, their stored results and Mach-Alt tables included, written with a comma.
    for (const name of ['Complex.Two-Stage.CDX1', 'ThreeCarbYen-2018.CDX1', 'vb38-dragstudy02.CDX1', 'ARCAS-Long - 2.CDX1']) {
      const point = fixture(name), comma = withComma(point);
      expect(comma.match(/>-?\d*,\d+/g)!.length).toBeGreaterThan(20);
      // Part ids are counted up from import to import: number them within each result.
      const read = (xml: string) => { const r = importCdx1(xml), seen = new Map<string, string>();
        return JSON.stringify({ tree: r.tree, configs: r.configs, motors: r.motors, launch: r.launch, notes: r.notes.filter(note => note !== commaNote), machAlt: r.machAlt })
          .replace(/\bc\d+\b/g, id => seen.get(id) ?? (seen.set(id, `n${seen.size}`), seen.get(id)!)); };
      expect(read(comma)).toBe(read(point));
      expect(importCdx1(comma).notes.filter(note => note === commaNote)).toHaveLength(1);
      expect(importCdx1(point).notes).not.toContain(commaNote);
    }
    const table = importCdx1(withComma(fixture('ARCAS-Long - 2.CDX1'))).machAlt!;
    expect(table).toEqual(importCdx1(fixture('ARCAS-Long - 2.CDX1')).machAlt);
    expect(table.some(row => !Number.isInteger(row[0]))).toBe(true);
  });

  it('the separator most numbers have is the one of the file: a typed "1,500" among points is no 1.5, and a name decides nothing', () => {
    const file = (length: string, others: string, name = 'Rocket') => importCdx1(`<RASAeroDocument><RocketDesign><Comments>${name}</Comments>
      <NoseCone><Length>${others}</Length><Diameter>${others}</Diameter><Shape>Conical</Shape></NoseCone>
      <BodyTube><Length>${length}</Length><Diameter>${others}</Diameter></BodyTube></RocketDesign></RASAeroDocument>`);
    const tubeInches = (r: ReturnType<typeof importCdx1>) => (flatten(r.tree.components).find(c => c.type === 'bodytube')!['length'] as number) * 39.37;
    const typed = file('1,500', '2.5');
    expect(tubeInches(typed)).not.toBeCloseTo(1.5, 3);
    expect(typed.notes.join('\n')).toContain('1,500');
    expect(typed.notes).not.toContain(commaNote);
    expect(tubeInches(file('30,25', '2,5'))).toBeCloseTo(30.25, 3);
    expect(tubeInches(file('30,25', '2,5', '2.6'))).toBeCloseTo(30.25, 3);
    expect(tubeInches(file('30,25', '2,5', '2.6 inch, 3.0 fins'))).toBeCloseTo(30.25, 3);
    // One number with a comma, and a comment or free text with a point beside it.
    expect(tubeInches(file('30,25', '2', '2.6'))).toBeCloseTo(30.25, 3);
    expect(tubeInches(file('30,25', '2', 'Name<!-- <Length>20.6</Length> <Length>20.7</Length> -->'))).toBeCloseTo(30.25, 3);
    // Whole numbers and one that may be fifteen hundred: reported, not read as 1.5. Three decimals beside a sure one are decimals.
    const thousand = file('1,500', '2');
    expect(tubeInches(thousand)).not.toBeCloseTo(1.5, 3);
    expect(thousand.notes.join('\n')).toContain('1,500');
    expect(tubeInches(file('1,125', '2,5'))).toBeCloseTo(1.125, 3);
  });

  it('a file whose only fractions stand in its Mach-Alt table still names its separator', () => {
    const table = (rows: string) => importCdx1(`<RASAeroDocument><RocketDesign><BodyTube><Length>20</Length><Diameter>2</Diameter></BodyTube></RocketDesign>
      <MachAlt>${rows}</MachAlt></RASAeroDocument>`).machAlt?.map(([mach]) => mach);
    expect(table('<Item>0, 0</Item><Item>0,42, 1000</Item><Item>1,05, 2500,5</Item>')).toEqual([0, 0.42, 1.05]);
    expect(table('<Item>0, 0</Item><Item>0.42, 1000</Item><Item>1.05, 2500.5</Item>')).toEqual([0, 0.42, 1.05]);
    // A row with three columns is dropped, so it does not decide how "1,500" is read either.
    const odd = importCdx1(`<RASAeroDocument><RocketDesign><BodyTube><Length>1,500</Length><Diameter>2</Diameter></BodyTube></RocketDesign>
      <MachAlt><Item>0,42, 1000,5, 2000</Item></MachAlt></RASAeroDocument>`);
    expect(odd.notes.join('\n')).toContain('1,500');
    expect(odd.notes).not.toContain(commaNote);
  });

  it('still imports tolerantly, so the substituted number is visible in the design', () => {
    const r = importCdx1(unreadable);
    const tube = flatten(r.tree.components).find((c) => c.type === 'bodytube')!;
    // The 4 in fallback: on a BT-20-class model (0.736 in) that is 5.4x the
    // diameter and ~30x the reference area. The note exists to expose it.
    expect(tube['outerRadius']).toBeCloseTo(4 / 39.37 / 2, 6);
  });

  it('says nothing about a field that is merely ABSENT', () => {
    // RASAero legitimately omits fields; only present-but-unreadable is a
    // silent substitution.
    const sparse = `<RASAeroDocument><FileVersion>2</FileVersion><RocketDesign>
      <NoseCone><PartType>NoseCone</PartType><Length>4.5</Length><Diameter>0.736</Diameter>
        <Shape>Tangent Ogive</Shape></NoseCone>
      <BodyTube><PartType>BodyTube</PartType><Length>18.25</Length><Diameter>0.736</Diameter></BodyTube>
    </RocketDesign></RASAeroDocument>`;
    expect(importCdx1(sparse).notes.some((n) => n.startsWith('Could not read'))).toBe(false);
  });

  it('reports a hex literal as unreadable instead of reading it as a number', () => {
    // `Number('0x10')` is 16, so this tube used to import 16 in long with no
    // note. .NET never writes one, and reading it as sixteen inches is a guess
    // the desktop's parser does not make either (audit 2026-09-22).
    const hex = `<RASAeroDocument><FileVersion>2</FileVersion><RocketDesign>
      <NoseCone><PartType>NoseCone</PartType><Length>4.5</Length><Diameter>0.736</Diameter>
        <Shape>Tangent Ogive</Shape></NoseCone>
      <BodyTube><PartType>BodyTube</PartType><Length>0x10</Length><Diameter>0.736</Diameter></BodyTube>
    </RocketDesign></RASAeroDocument>`;
    const r = importCdx1(hex);
    const tube = flatten(r.tree.components).find((c) => c.type === 'bodytube')!;
    expect(tube['length']).not.toBeCloseTo(16 / 39.37, 6);
    expect(r.notes.find((n) => n.startsWith('Could not read'))).toContain('<Length> “0x10”');
  });

  it('says nothing on the real RASAero fixture files', () => {
    for (const f of ['Show-off.CDX1', 'Complex.Two-Stage.CDX1', 'Three-stage rocket.CDX1',
      'ARCAS-Long - 2.CDX1', 'RMA53D02 - 2.CDX1', 'launch-stage-motorless.CDX1']) {
      expect(importCdx1(fixture(f)).notes.some((n) => n.startsWith('Could not read'))).toBe(false);
    }
  });
});

/**
 * Format-audit rows 3 and 41. The surface map is DESKTOP'S, transcribed from
 * `RASAeroCommonConstants.RASAERO_TO_OPENROCKET_SURFACE` (24.12, `:340-364`)
 * and `OPENROCKET_TO_RASAERO_SURFACE` (`:367-388`) — a `.CDX1` opened here and
 * on the desktop has to get the same skin friction. Until v0.113 the table was
 * not desktop's, and nothing in these 1,758 lines asserted a finish at all.
 */
describe('RASAero surface finish is desktop’s map (audit rows 3/41)', () => {
  const withSurface = (surface: string): string =>
    `<?xml version="1.0"?><RASAeroDocument><RocketDesign>
      <Surface>${surface}</Surface>
      <NoseCone><PartType>NoseCone</PartType><Length>10</Length><Diameter>2</Diameter>
        <Shape>Von Karman Ogive</Shape></NoseCone>
      <BodyTube><PartType>BodyTube</PartType><Length>20</Length><Diameter>2</Diameter></BodyTube>
    </RocketDesign></RASAeroDocument>`;

  /** Every string RASAero writes, with the finish desktop maps it to. */
  const DESKTOP: [string, string][] = [
    ['Smooth (Zero Roughness)', 'mirror'],
    ['Polished', 'finishpolished'],
    ['Sheet Metal', 'optimum'],
    ['Smooth Paint', 'optimum'],
    ['Camouflage Paint', 'smooth'],
    ['Rough Camouflage Paint', 'normal'],
    ['Galvanized Metal', 'unfinished'],
    ['Cast Iron (Very Rough)', 'roughunfinished'],
  ];

  it.each(DESKTOP)('imports %s as %s', (surface, finish) => {
    const parts = flatten(importCdx1(withSurface(surface)).tree.components);
    const tube = parts.find((n) => n.type === 'bodytube')!;
    // 'normal' is the schema default and is deliberately not written to the
    // node — the absence IS regular paint.
    expect(tube['finish'] ?? 'normal').toBe(finish);
  });

  it('reads an unknown surface as regular paint and SAYS SO', () => {
    const r = importCdx1(withSurface('Anodised Unobtainium'));
    const tube = flatten(r.tree.components).find((n) => n.type === 'bodytube')!;
    expect(tube['finish'] ?? 'normal').toBe('normal');
    // Desktop warns here (RASAeroCommonConstants.java:361-363); so do we.
    expect(r.notes.some((n) => n.includes('Anodised Unobtainium'))).toBe(true);
  });

  it('the two strings the corpus actually uses changed, and one of them changes drag', () => {
    // 47 of the 60 corpus .CDX1 files carry one of these two; the census is
    // 25 "Smooth (Zero Roughness)" and 22 "Smooth Paint".
    const zero = flatten(importCdx1(withSurface('Smooth (Zero Roughness)')).tree.components)
      .find((n) => n.type === 'bodytube')!;
    const paint = flatten(importCdx1(withSurface('Smooth Paint')).tree.components)
      .find((n) => n.type === 'bodytube')!;
    expect(zero['finish']).toBe('mirror');        // was finishpolished (0.5 µm)
    expect(paint['finish']).toBe('optimum');      // was smooth (20 µm) — the mover
  });

  it('row 118 (a): exports desktop finish choices and the nearer RASAero roughness for Optimum', () => {
    // RASAero II Users Manual v1.0.2.0, p. 53, Table 1: sand roughness in inches.
    const roughnessInches = {
      'Smooth (Zero Roughness)': 0, 'Polished': 0.00005,
      'Sheet Metal': 0.00016, 'Smooth Paint': 0.00025,
      'Camouflage Paint': 0.0004, 'Rough Camouflage Paint': 0.0012,
      'Galvanized Metal': 0.006, 'Cast Iron (Very Rough)': 0.01,
    };
    const desktopExport = [
      ['mirror', 'Smooth (Zero Roughness)'], ['finishpolished', 'Polished'],
      ['optimum', 'Sheet Metal'], ['smooth', 'Camouflage Paint'],
      ['normal', 'Rough Camouflage Paint'], ['unfinished', 'Galvanized Metal'],
      ['roughunfinished', 'Cast Iron (Very Rough)'],
    ] as const;
    for (const [finish, surface] of desktopExport) {
      const tree = importCdx1(withSurface('Smooth Paint')).tree;
      for (const part of flatten(tree.components)) {
        part.finish = finish;
        delete part.surfaceRoughness;
      }
      expect(exportCdx1({ name: 'Finish', tree }), finish).toContain(`<Surface>${surface}</Surface>`);
    }
    const optimumM = 5e-6;
    expect(Math.abs(roughnessInches['Sheet Metal'] * 0.0254 - optimumM))
      .toBeLessThan(Math.abs(roughnessInches['Smooth Paint'] * 0.0254 - optimumM));
  });

  it('round-trips every finish through the exporter with nearest RASAero choices', () => {
    // RASAero has eight strings for our nine finishes, so POLISHED and ROUGH
    // must share. Desktop leaves both to an `else` that returns the SMOOTHEST
    // string; we send each to its nearest neighbour instead, which is one step
    // of roughness rather than the whole scale.
    const EXPORT: [string, string, string][] = [
      // finish            → RASAero string             → what a re-import gives
      ['mirror', 'Smooth (Zero Roughness)', 'mirror'],
      ['finishpolished', 'Polished', 'finishpolished'],
      ['optimum', 'Sheet Metal', 'optimum'], // Desktop's map; Table 1: 4.06 µm is nearer 5 µm than Smooth Paint's 6.35.
      ['smooth', 'Camouflage Paint', 'smooth'],
      ['normal', 'Rough Camouflage Paint', 'normal'],
      ['unfinished', 'Galvanized Metal', 'unfinished'],
      ['roughunfinished', 'Cast Iron (Very Rough)', 'roughunfinished'],
      // The two divergences, and the single step each costs:
      ['polished', 'Polished', 'finishpolished'],
      ['rough', 'Cast Iron (Very Rough)', 'roughunfinished'],
    ];
    for (const [finish, surface, backAs] of EXPORT) {
      const xml = exportCdx1({
        name: 'F',
        tree: {
          name: 'F',
          components: [{
            type: 'stage' as const, id: 's0', name: 'Sustainer',
            children: [
              { type: 'nosecone' as const, id: 'n', length: 0.3, aftRadius: 0.0254, thickness: 0.002, shape: 'haack', shapeParameter: 0, finish },
              { type: 'bodytube' as const, id: 'b', length: 0.5, outerRadius: 0.0254, thickness: 0.001, finish },
            ],
          }],
        },
        launchMassKg: 1,
        launchCgM: 0.4,
      });
      expect(xml, finish).toContain(`<Surface>${surface}</Surface>`);
      const back = flatten(importCdx1(xml).tree.components).find((n) => n.type === 'bodytube')!;
      expect(back['finish'] ?? 'normal', finish).toBe(backAs);
    }
  });

  it('S4b-b6 exports the dominant finish using the corrected fore face of a clipped Power-0 booster shoulder', () => {
    const components: ComponentNode[] = [
      { type: 'stage', id: 's', children: [
        { type: 'nosecone', id: 'n', length: 0.08, aftRadius: 0.015, shape: 'conical', finish: 'normal' },
        { type: 'bodytube', id: 'b', length: 0.06, outerRadius: 0.015, finish: 'normal' },
      ] },
      { type: 'stage', id: 'bs', children: [
        { type: 'transition', id: 't', name: 'Flare', shape: 'power', shapeParameter: 0, clipped: true,
          length: 0.1, foreRadius: 0.015, aftRadius: 0.03, thickness: 0.002, finish: 'smooth' },
        { type: 'bodytube', id: 'bb', length: 0.052, outerRadius: 0.03, finish: 'normal' },
      ] },
    ];
    // Rough paint covers about 193 cm², between the corrected smooth area (188 cm²)
    // and the old estimate (208 cm²) that added a steep first frustum to the shoulder.
    const xml = exportCdx1({ name: 'R', tree: { name: 'R', components }, launchMassKg: 1, launchCgM: 0.1,
      launchStages: [{ mass: 0.6, cg: 0.07 }, { mass: 1, cg: 0.1 }] });
    expect(xml).toContain('<Surface>Rough Camouflage Paint</Surface>');
    const reopened = flatten(importCdx1(xml).tree.components).find(n => n.type === 'bodytube')!;
    expect(reopened['finish'] ?? 'normal').toBe('normal');
  });
});

/**
 * NOZZLE EXIT DIAMETER — RASAero keeps two and flies with the per-simulation
 * one (docs/research/rasaero-nozzle-diameters-2026-09-07.md; Eric's ruling
 * 2026-09-07). Every fixture here is a real corpus file, chosen because the
 * research doc names it as the proving case for the branch it pins.
 */
describe('RASAero import — nozzle exit diameter, per simulation with the Design tab as fallback', () => {
  const IN = 39.37;
  const stageNozzle = (r: ReturnType<typeof importCdx1>, i: number): unknown =>
    r.tree.components[i]!['nozzleExitDiameter'];
  const cfgById = (r: ReturnType<typeof importCdx1>, id: string) => r.configs.find((c) => c.id === id)!;

  it('J23N r4 notes configuration switches between automatic and explicit OFF', () => {
    let simulation = 0;
    const xml = fixture('Complex.Two-Stage.CDX1')
      .replace('<Booster1Nozzle>0</Booster1Nozzle>', '')
      .replaceAll('<SustainerNozzleDiameter>0</SustainerNozzleDiameter>', '<SustainerNozzleDiameter>0.4</SustainerNozzleDiameter>')
      .replace(/<Simulation>[\s\S]*?<\/Simulation>/g, block => ++simulation === 2
        ? block.replace('<Booster1NozzleDiameter>0</Booster1NozzleDiameter>', '') : block);
    const r = importCdx1(xml);
    const id = r.tree.components[1]!.id!;
    expect(r.configs.map(c => c.nozzles![id])).toEqual([0, null]);
    expect(r.notes.join(' ')).toContain('Other simulations in this file carry their own');
  });

  it.each([
    [undefined, undefined, undefined], ['0', undefined, 0], [undefined, '0', 0],
    ['0', '0', 0], ['0.4', '0.7', 0.4 / IN], ['0', '0.7', 0.7 / IN],
  ])('J23N r3 synthetic simulation %s / Design %s preserves absent, OFF and precedence', (sim, design, expected) => {
    const xml = `<RASAeroDocument><RocketDesign>
      <NoseCone><Length>8</Length><Diameter>2</Diameter><Shape>Conical</Shape></NoseCone>
      <BodyTube><Length>20</Length><Diameter>2</Diameter></BodyTube>
      ${design === undefined ? '' : `<SustainerNozzle>${design}</SustainerNozzle>`}
      </RocketDesign><SimulationList><Simulation><SustainerEngine>J350W  (AT)</SustainerEngine>
      ${sim === undefined ? '' : `<SustainerNozzleDiameter>${sim}</SustainerNozzleDiameter>`}
      </Simulation></SimulationList></RASAeroDocument>`;
    const imported = importCdx1(xml);
    if (expected === undefined) expect(stageNozzle(imported, 0)).toBeUndefined();
    else expect(stageNozzle(imported, 0)).toBeCloseTo(expected, 10);
    expect(Object.values(imported.configs[0]!.nozzles!)).toEqual([expected ?? null]);
  });

  it.each(['', '0,4,4', '-1', 'N/A', '1e999'])('J23N r5 invalid stated nozzle %s stays automatic and is noted on both sources', raw => {
    for (const source of ['design', 'simulation']) {
      const tag = source === 'design' ? 'SustainerNozzle' : 'SustainerNozzleDiameter';
      const element = raw === '' ? '<' + tag + '/>' : '<' + tag + '>' + raw + '</' + tag + '>';
      const xml = '<RASAeroDocument><RocketDesign><NoseCone><Length>8</Length><Diameter>2</Diameter><Shape>Conical</Shape></NoseCone><BodyTube><Length>20</Length><Diameter>2</Diameter></BodyTube>'
        + (source === 'design' ? element : '') + '</RocketDesign><SimulationList><Simulation><SustainerEngine>J350W  (AT)</SustainerEngine>'
        + (source === 'simulation' ? element : '') + '</Simulation></SimulationList></RASAeroDocument>';
      const imported = importCdx1(xml);
      expect(stageNozzle(imported, 0)).toBeUndefined();
      expect(Object.values(imported.configs[0]!.nozzles!)).toEqual([null]);
      expect(imported.notes.join(' ')).toContain('<' + tag + '>');
      expect(imported.noteTiers?.some(n => n.kind === 'I04.unreadable-numbers' && n.tier === 'caution')).toBe(true);
    }
  });

  it('J23N r3 explicit OFF exported as CDX1 zero reimports as OFF', () => {
    const tree = { components: [{ type: 'stage' as const, id: 'off', nozzleExitDiameter: 0, children: [
      { type: 'nosecone' as const, length: 0.2, aftRadius: 0.025, shape: 'conical' },
      { type: 'bodytube' as const, length: 0.5, outerRadius: 0.025, thickness: 0.002 },
    ] }] };
    const xml = exportCdx1({ name: 'OFF', tree });
    expect(xml).toContain('<SustainerNozzle>0</SustainerNozzle>');
    expect(stageNozzle(importCdx1(xml), 0)).toBe(0);
  });

  it('MESOS: the simulation value lands on each stage, in metres, where the Design tab says 0', () => {
    // Chuck Rogers's own preflight file: Design tab 0/0, simulation 2.15/3.33 in.
    const r = importCdx1(fixture('MESOS_Last_Preflight_File.CDX1'));
    expect(r.tree.components.length).toBe(2);
    expect(stageNozzle(r, 0)).toBeCloseTo(2.15 / IN, 9); // 54.6 mm
    expect(stageNozzle(r, 1)).toBeCloseTo(3.33 / IN, 9); // 84.6 mm — the corpus maximum
    // Inside the property panel's 1–200 mm range, so nothing clamps.
    expect(stageNozzle(r, 1) as number).toBeLessThan(0.2);
    expect(stageNozzle(r, 0) as number).toBeGreaterThan(0.001);
    // The configuration carries the same numbers, keyed by stage id.
    const [s0, s1] = r.tree.components;
    const cfg = r.configs[0]!;
    expect(cfg.nozzles![s0!.id!]).toBeCloseTo(2.15 / IN, 9);
    expect(cfg.nozzles![s1!.id!]).toBeCloseTo(3.33 / IN, 9);
    // Said once, in the file's own units, naming the source.
    const noteLines = r.notes.filter((n) => /Nozzle exit diameter/.test(n));
    expect(noteLines.length).toBe(1);
    expect(noteLines[0]).toMatch(/Sustainer 54\.61 mm \(2\.15 in\), Booster 84\.582 mm \(3\.33 in\) from simulation 1/);
    expect(noteLines[0]).not.toMatch(/Design tab/);
    expect(noteLines[0]).not.toMatch(/Other simulations/); // one simulation: nothing to switch to
    expect(noteLines[0]).toContain('set the stage’s Nozzle exit diameter to 0');
    expect(noteLines[0]).toContain('blank stays automatic');
    expect(noteLines[0]).not.toContain('clear it under the stage');
  });

  it('LEM-M2B: the simulation value (0.44 in) wins over a non-zero Design tab (0.5 in)', () => {
    // The family whose Design tab went stale while the user maintained the simulation.
    const r = importCdx1(fixture('LEM-M2B Scratch.CDX1'));
    expect(stageNozzle(r, 0)).toBeCloseTo(0.44 / IN, 9);
    expect(r.notes.join(' ')).toMatch(/Sustainer 11\.176 mm \(0\.44 in\) from simulation 1/);
  });

  it('vb38-dragstudy02: falls back to the Design tab (0.3125 in) when the simulation says 0', () => {
    const r = importCdx1(fixture('vb38-dragstudy02.CDX1'));
    expect(stageNozzle(r, 0)).toBeCloseTo(0.3125 / IN, 9);
    const note = r.notes.find((n) => /Nozzle exit diameter/.test(n))!;
    expect(note).toMatch(/Sustainer 7\.938 mm \(0\.313 in\) from the Design tab, because simulation 1 has no positive exit/);
  });

  it('J23N r3 both stated zeros are explicit OFF in the tree and configurations', () => {
    const r = importCdx1(fixture('Complex.Two-Stage.CDX1'));
    for (const st of r.tree.components) {
      expect(st.nozzleExitDiameter).toBe(0);
    }
    // Rewritten for Eric's 2026-11-27 ruling: stated zero is OFF, not automatic.
    for (const cfg of r.configs) {
      expect(Object.values(cfg.nozzles!)).toEqual([0, 0]);
    }
    expect(r.notes.join(' ')).toMatch(/Nozzle exit diameter: .*OFF, .*OFF from the Design tab/);
  });

  it('ThreeCarbYen: Sustainer / Booster1 / Booster2 map to stages 0 / 1 / 2', () => {
    // Simulation 1 states three DIFFERENT values, so a crossed slot would show.
    const r = importCdx1(fixture('ThreeCarbYen-2018.CDX1'));
    expect(r.tree.components.length).toBe(3);
    expect(r.chosenConfigId).toBe('rasaero-sim-1');
    expect(stageNozzle(r, 0)).toBeCloseTo(1 / IN, 9);
    expect(stageNozzle(r, 1)).toBeCloseTo(1.75 / IN, 9);
    expect(stageNozzle(r, 2)).toBeCloseTo(2.5 / IN, 9);
    // Simulation 2 moves only Booster 1 (1.75 → 2.5 in).
    const [s0, s1, s2] = r.tree.components.map((s) => s.id!);
    const sim2 = cfgById(r, 'rasaero-sim-2').nozzles!;
    expect(sim2[s0!]).toBeCloseTo(1 / IN, 9);
    expect(sim2[s1!]).toBeCloseTo(2.5 / IN, 9);
    expect(sim2[s2!]).toBeCloseTo(2.5 / IN, 9);
  });

  it('38-54 2-stage: each configuration carries its own, and applying one switches the stage', () => {
    // Four simulations, same sustainer motor (nozzle 0.9 in throughout) and a
    // booster that changes: sim 1 excluded (0), sim 2 M1350W 1.25, sim 3 K627LR
    // 0.9, sim 4 M1350W 1.25. Design tab 0/0/0.
    const r = importCdx1(fixture('38-54 2-stage.CDX1'));
    expect(r.tree.components.length).toBe(2);
    const [sus, boo] = r.tree.components.map((s) => s.id!);
    // Sim 1 puts no motor on the booster, so sim 2 is the one opened.
    expect(r.chosenConfigId).toBe('rasaero-sim-2');
    expect(stageNozzle(r, 0)).toBeCloseTo(0.9 / IN, 9);
    expect(stageNozzle(r, 1)).toBeCloseTo(1.25 / IN, 9);
    expect(cfgById(r, 'rasaero-sim-1').nozzles![boo!]).toBe(0);
    expect(cfgById(r, 'rasaero-sim-3').nozzles![boo!]).toBeCloseTo(0.9 / IN, 9);
    expect(cfgById(r, 'rasaero-sim-4').nozzles![boo!]).toBeCloseTo(1.25 / IN, 9);
    expect(r.notes.join(' ')).toMatch(/Other simulations in this file carry their own/);

    // What App.applyConfig does with them.
    const toSim3 = applyStageNozzles(r.tree, cfgById(r, 'rasaero-sim-3').nozzles!);
    expect(toSim3.components[0]!['nozzleExitDiameter']).toBeCloseTo(0.9 / IN, 9);
    expect(toSim3.components[1]!['nozzleExitDiameter']).toBeCloseTo(0.9 / IN, 9);
    // Sim 1's booster explicitly switches the nozzle OFF.
    const toSim1 = applyStageNozzles(r.tree, cfgById(r, 'rasaero-sim-1').nozzles!);
    expect(toSim1.components[0]!['nozzleExitDiameter']).toBeCloseTo(0.9 / IN, 9);
    expect(toSim1.components[1]!.nozzleExitDiameter).toBe(0);
    // Re-applying the open configuration changes nothing — same tree by identity.
    expect(applyStageNozzles(r.tree, cfgById(r, 'rasaero-sim-2').nozzles!)).toBe(r.tree);
    // The sustainer's id is untouched by the switch (only the value moves).
    expect(toSim3.components[0]!.id).toBe(sus);
  });

  it('a file with no simulations takes the Design tab directly', () => {
    const xml = fixture('LEM-M2B Scratch.CDX1').replace(/<SimulationList>[\s\S]*<\/SimulationList>/, '');
    const r = importCdx1(xml);
    expect(r.configs).toEqual([]);
    expect(stageNozzle(r, 0)).toBeCloseTo(0.5 / IN, 9);
    const note = r.notes.find((n) => /Nozzle exit diameter/.test(n))!;
    expect(note).toMatch(/Sustainer 12\.7 mm \(0\.5 in\) from the Design tab \(this file carries no simulation\)/);
  });

  it('an engine-less simulation still supplies its nozzle when no configuration is built', () => {
    // ARCAS-Long - 2: one <Simulation>, no engine string, SustainerNozzleDiameter
    // 1.25 — the same rule the weight/CG block uses when no simulation carries
    // a motor. It must not be reported as "no simulation".
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    expect(r.configs).toEqual([]);
    expect(stageNozzle(r, 0)).toBeCloseTo(1.25 / IN, 9);
    const note = r.notes.find((n) => /Nozzle exit diameter/.test(n))!;
    expect(note).toMatch(/Sustainer 31\.75 mm \(1\.25 in\) from simulation 1/);
    expect(note).not.toMatch(/carries no simulation/);
  });

  /**
   * The note gained a thrust clause on 2026-09-08, when the same value started
   * buying thrust as well as trimming base drag. An imported RASAero design is
   * the ONE place the number arrives without anyone typing it, so this note is
   * the only thing that tells its owner what it now costs.
   */
  it('the note describes the signed pressure correction and the reduction in drag', () => {
    const r = importCdx1(fixture('MESOS_Last_Preflight_File.CDX1'));
    const note = r.notes.find((n) => /Nozzle exit diameter/.test(n))!;
    expect(note).toContain('trims base drag');
    expect(note).toContain('raise thrust below standard sea-level pressure or lower it above standard sea-level pressure');
    expect(note).toMatch(/sea-level curve/);
    // Still says which model it applies under, and still says the way out.
    expect(note).toMatch(/Rogers Kbf, Auto, Supersonic and Hybrid/);
    expect(note).toMatch(/set the stage’s Nozzle exit diameter to 0/);
    expect(note).toContain('blank stays automatic');
    // And still leads with where each value came from.
    expect(note).toMatch(/^Nozzle exit diameter: Sustainer 54\.61 mm \(2\.15 in\), Booster 84\.582 mm \(3\.33 in\) from simulation 1/);
  });

  /**
   * THE EXPORT WRITES THE NUMBER NOW. It used to write six zeros, on a 2026-09-07
   * ruling that the export should be left alone; the owner reopened that on
   * 2026-09-18 ("Doesn't RASAero store the exit diameters … If so, we should be
   * using their method when exporting CDX1 files so we don't break exports to
   * RASAero"), and he is right that the format has the fields — this importer
   * has read both of them since v0.117.
   *
   * Round-tripping MESOS is the real assertion: what goes out comes back as the
   * same metres, so a design that leaves the app for RASAero and returns keeps
   * its base-drag and pressure-thrust terms instead of silently losing them.
   */
  it('exports the nozzle exit diameters, in both places the format keeps them', () => {
    const r = importCdx1(fixture('MESOS_Last_Preflight_File.CDX1'));
    expect(r.tree.components[0]!['nozzleExitDiameter']).toBeGreaterThan(0);
    const xml = exportCdx1({ name: r.name, tree: r.tree });
    // Inches, 4 dp, like every other length this format carries.
    expect(xml).toContain('<SustainerNozzleDiameter>2.15</SustainerNozzleDiameter>');
    expect(xml).toContain('<SustainerNozzle>2.15</SustainerNozzle>');
  });

  it('round-trips the exit diameter back to the same metres', () => {
    const r = importCdx1(fixture('MESOS_Last_Preflight_File.CDX1'));
    const back = importCdx1(
      exportCdx1({ name: r.name, tree: r.tree }),
    );
    expect(stageNozzle(back, 0)).toBeCloseTo(2.15 / IN, 9);
  });

  /**
   * A booster stage with no engine writes a zero, which is what RASAero's own
   * files do: across the 132 simulations in the corpus here, every simulation
   * whose IncludeBooster1 is not True carries Booster1NozzleDiameter 0.
   */
  it('zeroes a booster nozzle when that stage carries no engine', () => {
    const r = importCdx1(fixture('MESOS_Last_Preflight_File.CDX1'));
    const xml = exportCdx1({
      name: r.name, tree: r.tree, engineExport: false,
    });
    expect(xml).toContain('<IncludeBooster1>False</IncludeBooster1>');
    expect(xml).toContain('<Booster1NozzleDiameter>0</Booster1NozzleDiameter>');
    expect(xml).toContain('<Booster1Nozzle>0</Booster1Nozzle>');
  });

  /**
   * The <Booster> PART block's own NozzleExitDiameter is a DIFFERENT field and
   * stays zero deliberately — all 26 occurrences in the corpus are 0 and no
   * RASAero documentation here says what it drives, so a number would be a
   * guess about its meaning. Pinned so nobody "fixes" it to match the two above.
   */
  it('leaves the Booster part block NozzleExitDiameter at zero', () => {
    const r = importCdx1(fixture('MESOS_Last_Preflight_File.CDX1'));
    const xml = exportCdx1({ name: r.name, tree: r.tree });
    expect(xml).toContain('<NozzleExitDiameter>0</NozzleExitDiameter>');
  });
});

/**
 * THE PAD'S OWN PRESSURE (2026-09-08).
 *
 * RASAero II Users Manual p. 80 specifies sea-level pressure. The Launch
 * panel and the kernel use the corresponding reading at the pad.
 */
describe('RASAero import — the pad pressure note', () => {
  const padNote = (xmlOrFixture: string): string | undefined =>
    importCdx1(xmlOrFixture).notes.find((n) => n.startsWith('Launch site:'));

  /** A minimal design with nothing but the launch site worth reading. */
  const withSite = (altitudeFt: number | string | null, pressureInHg: number, temperatureF: number | null): string =>
    `<?xml version="1.0"?><RASAeroDocument><FileVersion>2</FileVersion><RocketDesign>
      <NoseCone><PartType>NoseCone</PartType><Length>4.5</Length><Diameter>0.736</Diameter>
        <Shape>Tangent Ogive</Shape></NoseCone>
      <BodyTube><PartType>BodyTube</PartType><Length>18.25</Length><Diameter>0.736</Diameter></BodyTube>
    </RocketDesign><LaunchSite>
      ${altitudeFt === null ? '' : `<Altitude>${altitudeFt}</Altitude>`}
      <Pressure>${pressureInHg}</Pressure>
      ${temperatureF === null ? '' : `<Temperature>${temperatureF}</Temperature>`}
      <RodAngle>0</RodAngle><RodLength>10</RodLength><WindSpeed>0</WindSpeed>
    </LaunchSite></RASAeroDocument>`;

  it('says nothing about a file that states a temperature and no pressure', () => {
    // ARCAS-Long: 3,933 ft, <Pressure>0</Pressure>, 80 °F. Formerly the
    // headline case of the note; now correct input.
    expect(padNote(fixture('ARCAS-Long - 2.CDX1'))).toBeUndefined();
    expect(padNote(fixture('MESOS_Last_Preflight_File.CDX1'))).toBeUndefined();
    expect(padNote(fixture('38-54 2-stage.CDX1'))).toBeUndefined();
    expect(padNote(fixture('Wildman_Mach 2 this one.CDX1'))).toBeUndefined();
    expect(padNote(withSite(8800, 0, 55))).toBeUndefined();
  });

  it('says nothing when the file states no temperature either', () => {
    expect(padNote(withSite(8800, 0, null))).toBeUndefined();
  });

  // Explicit file pressure is reduced at every elevation, independently of temperature.
  it.each([[3900, 30, 90, false], [8800, 29.92, null, false], [700, 29.92, 74, true], [1000, 28.25, null, true]] as const)(
    'flies the reduced pressure at %s ft and discloses both readings once', (altitude, inHg, temperature, overlap) => {
      const r = importCdx1(withSite(altitude, inHg, temperature), { units: IMPERIAL_UNITS });
      const stationPa = inHg * 3386.39 * isaPressurePa(altitude / 3.28084) / 101325;
      expect(r.launch?.pressureHPa).toBeCloseTo(stationPa / 100, 8);
      expect(kernelSimOptions({ ...DEFAULT_CONDITIONS, ...r.launch }).pressure).toBeCloseTo(stationPa, 6);
      const stated = noticeQuantity('pressure', inHg * 3386.39, IMPERIAL_UNITS);
      const flown = noticeQuantity('pressure', stationPa, IMPERIAL_UNITS);
      const site = noticeQuantity('altitude', altitude / 3.28084, IMPERIAL_UNITS);
      const interpretation = overlap ? ', which could also be a station reading here. The app reads it as sea-level pressure.' : '.';
      expect(r.notes.filter(n => n.startsWith('Launch site:'))).toEqual([
        `Launch site: RASAero stores sea-level pressure. The file states ${stated}${interpretation} At a site altitude of ${site}, the app flies ${flown} at the pad.`,
      ]);
      expect(r.noteTiers?.some(n => n.kind === 'I25.pressure')).not.toBe(true);
    });

  it.each([null, 'unreadable', -100])('uses zero for the pressure reduction when altitude is %s', altitude => {
    const r = importCdx1(withSite(altitude, 30.05, null));
    expect(r.launch?.pressureHPa).toBeCloseTo(30.05 * 33.8639, 8);
    expect(r.notes.filter(n => n.startsWith('Launch site:'))).toEqual([
      expect.stringMatching(/RASAero stores sea-level pressure.*30\.05 inHg.*(?:no usable site altitude|site altitude of 0).*at the pad/),
    ]);
  });

  // These three inputs are plausible station readings for their sites, below the sea-level band.
  it.each([[3900, 25.9], [5400, 24.5333], [8800, 21.5]])(
    'keeps and discloses a plausible station reading at %s ft', (altitude, inHg) => {
      const r = importCdx1(withSite(altitude, inHg, null));
      expect(r.launch?.pressureHPa).toBeCloseTo(inHg * 33.8639, 8);
      expect(r.notes.filter(n => n.startsWith('Launch site:'))).toEqual([
        expect.stringMatching(/RASAero stores sea-level pressure.*keeps it as a station reading and flies it at the pad/),
      ]);
      const xml = exportCdx1({ name: r.name, tree: r.tree, launch: r.launch });
      expect(importCdx1(xml).launch?.pressureHPa).toBeCloseTo(inHg * 33.8639, 2);
    });

  it.each([[3900, 18], [32808, 30.05], [32809, 30.05], [150000, 30.05]])(
    'leaves pressure blank when neither interpretation yields a supported reading (%s ft)', (altitude, inHg) => {
      const r = importCdx1(withSite(altitude, inHg, 80));
      expect(r.launch?.pressureHPa).toBeNull();
      expect(r.noteTiers).toContainEqual(expect.objectContaining({
        kind: 'I25.pressure', text: expect.stringMatching(/pressure reading was ignored.*standard pressure for the site altitude/),
      }));
      if (altitude > 32808) expect(r.launch?.launchAltitudeM).toBe(10000);
    });

  it('applies the closed sea-level and station bands at 3,900 ft', () => {
    const pressureAt = (hPa: number) => importCdx1(withSite(3900, hPa / 33.8639, null)).launch?.pressureHPa;
    const seaLevelMin = 28 * 33.8639;
    const standard = isaPressurePa(3900 / 3.28084) / 100;
    const stationMin = standard * 0.95;
    const stationMax = standard * 1.05;
    expect(pressureAt(seaLevelMin)).toBeCloseTo(seaLevelMin * standard / 1013.25, 8);
    expect(pressureAt(seaLevelMin - 0.001)).toBeNull();
    expect(pressureAt(stationMin)).toBeCloseTo(stationMin, 8);
    expect(pressureAt(stationMin - 0.001)).toBeNull();
    expect(pressureAt(stationMax)).toBeCloseTo(stationMax, 8);
    expect(pressureAt(stationMax + 0.001)).toBeNull();
  });

  it('prefers the sea-level reading at 31 inHg and the station reading just above it at 100 ft', () => {
    const altitudeM = 100 / 3.28084;
    const onEdge = importCdx1(withSite(100, 31, null));
    expect(onEdge.launch?.pressureHPa).toBeCloseTo(31 * 33.8639 * isaPressurePa(altitudeM) / 101325, 8);
    expect(onEdge.notes.join(' ')).toContain('could also be a station reading');
    const aboveEdge = importCdx1(withSite(100, 31.00001, null));
    expect(aboveEdge.launch?.pressureHPa).toBeCloseTo(31.00001 * 33.8639, 8);
    expect(aboveEdge.notes.join(' ')).toContain('keeps it as a station reading');
  });

  const blister = referenceRoots().map(root => join(dirname(root), 'RASAero II Examples', 'Blister.CDX1')).find(existsSync);
  it.skipIf(!blister)('converts the 30.05 inHg stated in the Blister example at 2,400 ft', () => {
    const r = importCdx1(readFileSync(blister!, 'utf8'));
    expect(r.launch?.launchAltitudeM).toBeCloseTo(731.52, 2);
    // Independent rounded reading from the pressure probe. Half the last digit is 0.0005 inHg.
    expect(r.launch!.pressureHPa! / 33.8639).toBeCloseTo(27.534, 3);
  });

  /**
   * THE ENVELOPE (audit 2026-09-22). This reader had none of the .ork reader's
   * temperature/pressure envelope, so a unit mistake flew raw: hPa typed into
   * the in-Hg field flew 3,431,260 Pa — 34x sea-level density — and -300 °F
   * flew 88.7 K, with no note. Out of range is now blank, and said.
   */
  it('refuses a pressure no barometer reads — hPa typed into the in-Hg field — and says so', () => {
    const r = importCdx1(withSite(3900, 1013.25, 80));
    expect(r.launch!.pressureHPa).toBeNull();
    expect(r.launch!.temperatureC).toBeCloseTo((80 - 32) * 5 / 9, 9); // the good half survives
    const note = padNote(withSite(3900, 1013.25, 80))!;
    expect(note).toMatch(/this file's pressure, 34312\.6 mbar \(1013\.25 inHg\), is outside the 300 mbar \(8\.859 inHg\) to 1100 mbar \(32\.483 inHg\)/);
    expect(note).toMatch(/sea level is 29\.92 in it, not 1013\.25/);
    // Rejected pressure produces a single caution.
    expect(r.notes.filter((n) => n.startsWith('Launch site:'))).toHaveLength(1);
    // And what flies is the site's standard day, not 34 atmospheres.
    const o = kernelSimOptions({ ...DEFAULT_CONDITIONS, ...r.launch });
    expect(o.pressure).toBe(isaPressurePa(3900 / 3.28084));
  });

  it('refuses a temperature no launch site reads, and says so in °F', () => {
    const r = importCdx1(withSite(3900, 0, -300));
    expect(r.launch!.temperatureC).toBeNull();
    const note = padNote(withSite(3900, 0, -300))!;
    expect(note).toMatch(/this file's temperature, -184\.4 °C \(-300 °F\), is outside the -60 °C \(-76 °F\) to 60 °C \(140 °F\)/);
    // Both blank now, so the kernel flies its own standard day for the site.
    const o = kernelSimOptions({ ...DEFAULT_CONDITIONS, ...r.launch });
    expect(o.temperature).toBeUndefined();
  });

  it('accepts a sea-level value on the supported upper edge through save and reopen', () => {
    const r = importCdx1(withSite(3900, 1100 / 33.8639, 140));
    expect(r.launch!.pressureHPa).toBeCloseTo(1100 * isaPressurePa(3900 / 3.28084) / 101325, 9);
    expect(r.launch!.temperatureC).toBeCloseTo(60, 9);
    expect(r.notes.some((n) => /is outside the/.test(n))).toBe(false);
    const notes: string[] = [];
    const xml = exportCdx1({ name: r.name, tree: r.tree, launch: r.launch, notes });
    expect(Number(/<Pressure>([^<]+)<\/Pressure>/.exec(xml)?.[1])).toBeCloseTo(1100 / 33.8639, 8);
    expect(importCdx1(xml).launch?.pressureHPa).toBeCloseTo(r.launch!.pressureHPa!, 8);
    expect(notes).toContainEqual(expect.stringContaining(
      `sets Station pressure to ${noticeQuantity('pressure', r.launch!.pressureHPa! * 100, INITIAL_UNITS)}.`,
    ));
  });
});

/**
 * THE REST OF THE LAUNCH SITE (audit 2026-09-22). <RodAngle>, <RodLength>,
 * <WindSpeed> and <Altitude> were taken raw, and nothing downstream re-checks a
 * rod or wind value, so a file could fly an 80° rail or a negative rail. Each is
 * now clamped into the Launch panel's own range, with a note in the file's
 * units.
 */
describe('RASAero import — the launch site is held to the panel’s own bounds', () => {
  const site = (inner: string): string =>
    `<?xml version="1.0"?><RASAeroDocument><FileVersion>2</FileVersion><RocketDesign>
      <NoseCone><PartType>NoseCone</PartType><Length>4.5</Length><Diameter>0.736</Diameter>
        <Shape>Tangent Ogive</Shape></NoseCone>
      <BodyTube><PartType>BodyTube</PartType><Length>18.25</Length><Diameter>0.736</Diameter></BodyTube>
    </RocketDesign><LaunchSite>${inner}</LaunchSite></RASAeroDocument>`;
  const boundNotes = (notes: string[]) => notes.filter((n) => /field under Launch conditions accepts/.test(n));

  it('takes an ordinary site verbatim, with nothing to say', () => {
    const r = importCdx1(site('<Altitude>3900</Altitude><RodAngle>5</RodAngle><RodLength>12</RodLength>'
      + '<WindSpeed>10</WindSpeed>'));
    expect(r.launch!.launchRodAngleDeg).toBe(5);
    expect(r.launch!.launchRodLengthM).toBeCloseTo(12 / 3.28084, 9);
    expect(r.launch!.windAverage).toBeCloseTo(10 / 2.23694, 9);
    expect(boundNotes(r.notes)).toHaveLength(0);
  });

  it('clamps a rail past the panel’s 30° and a negative rail length, quoting the file', () => {
    const r = importCdx1(site('<Altitude>0</Altitude><RodAngle>80</RodAngle><RodLength>-10</RodLength>'
      + '<WindSpeed>-5</WindSpeed>'));
    expect(r.launch!.launchRodAngleDeg).toBe(30);
    expect(r.launch!.launchRodLengthM).toBe(0);
    expect(r.launch).toMatchObject({ launchRodAimDeg: 180 }); // -5 mph is a tailwind of 5 mph
    expect(r.launch!.windAverage).toBeCloseTo(5 / 2.23694, 9);
    const said = boundNotes(r.notes).join('\n');
    expect(said).toMatch(/launch rod angle is 80°, .*accepts -30° to 30° — imported as 30°/);
    expect(said).toMatch(/launch rod length is -3048 mm \(-120 in\), .*accepts nothing below 0 mm \(0 in\) — imported as 0 mm \(0 in\)/);
    expect(said).not.toContain('wind speed');
  });

  it('holds the site altitude to the field’s 0-10,000 m', () => {
    // 150,000 ft once reached the atmosphere unclamped (atmosphere.ts's NaN note).
    const r = importCdx1(site('<Altitude>150000</Altitude>'));
    expect(r.launch!.launchAltitudeM).toBe(10000);
    expect(boundNotes(r.notes).join('\n')).toMatch(/launch site altitude is 45720 m \(150000 ft\), .*imported as 10000 m \(32808\.4 ft\)/);
  });
});

/**
 * Audit 2026-09-22 row 386. RASAero measures a booster fin's <Location> from
 * the bottom of the WHOLE booster body — the one tube the importer builds —
 * while this exporter measured it from the fin's own parent tube. Desktop adds
 * the later tubes' length (BoosterDTO.java:159-212, finLocationOffset). A fin
 * on a boat tail or shoulder has no booster-body location at all.
 */
describe('RASAero export — booster fins are located on the whole booster body', () => {
  const booster = (children: ComponentNode[]) => ({
    name: 'B',
    tree: { components: [
      { type: 'stage' as const, id: 's0', name: 'Sustainer', children: [
        { type: 'nosecone' as const, id: 'n', length: 0.25, aftRadius: 0.0381, thickness: 0.002, shape: 'ogive' },
        { type: 'bodytube' as const, id: 'b0', length: 0.7, outerRadius: 0.0381, thickness: 0.001 },
      ] },
      { type: 'stage' as const, id: 's1', name: 'Booster', children },
    ] },
  });
  const fin = (): ComponentNode => ({ type: 'trapezoidfinset', id: 'f1', finCount: 3, rootChord: 0.12, tipChord: 0.05,
    sweep: 0.05, height: 0.07, thickness: 0.003, position: { method: 'bottom', offset: 0 } });
  const boosterFin = (xml: string) => /<Booster>[^]*?<Fin>[^]*?<Location>([^<]*)<\/Location>/.exec(xml)![1];

  it('adds the tubes aft of the fin’s own tube, as desktop does', () => {
    const d = booster([
      { type: 'bodytube', id: 't1', length: 0.3, outerRadius: 0.0381, thickness: 0.001, children: [fin()] },
      { type: 'bodytube', id: 't2', length: 0.2, outerRadius: 0.0381, thickness: 0.001 },
    ]);
    const xml = exportCdx1(d);
    // Front edge 0.12 + 0.2 m above the booster's bottom, in inches; it was 0.12 m.
    expect(Number(boosterFin(xml))).toBeCloseTo(0.32 * 39.37, 3);
    // Re-opened on the one booster tube, the fin sits where it was: its
    // trailing edge 0.2 m above the booster's bottom.
    const back = importCdx1(xml);
    const f = flatten(back.tree.components).find((c) => c.type === 'trapezoidfinset')!;
    expect(f.position?.method).toBe('bottom');
    expect(f.position?.offset).toBeCloseTo(-0.2, 4);
  });

  it('leaves a fin on the last tube where it was', () => {
    const d = booster([
      { type: 'bodytube', id: 't1', length: 0.3, outerRadius: 0.0381, thickness: 0.001 },
      { type: 'bodytube', id: 't2', length: 0.2, outerRadius: 0.0381, thickness: 0.001, children: [fin()] },
    ]);
    expect(Number(boosterFin(exportCdx1(d)))).toBeCloseTo(0.12 * 39.37, 3);
  });

  it('refuses fins on a boat tail or a shoulder, never exports them misplaced', () => {
    const ff = (): ComponentNode => ({ type: 'freeformfinset', id: 'ff', finCount: 3, thickness: 0.003,
      points: [[0, 0], [0.02, 0.05], [0.06, 0.05], [0.08, 0]], position: { method: 'bottom', offset: 0 } });
    const tail = booster([
      { type: 'bodytube', id: 't1', length: 0.5, outerRadius: 0.0381, thickness: 0.001 },
      { type: 'transition', id: 'bt', length: 0.1, foreRadius: 0.0381, aftRadius: 0.03, thickness: 0.002,
        shape: 'conical', children: [ff()] },
    ]);
    expect(() => exportCdx1(tail)).toThrow(/boat tail/);
    const shoulder = booster([
      { type: 'transition', id: 'sh', length: 0.05, foreRadius: 0.03, aftRadius: 0.0381, thickness: 0.002,
        shape: 'conical', children: [ff()] },
      { type: 'bodytube', id: 't1', length: 0.5, outerRadius: 0.0381, thickness: 0.001 },
    ]);
    expect(() => exportCdx1(shoulder)).toThrow(/shoulder/);
  });

  it('names a booster with no name "Stage 2", as Motors & Configuration does, never "undefined" (audit 2026-09-30, batch 6)', () => {
    // The four refusals quoted the stage's name, so a booster saved without
    // one (a .ork with no <name>, a session or share link written without it)
    // was refused as stage "undefined". Then as "stage 1", counting from the
    // sustainer as 0, while Motors & Configuration calls the same stage "Stage 2";
    // now by the name on screen, with RASAero's own name beside it.
    const nameless = (children: ComponentNode[]) => {
      const d = booster(children);
      delete (d.tree.components[1] as { name?: string }).name;
      return d;
    };
    const tube = (id: string, children: ComponentNode[] = []): ComponentNode =>
      ({ type: 'bodytube', id, length: 0.3, outerRadius: 0.0381, thickness: 0.001, children });
    const narrowing = (id: string, children: ComponentNode[] = []): ComponentNode => ({ type: 'transition', id,
      length: 0.1, foreRadius: 0.0381, aftRadius: 0.03, thickness: 0.002, shape: 'conical', children });
    const refusal = (children: ComponentNode[]): string => {
      try { exportCdx1(nameless(children)); } catch (e) { return (e as Error).message; }
      return 'exported';
    };
    const cases: [ComponentNode[], RegExp][] = [
      [[], /^Stage 2 \(RASAero’s Booster 1\) has no body tube/],
      [[tube('t1'), narrowing('x'), tube('t2')], /stage 2 \(RASAero’s Booster 1\) has other transitions/],
      [[tube('t1', [fin()]), tube('t2', [{ ...fin(), id: 'f2' }])], /stage 2 \(RASAero’s Booster 1\) has several/],
      [[tube('t1'), narrowing('bt', [fin()])], /\(stage 2's boat tail — RASAero’s Booster 1\)/],
    ];
    for (const [children, said] of cases) {
      const message = refusal(children);
      expect(message).toMatch(said);
      expect(message).not.toMatch(/undefined/);
    }
    // A named booster is still quoted.
    expect(() => exportCdx1(booster([]))).toThrow(/^Stage “Booster” has no body tube/);
    const spaces = booster([]);
    spaces.tree.components[1]!.name = '   ';
    expect(() => exportCdx1(spaces)).toThrow(/^Stage 2 \(RASAero’s Booster 1\) has no body tube/);
  });
});

/**
 * Audit 2026-09-22 row 396. A chute that leaves a field blank FLIES the
 * kernel's value for it (ComponentFactory: diameter 0.3 m; Parachute.DEFAULT_CD
 * 0.8; DeploymentConfiguration's 200 m), so that is what the .CDX1 must carry.
 * The writer filled 0.9 m, Cd 0.75 and 150 m instead, so a blank-altitude
 * main re-opened 50 m lower, on a canopy three times the size.
 */
describe('RASAero export — a blank recovery field writes what the kernel flies', () => {
  const bare = {
    name: 'R',
    tree: { components: [{ type: 'stage' as const, id: 's0', name: 'Sustainer', children: [
      { type: 'nosecone' as const, id: 'n', length: 0.3, aftRadius: 0.0508, thickness: 0.002, shape: 'ogive' },
      { type: 'bodytube' as const, id: 'b', length: 0.9, outerRadius: 0.0508, thickness: 0.001, children: [
        { type: 'trapezoidfinset' as const, id: 'f', finCount: 3, rootChord: 0.15, tipChord: 0.07, sweep: 0.05,
          height: 0.11, thickness: 0.004, position: { method: 'bottom' as const, offset: 0 } },
        { type: 'parachute' as const, id: 'p', deployEvent: 'altitude' },
      ] },
    ] }] },
  };

  it('writes 200 m deployment altitude, 0.3 m canopy diameter and Cd 0.8', () => {
    const xml = exportCdx1(bare);
    expect(xml).toContain('<Altitude1>656.168</Altitude1>'); // 200 m in ft
    expect(xml).toContain('<Size1>11.811</Size1>'); // 0.3 m in in
    expect(xml).toContain('<CD1>0.8</CD1>');
  });

  it('B5b S1b-5 exports vent-adjusted Cd including the clamp and blank diameter default', () => {
    for (const [diameter, hole, expected] of [
      [0.3048, 0.06096, 1.44], [0.3, 1, 1.5 * (1 - 0.95 ** 2)],
      [undefined, 0.06, 1.44], [0.3, 0, 1.5], [0, 0.06, 1.5],
    ] as const) {
      const d = structuredClone(bare);
      const c = flatten(d.tree.components).find((n) => n.type === 'parachute')!;
      Object.assign(c, { diameter, spillHoleDiameter: hole, cd: 1.5 });
      const xml = exportCdx1(d);
      // CDX1 serializes four decimal places; compare the serialized coefficient.
      expect(Number(xml.match(/<CD1>([^<]+)/)![1])).toBe(Number(expected.toFixed(4)));
      const round = flatten(importCdx1(xml).tree.components).find((n) => n.type === 'parachute')!;
      expect(round['cd']).toBe(Number(expected.toFixed(4)));
      expect(round['spillHoleDiameter']).toBeUndefined();
    }
  });

  it('B5b S1b-6 names delayed exported chutes and explains the earlier deployment', () => {
    const d = structuredClone(bare);
    const tube = d.tree.components[0]!.children[1]! as ComponentNode;
    tube.children = [tube.children![0]!,
      { type: 'parachute', name: 'Main', deployEvent: 'altitude', deployDelay: 3 } as ComponentNode,
      { type: 'parachute', name: 'Drogue', deployEvent: 'apogee', deployDelay: 2 } as ComponentNode,
      { type: 'parachute', name: 'Not exported', deployDelay: 4 } as ComponentNode];
    const note = cdx1RecoveryDelayNote(d.tree);
    expect(note).toContain('Drogue (2 s) loses its delay in slot 1. It uses the apogee trigger with no added delay.');
    expect(note).toContain('Main (3 s) loses its delay in slot 2. It uses the altitude trigger with no added delay.');
    expect(note).not.toContain('Not exported');
    tube.children[1]!['deployDelay'] = 0;
    tube.children[2]!['deployEvent'] = 'none';
    expect(cdx1RecoveryDelayNote(d.tree)).toBeNull();
    // The shared checker supplies both the pre-save dialog and the saved notice.
    tube.children[1]!['deployDelay'] = 3;
    const report = checkFormatLoss('cdx1', { tree: d.tree, motors: {}, launch: DEFAULT_CONDITIONS,
      configs: [], activeConfigId: null, measured: { massKg: null, cgM: null }, flightData: {} });
    expect(report.losses).toContain(cdx1RecoveryDelayNote(d.tree));
  });

  it('re-opens at the altitude, size and Cd it flew', () => {
    const chute = flatten(importCdx1(exportCdx1(bare)).tree.components).find((c) => c.type === 'parachute')!;
    expect(chute['deployAltitude']).toBeCloseTo(200, 3);
    expect(chute['diameter']).toBeCloseTo(0.3, 4);
    expect(chute['cd']).toBeCloseTo(0.8, 9);
  });

  const two = (a: Record<string, unknown>, b: Record<string, unknown>) => {
    const d = structuredClone(bare);
    const tube = d.tree.components[0]!.children[1]! as ComponentNode;
    tube.children = [tube.children![0]!,
      { type: 'parachute', id: 'a', diameter: 0.4, ...a } as ComponentNode,
      { type: 'parachute', id: 'b', diameter: 1.2, ...b } as ComponentNode];
    return exportCdx1(d);
  };

  it('slots a blank-altitude chute by the 200 m it opens at', () => {
    // Ranked as 0 m, the 200 m chute took slot 2 behind one opening at 150 m.
    const xml = two({ deployEvent: 'altitude', deployAltitude: 150 }, { deployEvent: 'altitude' });
    expect(xml).toContain('<Altitude1>656.168</Altitude1>');
    expect(xml).toContain('<Altitude2>492.126</Altitude2>');
  });

  it('keeps two apogee chutes in tree order, whatever altitude one of them stores', () => {
    const xml = two({ deployEvent: 'apogee' }, { deployEvent: 'apogee', deployAltitude: 100 });
    expect(xml).toContain('<Size1>15.748</Size1>'); // the 0.4 m chute, first in the tree
  });
});

/**
 * A blank temperature flies the STANDARD temperature at the site altitude
 * (atmosphere.ts padAir, since v0.122). RASAero's <Temperature> has no
 * "unset", so the writer has to state one — and it stated 59 °F, sea level's,
 * whatever the site. At 2,682 m that re-opened 17.4 °C too warm.
 */
describe('RASAero export — a blank temperature is the site’s standard one', () => {
  const site = { name: 'Hi', tree: { components: [{ type: 'stage' as const, id: 's0', name: 'Sustainer', children: [
    { type: 'nosecone' as const, id: 'n', length: 0.3, aftRadius: 0.0508, thickness: 0.002, shape: 'ogive' },
    { type: 'bodytube' as const, id: 'b', length: 0.9, outerRadius: 0.0508, thickness: 0.001 },
  ] }] } };

  it('writes about 27.6 °F at 2,682 m, and re-opens in the air the flight flew', async () => {
    const { siteAirDensity } = await import('./recoverySizing.js');
    const launch = { launchAltitudeM: 2682, temperatureC: null, pressureHPa: null };
    const xml = exportCdx1({ ...site, launch });
    const f = Number(/<Temperature>([^<]*)<\/Temperature>/.exec(xml)![1]);
    expect(f).toBeCloseTo(27.62, 2); // 270.717 K; it was 59 °F
    const back = importCdx1(xml).launch!;
    expect(siteAirDensity(launch)).toBeCloseTo(0.9393, 4);
    // The 59 °F file re-opened at 0.8824 kg/m³.
    expect(siteAirDensity({ launchAltitudeM: back.launchAltitudeM!, temperatureC: back.temperatureC ?? null,
      pressureHPa: back.pressureHPa ?? null })).toBeCloseTo(0.9393, 4);
  });

  it('still writes a typed temperature as typed', () => {
    const xml = exportCdx1({ ...site, launch: { launchAltitudeM: 2682, temperatureC: 30, pressureHPa: null } });
    expect(xml).toContain('<Temperature>86</Temperature>');
  });
});

/**
 * A part hung under a tube used to copy every sibling already there
 * (`children = [...children, node]`; audit 2026-09-30, Step 8 item 24), so N
 * of them cost N²/2 reads on the main thread: 20,000 protuberances on one tube
 * took 1.7 s to import, and 20,000 fin cans 1.9 s, measured. Three kinds can
 * pile up under one tube: the protuberance entries of its <Protuberance>
 * blocks, and the fin cans and recessed boat tails that hang off the last
 * tube before them. Counted, not timed, as rocksimFileHardening.test.ts
 * counts the RockSim reader.
 */
describe('RASAero import — a part hung under a tube does not copy its siblings', () => {
  // 995: an offset fin can or recessed boat tail imports as a pod and its tube, so
  // this many fit under the 2,000-part limit at open (board row 84).
  const N = 995;
  const cdx = (inTube: string, after: string) => `<?xml version="1.0"?><RASAeroDocument><RocketDesign>
    <NoseCone><PartType>NoseCone</PartType><Length>10</Length><Diameter>3</Diameter>
      <Shape>Tangent Ogive</Shape></NoseCone>
    <BodyTube><PartType>BodyTube</PartType><Length>20</Length><Diameter>3</Diameter>${inTube}</BodyTube>
    ${after}</RocketDesign></RASAeroDocument>`;
  const many = (part: string) => part.repeat(N);

  it.each([
    ['protuberances', cdx(many('<Protuberance><StreamlinedNoBaseDrag>0.1</StreamlinedNoBaseDrag></Protuberance>'), ''),
      'protuberance'],
    ['fin cans', cdx('', many('<FinCan><Length>2</Length><Diameter>3.2</Diameter><Location>31</Location><Offset>-2</Offset></FinCan>')),
      'podset'],
    ['recessed boat tails', cdx('', many('<BoatTail><PartType>BoatTail</PartType><Length>2</Length><Diameter>3</Diameter>'
      + '<RearDiameter>2.5</RearDiameter></BoatTail>')
      + '<Booster><PartType>Booster</PartType><Length>15</Length><Diameter>3</Diameter></Booster>'), 'podset'],
  ])('imports 995 %s on one tube in work linear in the parts', (_, xml, type) => {
    let r: ReturnType<typeof importCdx1> | undefined;
    const reads = componentsIterated(() => { r = importCdx1(xml); });
    expect(reads / N).toBeLessThan(25);
    // …and all of them hang off that tube.
    const tube = r!.tree.components[0]!.children!.find((c) => c.type === 'bodytube')!;
    expect((tube.children ?? []).filter((c) => (c.type as string) === type)).toHaveLength(N);
  });
});


describe('S1b-4 RASAero pod geometry', () => {
  it.each(['geometry', 'location'])('J4 r3 names a blank pod in a %s refusal', placement => {
    const pod: ComponentNode = { type: 'podset', name: '   ', instanceCount: 1, radiusMethod: 'free', radiusOffset: 0,
      children: [{ type: 'bodytube', length: 0.1, outerRadius: 0.01 }] };
    const host: ComponentNode = { type: 'bodytube', length: 0.4, outerRadius: 0.03, children: placement === 'geometry' ? [pod] : [] };
    const tree: RocketTree = { components: [{ type: 'stage', children: [host, ...(placement === 'location' ? [pod] : [])] }] };
    expect(() => exportCdx1({ name: 'T', tree })).toThrow(/cannot represent pod set “Pod set”/);
  });
  it.each(['booster tube', 'stage child', 'transition', 'nested pod', 'strap-on'])(
    'ROUND3 refuses an assembly the writer would drop: %s', (placement) => {
      const pod = { type: 'podset', name: 'Inline sleeve', instanceCount: 1, radiusMethod: 'free', radiusOffset: 0,
        children: [{ type: 'bodytube', length: 0.1, outerRadius: 0.04 }] } as ComponentNode;
      const host = { type: 'bodytube', length: 0.4, outerRadius: 0.03, children: [] } as ComponentNode;
      const sustainer = { type: 'stage', children: [host] } as ComponentNode;
      const tree: RocketTree = { components: [sustainer] };
      if (placement === 'booster tube') {
        tree.components.push({ type: 'stage', children: [{ ...host, children: [pod] }] } as ComponentNode);
      } else if (placement === 'stage child') sustainer.children!.push(pod);
      else if (placement === 'transition') {
        sustainer.children!.push({ type: 'transition', shape: 'conical', length: 0.1,
          foreRadius: 0.03, aftRadius: 0.02, children: [pod] } as ComponentNode);
      } else if (placement === 'nested pod') {
        host.children!.push({ ...pod, children: [{ ...host, outerRadius: 0.04, children: [pod] }] } as ComponentNode);
      } else host.children!.push({ ...pod, type: 'parallelstage' } as ComponentNode);
      expect(() => exportCdx1({ name: 'Assemblies', tree }))
        .toThrow(placement === 'strap-on' ? /RASAero has no parallel staging/ : /cannot represent pod set.*in this location/);
    });

  const design = (pod: Record<string, unknown>) => ({ name: 'Pods', tree: { name: 'Pods', components: [
    { type: 'stage', children: [{ type: 'bodytube', length: 0.4, outerRadius: 0.03, children: [
      { type: 'podset', ...pod },
    ] }] },
  ] } } as Parameters<typeof exportCdx1>[0]);
  const tube = { type: 'bodytube', length: 0.1, outerRadius: 0.04 };
  const fins = { type: 'trapezoidfinset', finCount: 3, rootChord: 0.06, tipChord: 0.03, height: 0.03, thickness: 0.003 };
  it.each([
    { instanceCount: 2, radiusMethod: 'relative', radiusOffset: 0 },
    {},
    { instanceCount: 1, radiusMethod: 'free', radiusOffset: 0.02 },
    { instanceCount: 1, radiusMethod: 'relative', radiusOffset: 0 },
  ])('refuses side pods instead of writing a concentric fin can: %j', (props) => {
    expect(() => exportCdx1(design({ ...props, children: [
      { type: 'nosecone', length: 0.05, aftRadius: 0.01 }, { ...tube, outerRadius: 0.01 },
    ] }))).toThrow(/RASAero has no off-axis or repeated pods/);
  });
  it('refuses an undersized inline sleeve and an inline pod with a nose', () => {
    const inline = { instanceCount: 1, radiusMethod: 'free', radiusOffset: 0 };
    expect(() => exportCdx1(design({ ...inline, children: [{ ...tube, outerRadius: 0.01 }] })))
      .toThrow(/cannot represent pod set/);
    expect(() => exportCdx1(design({ ...inline, children: [{ type: 'nosecone' }, tube] })))
      .toThrow(/cannot represent pod set/);
    expect(exportCdx1(design({ ...inline, children: [tube] }))).toContain('<FinCan>');
  });
  it('S13b-g5 writes a restored one-instance coaxial pod as a fin can', () => {
    expect(exportCdx1(design({ instanceCount: 1, radiusMethod: 'coaxial', radiusOffset: 0.02,
      children: [tube] }))).toContain('<FinCan>');
  });
  it.each([
    [tube, 'FinCan'],
    [{ type: 'transition', length: 0.06, foreRadius: 0.03, aftRadius: 0.02, shape: 'conical' }, 'BoatTail'],
  ])('S13b-g5 writes a rotated circular free pod (%j) as %s', (part, tag) => {
    expect(exportCdx1(design({ instanceCount: 1, radiusMethod: 'free', radiusOffset: 0,
      angleOffset: Math.PI / 6, children: [part] }))).toContain(`<${tag}>`);
  });
  it.each(['coaxial', 'free'])('S13b-g5 refuses a rotated %s fin can in the CDX1 save check', radiusMethod => {
    const { tree } = design({ name: 'Rotated can', instanceCount: 1, radiusMethod, radiusOffset: 0,
      angleOffset: Math.PI / 6, children: [{ ...tube, children: [fins] }] });
    const report = checkFormatLoss('cdx1', { tree, motors: {}, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null,
      measured: { massKg: null, cgM: null }, flightData: {} });
    expect(report.refused).toEqual(expect.stringMatching(/rotated pod.*Rotated can/));
  });
  it.each(['coaxial', 'free'])('S13b-g5 treats a full turn as zero for a %s fin can', radiusMethod => {
    const pod = { instanceCount: 1, radiusMethod, radiusOffset: 0, children: [{ ...tube, children: [fins] }] };
    const zero = exportCdx1(design(pod));
    expect(zero).toContain('<FinCan>');
    expect(exportCdx1(design({ ...pod, angleOffset: 2 * Math.PI }))).toBe(zero);
  });
  it.each([
    ['tubehole', /Tube hole.*omitted/i],
    ['railbutton', /Rail buttons.*omitted/i],
  ] as const)('S13b-g5 writes a rotated free can with an omitted %s and reports the omission', (type, note) => {
    const input = design({ instanceCount: 1, radiusMethod: 'free', radiusOffset: 0,
      angleOffset: Math.PI / 6, children: [{ ...tube, children: [{ type, id: 'omitted' }] }] });
    const report = checkFormatLoss('cdx1', { tree: input.tree, motors: {}, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null,
      measured: { massKg: null, cgM: null }, flightData: {} });
    expect(report.refused).toBeNull();
    expect(report.losses).toContainEqual(expect.stringMatching(note));
    expect(exportCdx1(input)).toContain('<FinCan>');
  });
  it('S13b-g5 refuses a rotated coaxial can even with circular-only contents', () => {
    const input = design({ name: 'Circular coaxial can', instanceCount: 1, radiusMethod: 'coaxial', radiusOffset: 0,
      angleOffset: Math.PI / 6, children: [tube] });
    expect(() => exportCdx1(input)).toThrow(/rotated pod.*Circular coaxial can/);
  });
});

describe('S1b-1 RASAero physical motor count', () => {
  const motor = { designation: 'C6', manufacturer: 'Estes' };
  const mount = { type: 'innertube', id: 'm', motorMount: true, length: 0.07, outerRadius: 0.0095 };
  const design = (children: unknown[], motors = { m: motor }) => ({ name: 'Motors', motors,
    launchMassKg: 0.2, tree: { name: 'Motors', components: [{ type: 'stage', name: 'Sustainer', children: [
      { type: 'bodytube', length: 0.3, outerRadius: 0.03, children },
    ] }] } } as Parameters<typeof exportCdx1>[0]);
  it('refuses a three-motor cluster instead of saving one motor at the full weight', () => {
    expect(() => exportCdx1(design([{ ...mount, cluster: '3-ring' }])))
      .toThrow(/one engine per stage.*3 motors/);
    expect(exportCdx1(design([mount]))).toContain('<SustainerEngine>C6  (ES)</SustainerEngine>');
    expect(exportCdx1({ ...design([{ ...mount, cluster: '3-ring' }]), engineExport: false }))
      .not.toContain('Engine>');
    // An unnamed stage by the number Motors & Configuration shows for it (batch 6), not “Stage”.
    const unnamed = design([{ ...mount, cluster: '3-ring' }]);
    delete (unnamed.tree.components[0] as { name?: string }).name;
    expect(() => exportCdx1(unnamed)).toThrow(/one engine per stage — “Stage 1” has 3 motors/);
  });
  it('counts separate mounts and enclosing assembly instances', () => {
    expect(() => exportCdx1(design([mount, { ...mount, id: 'm2' }], { m: motor, m2: motor } as { m: typeof motor })))
      .toThrow(/one engine per stage.*2 motors/);
    for (const type of ['podset', 'parallelstage']) {
      expect(() => exportCdx1(design([{ type, instanceCount: 2, children: [{ ...mount, cluster: '3-ring' }] }])))
        .toThrow(/one engine per stage.*6 motors/);
    }
  });
});

/**
 * RASAero's stored prediction (board Tier 2, "38 RASAero files carry their
 * author's stored predictions; we discard all"). A .CDX1 keeps the results of
 * each simulation as RASAero last ran it; the note quotes the opened one's, so a
 * reader can set the app's flight beside it. A prediction, not a measurement.
 */
describe('RASAero import — the stored prediction', () => {
  it('quotes the opened simulation\u2019s stored apogee, velocity and motor', () => {
    const r = importCdx1(fixture('LEM-M2B Scratch.CDX1'));
    const line = r.notes.find((n) => n.startsWith('RASAero\u2019s stored prediction'));
    expect(line).toBe('RASAero\u2019s stored prediction for simulation 1, as last run in RASAero with the J1026 (LR): '
      + 'apogee 4,070.6 m (13,355.1 ft) (file: 13355.11 ft), maximum velocity 691.9 m/s (2,270 ft/s). It is RASAero\u2019s prediction, not a measurement; '
      + 'the app flies the design with its own models.');
  });

  it('says nothing for a simulation never run (stored apogee 0)', () => {
    const r = importCdx1(fixture('ARCAS-Long - 2.CDX1'));
    expect(r.notes.some((n) => n.startsWith('RASAero\u2019s stored prediction'))).toBe(false);
  });
});

describe('RASAero import — the stored prediction of a staged simulation', () => {
  it('names every motor that flew it, by RASAero stage', () => {
    // 38-54 2-stage opens a simulation that flies a booster (the launch stage must be
    // motorized); give every simulation a stored apogee so that one has a line.
    const xml = fixture('38-54 2-stage.CDX1').replace(/<MaxAltitude>[^<]*<\/MaxAltitude>/g, '<MaxAltitude>12345</MaxAltitude>');
    const line = importCdx1(xml).notes.find((n) => n.startsWith('RASAero\u2019s stored prediction'));
    // By the name the stage has on screen, with RASAero's own beside it (batch 6).
    expect(line).toContain('on “Booster” (RASAero’s Booster 1) and the K627LR (Loki) on the sustainer');
    expect(line).toContain('apogee 3,762.8 m (12,345 ft)');
  });

  it('says nothing, and adds no "check these dimensions" line, for an unreadable stored apogee', () => {
    const xml = fixture('LEM-M2B Scratch.CDX1').replace(/<MaxAltitude>[^<]*<\/MaxAltitude>/, '<MaxAltitude>NaN</MaxAltitude>');
    const r = importCdx1(xml);
    expect(r.notes.some((n) => n.startsWith('RASAero\u2019s stored prediction'))).toBe(false);
    expect(r.notes.some((n) => n.includes('MaxAltitude'))).toBe(false);
  });
});

/**
 * A BLANK PART GOES OUT AS THE PART THE KERNEL FLIES (review of v0.174, B1).
 * The .CDX1 writer wrote a blank trapezoid sweep as 0 where 20 mm flies, every
 * automatic transition end as 12 / 9 mm whatever its neighbours were, a blank
 * protuberance as no area, and refused a freeform fin set with no outline,
 * which flies FreeformFinSet's own trapezoid. Every part the writer writes,
 * with no dimension keys, comes back through importCdx1 at the value the
 * original flies, within the format's four decimal inches.
 */
describe('a blank part goes out as the part the kernel flies (B1)', () => {
  const part = (type: string, id: string, extra: Record<string, unknown> = {}) =>
    ({ type, id, ...extra }) as unknown as ComponentNode;
  const blank = (): RocketTree => ({ name: 'Blank', components: [
    { type: 'stage', id: 's0', children: [
      part('nosecone', 'nose'),
      part('bodytube', 'tube', { children: [
        part('trapezoidfinset', 'fins'), part('launchlug', 'lug'), part('protuberance', 'bump'),
        part('parachute', 'chuteA'), part('parachute', 'chuteB', { deployEvent: 'altitude' }),
        part('podset', 'can', { instanceCount: 1, radiusMethod: 'free', radiusOffset: 0, children: [
          part('transition', 'canShoulder'), part('bodytube', 'canTube', { children: [part('trapezoidfinset', 'canFins')] })],
          position: { method: 'bottom', offset: 0.01 } }),
      ] }),
      part('transition', 'neck', { aftRadius: 0.01 }),
      part('bodytube', 'aftTube', { outerRadius: 0.01, children: [part('freeformfinset', 'freeFins')] }),
    ] },
    { type: 'stage', id: 's1', children: [
      part('transition', 'bShoulder'), part('bodytube', 'bTube', { children: [part('trapezoidfinset', 'bFins')] }),
      part('transition', 'bTail', { aftRadius: 0.009 }),
    ] },
  ] });
  // Each written part and the name importCdx1 rebuilds it under.
  const READER_NAMES: [string, string][] = [
    ['s0', 'Sustainer'], ['nose', 'Nose cone'], ['tube', 'Body tube'], ['fins', 'Fins'], ['lug', 'Launch lug'],
    ['can', 'Fin can'], ['canShoulder', 'Fin can shoulder'], ['canTube', 'Fin can tube'], ['canFins', 'Fins'],
    ['chuteA', 'Drogue'], ['chuteB', 'Main'], ['neck', 'Transition'], ['aftTube', 'Body tube'], ['freeFins', 'Fins'],
    ['s1', 'Booster'], ['bShoulder', 'Booster shoulder'], ['bTube', 'Booster body tube'], ['bFins', 'Fins'],
    ['bTail', 'Booster boat tail'],
  ];
  const flat = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);
  const roundTrip = () => {
    const tree = blank();
    const xml = exportCdx1({ name: 'Blank', tree, launch: DEFAULT_CONDITIONS });
    const back = flat(importCdx1(xml).tree.components);
    const original = flat(tree.components);
    const byId = (id: string) => original.find((n) => n.id === id)!;
    // The reader rebuilds the parts in the order they are written; pair each
    // with the next unused part of its name.
    const used = new Set<ComponentNode>();
    const twin = (id: string) => {
      const name = READER_NAMES.find(([i]) => i === id)![1];
      const b = back.find((n) => n.name === name && !used.has(n))!;
      used.add(b);
      return b;
    };
    return { tree, xml, back, byId, twin };
  };
  const close = (actual: unknown, expected: number, what: string) =>
    expect(Math.abs((actual as number) - expected), what).toBeLessThan(3e-6); // 1e-4 in, the format's precision

  it('every written dimension re-opens at the flown value', () => {
    const { tree, byId, twin } = roundTrip();
    const ends = flownTransitionEnds(tree);
    const pairs = READER_NAMES.map(([id]) => [byId(id), twin(id)] as const);
    let checked = 0;
    for (const [n, b] of pairs) {
      expect(b, `${n.id} re-opened`).toBeDefined();
      const keys = ({
        nosecone: ['length', 'aftRadius'], bodytube: ['length', 'outerRadius'], launchlug: ['length', 'outerRadius'],
        trapezoidfinset: ['rootChord', 'tipChord', 'sweep', 'height', 'thickness'], freeformfinset: ['thickness'],
        transition: ['length'], parachute: ['diameter'],
      } as Record<string, string[]>)[n.type] ?? [];
      for (const key of keys) { close(b[key], kernelNum(n, key), `${n.id}.${key}`); checked++; }
      if (n.type === 'transition') {
        // A fin-can shoulder is rebuilt from the can and the tube it covers.
        if (n.id !== 'canShoulder') close(b['foreRadius'], ends(n).fore!, `${n.id}.foreRadius`);
        close(b['aftRadius'], ends(n).aft!, `${n.id}.aftRadius`);
        checked += 2;
      }
      if (n.type === 'freeformfinset') {
        // FreeformFinSet's own outline is a trapezoid, and goes out as one.
        const [p0, p1, p2, p3] = KERNEL_DEFAULT_FIN_POINTS;
        close(b['rootChord'], p3![0] - p0![0], 'free root');
        close(b['tipChord'], p2![0] - p1![0], 'free tip');
        close(b['sweep'], p1![0] - p0![0], 'free sweep');
        close(b['height'], p1![1], 'free height');
        checked += 4;
      }
      if (n.type === 'parachute') {
        close(b['cd'], kernelRecoveryCd(n), `${n.id}.cd`);
        if (n['deployEvent'] === 'altitude') close(b['deployAltitude'], 200, 'deploy altitude');
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(35);
  });

  it('carries a blank protuberance\'s frontal area', () => {
    const { tree, back } = roundTrip();
    const bump = flat(tree.components).find((n) => (n.type as string) === 'protuberance')!;
    const reopened = back.find((n) => (n.type as string) === 'protuberance')!;
    expect(Math.abs(protuberanceFrontalArea(reopened) - protuberanceFrontalArea(bump))).toBeLessThan(1e-9);
  });

  it('checkFormatLoss names none of the reader\'s rebuilt names, read back through the reader', () => {
    const { tree, byId } = roundTrip();
    for (const [id, name] of READER_NAMES) byId(id).name = name;
    const input = { tree, motors: {}, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null,
      measured: { massKg: null, cgM: null }, flightData: {} };
    const report = checkFormatLoss('cdx1', input);
    expect(report.refused).toBeNull();
    expect(report.losses.filter((l) => l.includes('Component and stage names'))).toEqual([]);
    byId('bTail').name = 'Booster shoulder';
    expect(checkFormatLoss('cdx1', input).losses.join('\n')).toContain('Component and stage names');
  });
});

/**
 * ONE SELECTION FOR THE WRITER AND THE SAVE'S LOSS LIST (review of v0.174, B3).
 * checkFormatLoss's .CDX1 branch kept its own copy of which parts exportCdx1
 * writes; both now read cdx1WrittenParts. These hold the helper to the XML the
 * writer produces from it.
 */
describe('cdx1WrittenParts agrees with the written file (B3)', () => {
  const stage = (children: ComponentNode[], id = 's0'): ComponentNode => ({ type: 'stage', id, children });
  const count = (xml: string, tag: string) => xml.split(`<${tag}>`).length - 1;
  const designs: Record<string, RocketTree> = {
    'dual deploy laid out main first': { name: 'DD', components: [stage([
      { type: 'nosecone', id: 'n', length: 0.2, aftRadius: 0.02 },
      { type: 'bodytube', id: 'payload', length: 0.4, outerRadius: 0.02, children: [
        { type: 'parachute', id: 'main', deployEvent: 'altitude', deployAltitude: 150 }] },
      { type: 'bodytube', id: 'booster', length: 0.5, outerRadius: 0.02, children: [
        { type: 'trapezoidfinset', id: 'f', rootChord: 0.1, tipChord: 0.05, sweep: 0.03, height: 0.06 },
        { type: 'parachute', id: 'drogue', deployEvent: 'apogee' },
        { type: 'parachute', id: 'spare', name: 'Spare', deployEvent: 'altitude', deployAltitude: 300 }] },
    ])] },
    'fin can and boat-tail pod': { name: 'Pods', components: [stage([
      { type: 'nosecone', id: 'n', length: 0.2, aftRadius: 0.02 },
      { type: 'bodytube', id: 'host', length: 0.4, outerRadius: 0.02, children: [
        { type: 'podset', id: 'can', instanceCount: 1, radiusMethod: 'free', radiusOffset: 0, children: [
          { type: 'transition', id: 'sh', length: 0.02, foreRadius: 0.02, aftRadius: 0.022 },
          { type: 'bodytube', id: 'ct', length: 0.15, outerRadius: 0.022, children: [
            { type: 'trapezoidfinset', id: 'cf', rootChord: 0.1, tipChord: 0.05, sweep: 0.03, height: 0.06 }] }] }] },
      { type: 'bodytube', id: 'tail', length: 0.3, outerRadius: 0.02, children: [
        { type: 'podset', id: 'bt', instanceCount: 1, radiusMethod: 'free', radiusOffset: 0, children: [
          { type: 'transition', id: 'btt', length: 0.05, foreRadius: 0.02, aftRadius: 0.015 }] }] },
    ])] },
    'two stages': { name: 'Two', components: [
      stage([{ type: 'nosecone', id: 'n', length: 0.2, aftRadius: 0.02 },
        { type: 'bodytube', id: 't', length: 0.4, outerRadius: 0.02, children: [
          { type: 'freeformfinset', id: 'ff', points: [[0, 0], [0.02, 0.05], [0.06, 0.05], [0.08, 0]] }] }]),
      stage([{ type: 'transition', id: 'bs', length: 0.02, foreRadius: 0.02, aftRadius: 0.025 },
        { type: 'bodytube', id: 'bt', length: 0.4, outerRadius: 0.025, children: [
          { type: 'trapezoidfinset', id: 'bf', rootChord: 0.1, tipChord: 0.05, sweep: 0.03, height: 0.06 }] },
        { type: 'transition', id: 'tail', length: 0.04, foreRadius: 0.025, aftRadius: 0.02 }], 's1'),
    ] },
  };
  it.each(Object.entries(designs))('%s', (_, tree) => {
    const written = cdx1WrittenParts(tree);
    const xml = exportCdx1({ name: tree.name ?? 'R', tree, launch: DEFAULT_CONDITIONS });
    // Fin sets: one <Fin> per written set.
    expect(count(xml, 'Fin')).toBe(written.fins.size);
    // Pods: one <FinCan> or <BoatTail> each, of the kind the helper says.
    const kinds = [...written.pods.values()].map((p) => p.kind);
    expect(count(xml, 'FinCan')).toBe(kinds.filter((k) => k === 'finCan').length);
    expect(count(xml, 'BoatTail')).toBe(kinds.filter((k) => k === 'boatTail').length);
    // Recovery: the slots in the helper's order, as the reader rebuilds them.
    const chutes = importCdx1(xml).tree.components.flatMap(function all(n: ComponentNode): ComponentNode[] {
      return [n, ...(n.children ?? []).flatMap(all)];
    }).filter((n) => n.type === 'parachute');
    expect(chutes.map((c) => c['deployEvent'])).toEqual(written.recovery.map((slot) => String(slot.chute['deployEvent'] ?? 'apogee')));
    chutes.forEach((c, i) => {
      if (c['deployEvent'] === 'altitude') expect(c['deployAltitude'] as number).toBeCloseTo(written.recovery[i]!.chute['deployAltitude'] as number, 3);
    });
    // Exterior: the sustainer chain's parts tag for tag, and a <Booster> per lower stage.
    const chain = written.stages[0]!.children!.filter((n) => written.exterior.has(n));
    for (const [type, tag] of [['nosecone', 'NoseCone'], ['bodytube', 'BodyTube'], ['transition', 'Transition']] as const) {
      expect(count(xml, tag), tag).toBe(chain.filter((n) => n.type === type).length);
    }
    expect(count(xml, 'Booster')).toBe(written.stages.length - 1);
  });
  it('puts the apogee drogue in slot 1 ahead of a main laid out before it, and omits a third chute', () => {
    const written = cdx1WrittenParts(designs['dual deploy laid out main first']!);
    expect(written.recovery.map((s) => s.chute.id)).toEqual(['drogue', 'main']);
    expect(written.recovery.map((s) => s.eventType)).toEqual(['Apogee', 'Altitude']);
    const input = { tree: designs['dual deploy laid out main first']!, motors: {}, launch: DEFAULT_CONDITIONS, configs: [],
      activeConfigId: null, measured: { massKg: null, cgM: null }, flightData: {} };
    expect(checkFormatLoss('cdx1', input).losses.join(' ')).toContain('Additional parachutes are omitted, including their delays: “Spare”.');
  });
});

describe('lane C S1c-2 Mach-Alt limits', () => {
  const xml = (rows: number) => '<RASAeroDocument><RocketDesign><BodyTube><Length>20</Length><Diameter>3</Diameter>'
    + '</BodyTube></RocketDesign><MachAlt>' + Array.from({ length: rows }, (_, i) => '<Item>' + i + ', ' + i + '</Item>').join('')
    + '</MachAlt></RASAeroDocument>';
  it('refuses 1,001 distinct rows with the limit named', () => {
    expect(importCdx1(xml(1000)).machAlt).toHaveLength(1000);
    expect(() => importCdx1(xml(1001))).toThrow(/Mach-Alt table.*limit of 1,000 distinct rows/);
  });
  it('finds the highest altitude without a variable-argument Math.max', () => {
    const max = vi.spyOn(Math, 'max');
    try {
      const imported = importCdx1(xml(1000));
      expect(imported.notes.join(' ')).toContain('1000 points');
      expect(max.mock.calls.some(args => args.length === 1000)).toBe(false);
    } finally { max.mockRestore(); }
  });
  it('S7a-3 keeps recovery slot selection private', async () => {
    const api = await import('./rasaeroFile.js');
    expect(Object.hasOwn(api, 'cdx1RecoverySlots')).toBe(false);
  });
});

it('keeps near-equal cumulative stage weight refusals distinct', () => {
  const xml = fixture('Complex.Two-Stage.CDX1').replace('<Booster1LaunchWt>5.64', '<Booster1LaunchWt>4.05999');
  const result = importCdx1(xml, { units: { ...INITIAL_UNITS, mass: 'lb' } });
  expect(result.notes.join(' ')).toContain('<Booster1LaunchWt> is slightly LESS than the 4.06 lb (1.84 kg) stated for the stack above it');
});

it('names the built station once for a display-equal booster location mismatch in metres', () => {
  const xml = '<RASAeroDocument><RocketDesign><NoseCone><Length>10</Length><Diameter>3</Diameter><Shape>Tangent Ogive</Shape></NoseCone>'
    + '<BodyTube><Length>20</Length><Diameter>3</Diameter></BodyTube><Booster><Length>15</Length><Diameter>3</Diameter>'
    + '<InsideDiameter>3</InsideDiameter><ShoulderLength>2</ShoulderLength><Location>30.011</Location></Booster></RocketDesign></RASAeroDocument>';
  expect(importCdx1(xml, { units: { ...INITIAL_UNITS, length: 'm' } }).notes.join(' '))
    .toContain('starts at a slightly different station, but the parts above it add up to 0.762 m (30 in)');
});

/**
 * CDX1-STAGE-1. RASAero II Users Manual p. 103: the booster and the sustainer coast together for the separation delay after booster
 * burnout; "the Sustainer ignition delay is the time delay after the Booster separates". The app counts both from the burnout.
 */
describe('RASAero staging delays: ignition counts from separation', () => {
  const staged = (delays: Record<string, number>, name = 'Complex.Two-Stage.CDX1') => Object.entries(delays).reduce((xml, [tag, value]) =>
    xml.replace(new RegExp(`<${tag}>[^<]*</${tag}>`, 'g'), `<${tag}>${value}</${tag}>`), fixture(name));
  const upper = (r: ReturnType<typeof importCdx1>) => Object.values(r.motors)[0]!;
  const counted = (r: ReturnType<typeof importCdx1>) => r.notes.filter(note => note.includes('from the separation of the stage below it'));

  it.each([[2, 0, 2], [2, 4, 6], [0.25, 3, 3.25], [0, 8, 8], [0, 0, 0]])('separation %s s and ignition %s s light the sustainer %s s after burnout', (separation, ignition, after) => {
    const r = importCdx1(staged({ Booster1SeparationDelay: separation, SustainerIgnitionDelay: ignition }));
    expect(upper(r)).toMatchObject({ ignitionEvent: 'burnout', ignitionDelay: after });
    for (const config of r.configs) expect(Object.values(config.motors)[0]!.ignitionDelay).toBe(after);
    expect(Object.values(r.configs[0]!.separations)).toEqual([{ separationEvent: 'burnout', separationDelay: separation, separationAltitude: 200 }]);
    expect(counted(r)).toHaveLength(separation > 0 ? 1 : 0);
    if (separation > 0) expect(counted(r)[0]).toContain(`“Sustainer” lights ${after} s after burnout${r.configs.length > 1 ? ' in simulations 1 and 2' : ''} (${separation} s to separation and ${ignition} s more).`);
  });

  it('adds each stage its own separation delay in a three-stage file', () => {
    // ThreeCarbYen-2018, as its author saved it: 0.9 s and 20.6 s for the sustainer, 0.9 s and 6.5 s for booster 1; then 5 and 7.4, 1 and 8.1.
    const delays = importCdx1(fixture('ThreeCarbYen-2018.CDX1')).configs.map(c => Object.values(c.motors).map(m => Number(m.ignitionDelay!.toFixed(6))));
    expect(delays.slice(0, 2)).toEqual([[21.5, 7.4, 0], [12.4, 9.1, 0]]);
    // The note names both upper motors of both simulations.
    const [note] = counted(importCdx1(fixture('ThreeCarbYen-2018.CDX1')));
    for (const times of ['21.5 s after burnout in simulation 1 (0.9 s to separation and 20.6 s more)', '7.4 s after burnout in simulation 1 (0.9 s to separation and 6.5 s more)',
      '12.4 s after burnout in simulation 2 (5 s to separation and 7.4 s more)', '9.1 s after burnout in simulation 2 (1 s to separation and 8.1 s more)']) expect(note).toContain(times);
  });

  it('a staged file that the app wrote up to v0.271, or desktop OR 24.12, gets a caution; one written since and RASAero’s own do not', () => {
    const now = save({ separationEvent: 'burnout', separationDelay: 2 }, { b0: { ignitionEvent: 'burnout', ignitionDelay: 5 } });
    expect(now).toContain('<CP>0</CP>');
    expect(now).not.toContain('<CD>');
    const warned = (xml: string) => { const r = importCdx1(xml); return noteFlags(r.notes).filter(f => f.kind === 'I11.rasaero-old-writer').map(f => f.tier); };
    expect(warned(now)).toEqual([]);
    expect(warned(now.replace('<CP>0</CP>', '<CD>0</CD>'))).toEqual(['caution']);
    expect(warned(now.replace('<CP>0</CP>', '<CD>0</CD>').replace(/<Booster1SeparationDelay>[^<]*/, '<Booster1SeparationDelay>0'))).toEqual([]);
    expect(warned(staged({ Booster1SeparationDelay: 2 }))).toEqual([]);
  });

  const read = (xml: string) => ['Booster1SeparationDelay', 'SustainerIgnitionDelay'].map(tag => Number(new RegExp(`<${tag}>([^<]*)<`).exec(xml)![1]));
  const save = (booster: object, motors: Record<string, object>, notes: string[] = []) => {
    const tree: RocketTree = { components: [0, 1].map(i => ({ type: 'stage', id: `s${i}`, name: i ? 'Booster' : 'Sustainer', ...(i ? booster : {}), children: [
      ...(i === 0 ? [{ type: 'nosecone' as const, length: 0.15, aftRadius: 0.03 }] : []),
      { type: 'bodytube', id: `b${i}`, length: 0.5, outerRadius: 0.03, thickness: 0.001 }] })) };
    return exportCdx1({ name: 'Pair', tree, notes, motors: { b0: { designation: 'Upper', manufacturer: 'AeroTech', ...motors['b0'] }, b1: { designation: 'Lower', manufacturer: 'AeroTech', ...motors['b1'] } } });
  };
  const pair = (...args: Parameters<typeof save>) => read(save(...args));

  it.each([[2, 0], [2, 4], [0, 6], [0.25, 3]])('Save .CDX1 writes %s s and %s s back as they were', (separation, ignition) => {
    const xml = save({ separationEvent: 'burnout', separationDelay: separation }, { b0: { ignitionEvent: 'burnout', ignitionDelay: separation + ignition } });
    expect(read(xml)).toEqual([separation, ignition]);
    const opened = importCdx1(xml);
    expect(upper(opened).ignitionDelay).toBe(separation + ignition);
    const flown = resolveFlightState(opened.tree, opened.configs.map(c => ({ ...c, motors: {} })), opened.chosenConfigId, {}, {}).tree;
    const notes: string[] = [];
    expect(read(exportCdx1({ name: 'Back', tree: flown, motors: opened.motors, overrides: { ignitions: opened.configs[0]!.ignitions ?? {} }, notes }))).toEqual([separation, ignition]);
    expect(notes.filter(note => note.includes('separates'))).toEqual([]);
  });

  it('a sustainer set to light before the booster separates is written to light at separation, and says so', () => {
    const notes: string[] = [];
    expect(pair({ separationEvent: 'burnout', separationDelay: 2 }, { b0: { ignitionEvent: 'burnout', ignitionDelay: 0.5 } }, notes)).toEqual([2, 0]);
    expect(notes.filter(note => note.startsWith('Motor “Upper” is set to light 1.5 s before “Booster” separates.'))).toHaveLength(1);
  });

  it.each([
    ['upper ignition', { separationEvent: 'upperignition' }, { b0: { ignitionEvent: 'burnout', ignitionDelay: 3 } }, [3, 0]],
    ['the charge', { separationEvent: 'ejection' }, { b0: { ignitionEvent: 'burnout', ignitionDelay: 5 }, b1: { delay: 4 } }, [4, 1]],
    ['the charge, everything on its default', {}, { b1: { delay: 4 } }, [4, 0]],
    ['the charge plus a timer', { separationDelay: 0.5 }, { b0: { ignitionEvent: 'automatic', ignitionDelay: 2 }, b1: { delay: 4 } }, [4.5, 1.5]],
  ])('writes a separation at %s as the time it stands for', (_name, booster, motors, expected) => {
    const notes: string[] = [];
    expect(pair(booster, motors as Record<string, object>, notes)).toEqual(expected);
    expect(notes.filter(note => /charge|separates/.test(note))).toEqual([]);
  });

  it.each([
    ['never lights', { separationEvent: 'upperignition', separationDelay: 1 }, { b0: { ignitionEvent: 'never' } }, [0, 0]],
    ['lights at launch', { separationEvent: 'upperignition', separationDelay: 1 }, { b0: { ignitionEvent: 'launch', ignitionDelay: 3 } }, [0, 0]],
    ['waits for a plugged charge', { separationEvent: 'upperignition' }, { b0: { ignitionEvent: 'ejectioncharge' }, b1: { delay: Infinity } }, [0, 0]],
    ['waits for a plugged charge while the booster leaves on a timer', { separationEvent: 'burnout', separationDelay: 2 }, { b0: { ignitionEvent: 'ejectioncharge' }, b1: { delay: Infinity } }, [2, 0]],
    ['never lights and the booster leaves on a timer', { separationEvent: 'burnout', separationDelay: 2 }, { b0: { ignitionEvent: 'never' } }, [2, 0]],
  ])('a time the design does not state is not taken for 0: the upper motor %s', (_name, booster, motors, expected) => {
    const notes: string[] = [];
    expect(pair(booster, motors as Record<string, object>, notes)).toEqual(expected);
    expect(notes.filter(note => note.includes('is set to light'))).toEqual([]);
  });

  it.each([
    ['its charge, after a timer', { separationEvent: 'burnout', separationDelay: 0.5 }, { b1: { delay: 4 } }, [0.5, 3.5], 'before its ejection charge fires', 4],
    ['its charge by name', { separationEvent: 'burnout', separationDelay: 3.9 }, { b0: { ignitionEvent: 'ejectioncharge', ignitionDelay: 1 }, b1: { delay: 4 } }, [3.9, 1.1], 'before its ejection charge fires', 5],
    ['its charge, leaving at launch', { separationEvent: 'launch' }, { b1: { delay: 0 } }, [0, 0], 'before its ejection charge fires', 0],
    ['its burnout, leaving at its own ignition', { separationEvent: 'ignition' }, { b0: { ignitionEvent: 'burnout', ignitionDelay: 2 }, b1: { delay: 4 } }, [0, 2], 'before its motor burns out', 2],
  ] as const)('names an upper motor that waits for a booster already gone: %s', (_name, booster, motors, expected, why, after) => {
    const notes: string[] = [];
    expect(pair(booster, motors as Record<string, object>, notes).map(v => Number(v.toFixed(6)))).toEqual(expected);
    expect(notes.filter(note => note.includes('stays unlit in the app'))).toEqual([
      `Motor “Upper” stays unlit in the app, because “Booster” separates ${why}. RASAero and a reopened .CDX1 light it ${after} s after the burnout of that stage. Check the staging before you use the file.`]);
  });

  it.each([
    ['launch', 9, 'automatic', 0, 'its ejection charge fires', 4], ['ignition', 4.1, 'ejectioncharge', 0, 'its ejection charge fires', 4], ['launch', 1, 'burnout', 2, 'its motor burns out', 2],
  ] as const)('a booster that leaves a set time after its %s may be gone too early: the writer does not know its burn time and says "if"', (event, delay, trigger, wait, what, after) => {
    const notes: string[] = [];
    save({ separationEvent: event, separationDelay: delay }, { b0: { ignitionEvent: trigger, ignitionDelay: wait }, b1: { delay: 4 } }, notes);
    expect(notes.filter(note => note.includes('stays unlit in the app'))).toEqual([
      `Motor “Upper” stays unlit in the app if “Booster” separates before ${what}. RASAero and a reopened .CDX1 light it ${after} s after the burnout of that stage. Check the staging before you use the file.`]);
  });

  it.each([
    ['the timer ends after the charge', { separationEvent: 'burnout', separationDelay: 4.5 }, { b1: { delay: 4 } }],
    ['the timer ends with the charge', { separationEvent: 'burnout', separationDelay: 4 }, { b1: { delay: 4 } }],
    ['it separates on the charge', {}, { b1: { delay: 4 } }],
    ['the upper motor counts from burnout', { separationEvent: 'burnout', separationDelay: 0.5 }, { b0: { ignitionEvent: 'burnout', ignitionDelay: 3 }, b1: { delay: 4 } }],
    ['the upper motor never lights', { separationEvent: 'burnout' }, { b0: { ignitionEvent: 'never' }, b1: { delay: 4 } }],
  ])('and stays quiet when %s', (_name, booster, motors) => {
    const notes: string[] = [];
    save(booster, motors as Record<string, object>, notes);
    expect(notes.filter(note => note.includes('stays unlit in the app'))).toEqual([]);
  });

  it('says that an Auto charge time will not follow later changes', () => {
    const notes: string[] = [];
    expect(pair({}, { b1: { delay: 4, autoDelay: true } }, notes)).toEqual([4, 0]);
    expect(notes.find(note => note.startsWith('Booster: separation'))).toContain('saved as 4 s after burnout in RASAero, from the motor’s current Auto delay');
  });

  it('flies it: the sustainer lights after the separation, not inside the booster', async () => {
    const { result } = await simulateFile(new TextEncoder().encode(staged({ Booster1SeparationDelay: 2, SustainerIgnitionDelay: 1 })), 'staged.CDX1');
    const at = (type: string, nth = 0) => result.events.filter(e => e.type === type)[nth]!.time;
    const burnout = at('BURNOUT'), separation = at('STAGE_SEPARATION'), ignition = at('IGNITION', 1);
    expect(separation - burnout).toBeCloseTo(2, 1);
    expect(ignition - separation).toBeCloseTo(1, 1);
  }, 30_000);

  it('flies the case that note names: the app leaves the upper motor unlit, the saved .CDX1 lights it', async () => {
    const opened = importCdx1(staged({ Booster1SeparationDelay: 0.5, SustainerIgnitionDelay: 0 }, '38-54 2-stage.CDX1'));
    const config = opened.configs.find(c => Object.keys(c.motors).length === 2)!;
    const [top, bottom] = Object.keys(config.motors) as [string, string];
    const ignitions = { [top]: { event: 'ejectioncharge' as const, delay: 0 } };
    const motors = { [top]: { ...config.motors[top]!, ignitionEvent: 'ejectioncharge', ignitionDelay: 0 }, [bottom]: { ...config.motors[bottom]!, delay: 4 } };
    const notes: string[] = [];
    const files = {
      ork: exportOrk({ name: 'Early', tree: opened.tree, motors, configs: [{ ...config, motors, ignitions }], activeConfigId: config.id }),
      cdx1: exportCdx1({ name: 'Early', tree: opened.tree, motors, overrides: { separations: config.separations, ignitions }, notes }),
    };
    const ignited = async (file: keyof typeof files) => {
      const { result } = await simulateFile(new TextEncoder().encode(files[file]), `early.${file}`);
      const times = (type: string) => result.events.filter(e => e.type === type).map(e => e.time);
      return { ignitions: times('IGNITION').length, afterBurnout: (times('IGNITION')[1] ?? NaN) - times('BURNOUT')[0]! };
    };
    expect((await ignited('ork')).ignitions).toBe(1);
    const reopened = await ignited('cdx1');
    expect(reopened.ignitions).toBe(2);
    expect(reopened.afterBurnout).toBeCloseTo(4, 1);
    expect(notes.filter(note => note.includes('stays unlit in the app') && note.includes('light it 4 s after the burnout'))).toHaveLength(1);
  }, 60_000);
});

describe('RASAero files as RASAero reads them (compared with OpenRocket 26.11, #3405)', () => {
  const nose = (shape: string) => importCdx1(`<RASAeroDocument><RocketDesign><NoseCone><Length>8</Length><Diameter>2</Diameter><Shape>${shape}</Shape></NoseCone>
    <BodyTube><Length>20</Length><Diameter>2</Diameter></BodyTube></RocketDesign></RASAeroDocument>`);
  it.each([['Ogive', { shape: 'ogive', shapeParameter: 1 }], ['Conic', { shape: 'conical' }], ['LV-Haack', { shape: 'haack', shapeParameter: 1 / 3 }]] as const)('reads the nose shape %s', (shape, expected) => {
    const r = nose(shape);
    expect(r.tree.components[0]!.children![0]).toMatchObject(expected);
    expect(r.notes.join(' ')).not.toContain('Unknown nose shape');
  });

  it('writes LV-Haack back as LV-Haack, from 1/3 and from the 0.33 of designs opened before', () => {
    const { tree } = nose('LV-Haack');
    expect(exportCdx1({ name: 'Haack', tree })).toContain('<Shape>LV-Haack</Shape>');
    tree.components[0]!.children![0]!['shapeParameter'] = 0.33;
    expect(exportCdx1({ name: 'Haack', tree })).toContain('<Shape>LV-Haack</Shape>');
  });

  it('reads the fin section Round, which RASAero’s RockSim importer writes, as rounded', () => {
    const r = importCdx1(`<RASAeroDocument><RocketDesign><NoseCone><Length>8</Length><Diameter>2</Diameter><Shape>Conical</Shape></NoseCone><BodyTube><Length>20</Length><Diameter>2</Diameter>
      <Fin><Count>3</Count><Chord>4</Chord><Span>2</Span><SweepDistance>1</SweepDistance><TipChord>2</TipChord><Thickness>0.125</Thickness><LERadius>0</LERadius><Location>4</Location><AirfoilSection>Round</AirfoilSection></Fin>
      </BodyTube></RocketDesign></RASAeroDocument>`);
    expect(r.tree.components[0]!.children![1]!.children![0]).toMatchObject({ type: 'trapezoidfinset', crossSection: 'rounded' });
    expect(r.notes.join(' ')).not.toMatch(/fin section|cross-section/i);
  });
});
