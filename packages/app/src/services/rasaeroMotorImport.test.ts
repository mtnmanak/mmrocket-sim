// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { MotorSpec } from '@online-openrocket/engine';
import { referenceDir } from '../../../../scripts/reference-docs.mjs';
import names from '../data/rasaeroMotorNames.json';
import { openDesignFile } from './designFile.js';
import { resolveImportMotors } from './importApply.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { matchDbMotor, MOTOR_DB, rasaeroCaseMotorIds, type MotorDbEntry } from './motorDb.js';
import { matchImportedMotor, resolveDbRow } from './motorMatch.js';
import { toOrkMotor } from './orkExportMotors.js';
import { importCdx1, loadRasaeroMotorNames, rasaeroManufacturerAbbrev, rasaeroMotorNamesReady } from './rasaeroFile.js';
import { simulateFile } from './simulateFile.js';
import { decodeXml } from './xmlUtil.js';
import { currentXmlParser, parseXml } from './xmlParse.js';

function cdx1(engine: string): string {
  return `<RASAeroDocument><RocketDesign><BodyTube><Length>30</Length><Diameter>3</Diameter></BodyTube>`
    + `<CP>0</CP></RocketDesign><SimulationList><Simulation><SustainerEngine>${engine}</SustainerEngine>`
    + '</Simulation></SimulationList></RASAeroDocument>';
}

const options = { catalogue: MOTOR_DB };
const curve = async (row: MotorDbEntry, delay: number): Promise<MotorSpec> => ({
  designation: row.designation, diameter: row.diameter / 1000, length: row.length / 1000,
  ejectionDelay: delay, cgX: row.length / 2000, times: [0, 1, 2], thrusts: [0, 12, 0], masses: [0.2, 0.1, 0.1],
});
function resolved(result: Pick<ReturnType<typeof importCdx1>, 'motors'>) {
  const ref = Object.values(result.motors)[0];
  return { ref, row: ref ? resolveDbRow(ref, options).dbMatch : null };
}

describe('CDX1-NAMES-2 case matching on open', () => {
  const rows = names.motors as [string, string, number, number][];
  const examples = ['F52  (AT)', 'F52  (AeroTech)', 'f52  (AT)', 'F52-P  (AT)', 'F52-10  (AT)', '6251M1400-P  (CTI)'];
  const show = (row: ReturnType<typeof resolved>['row']) => row &&
    `${row.manufacturerAbbrev} ${row.designation} (${row.diameter} × ${row.length} mm; ${row.motorId})`;
  const readName = (engine: string) => resolved(importCdx1(cdx1(engine), options));
  let baseline: ReturnType<typeof readName>[];
  let previousExamples: ReturnType<typeof readName>[];
  let files: { file: string; xml: Uint8Array; before: (string | null)[] }[];
  const measureCorpus = process.env.CDX1_NAMES_CORPUS === '1';
  const configRows = (data: Uint8Array) => {
    const result = importCdx1(data, options);
    return (result.configs ?? []).flatMap(config => Object.values(config.motors).map(ref => show(resolveDbRow(ref, options).dbMatch)));
  };

  beforeAll(async () => {
    // The sync reader without the lazy list is also the v0.275 baseline.
    expect(rasaeroMotorNamesReady()).toBe(false);
    baseline = rows.map(([maker, name]) => readName(`${name}  (${maker})`));
    previousExamples = examples.map(readName);
    if (measureCorpus) {
      const root = referenceDir('User files');
      if (!root) throw new Error('Tester corpus is unavailable');
      files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => /\.cdx1$/i.test(file)).map(file => {
        const xml = readFileSync(join(root, file));
        return { file, xml, before: configRows(xml) };
      });
    }
  }, 60_000);

  it('uses the list on the first normal open and on the next open', async () => {
    expect(rasaeroMotorNamesReady()).toBe(false);
    const data = new TextEncoder().encode(cdx1(examples[0]!)).buffer;
    for (let open = 0; open < 2; open++) {
      const result = await openDesignFile(data, 'case.CDX1', { ...options, presets: [] });
      expect(resolved(result).row?.designation).toBe('F52T');
      expect(result.noteTiers?.some(note => note.kind === 'I12.rasaero-motor-list') ?? false).toBe(false);
    }
  });

  it('reads every listed name without a wrong case where a same-maker common name fits', async () => {
    await loadRasaeroMotorNames();
    const totals = { sameCase: 0, otherCase: 0, none: 0 };
    const before = { ...totals };
    const differences: unknown[] = [];
    const wrongCase: string[] = [];
    const found = new Set<string>();
    for (const [index, [maker, name, diameter, length]] of rows.entries()) {
      const old = baseline[index]!.row;
      const { ref, row } = readName(`${name}  (${maker})`);
      const sameCase = (motor: NonNullable<typeof row>) => Math.abs(motor.diameter - diameter) <= Math.max(1, motor.diameter * 0.02)
        && Math.abs(motor.length - length) <= Math.max(3, motor.length * 0.02);
      const category = (motor: typeof row) => !motor ? 'none' : sameCase(motor) ? 'sameCase' : 'otherCase';
      totals[category(row)]++;
      before[category(old)]++;
      if (row) found.add(`${maker} ${name}`);
      expect(ref?.statedDelay, `${maker} ${name}`).toBe(baseline[index]?.ref?.statedDelay);
      const common = name.match(/^[A-Z]\d+/i)?.[0]?.toUpperCase();
      if (row && !sameCase(row) && common && MOTOR_DB.some(motor => motor.commonName.toUpperCase() === common
        && rasaeroManufacturerAbbrev(motor.manufacturerAbbrev) === maker && sameCase(motor))) wrongCase.push(`${maker} ${name}`);
      if (row?.motorId !== old?.motorId) differences.push({ maker, name, diameter, length, before: show(old), after: show(row) });
    }
    console.info('CDX1-NAMES-2 listed names', JSON.stringify({ before, totals, differences }));
    expect(wrongCase).toEqual([]);
    expect(totals.sameCase).toBeGreaterThan(before.sameCase);
    const previouslyFound = rows.flatMap(([maker, name], i) => baseline[i]?.row ? [`${maker} ${name}`] : []);
    expect([...previouslyFound, 'AT F23-RC-SK', 'AT G12RC', 'CTI H123-SK-29mm', 'CTI H123-38mm',
      'CTI H125-TamedTiger', 'CTI M1300-IM', 'CTI E31-WH-15A'].filter(name => !found.has(name))).toEqual([]);
  }, 60_000);

  it.each(['G69  (CTI)', 'H45W  (AT)', 'I65W  (AT)', 'H45  (AT)', 'I65  (AT)'])('preserves the existing matcher note for %s', async engine => {
    await loadRasaeroMotorNames();
    const old = baseline[rows.findIndex(([maker, name]) => `${name}  (${maker})` === engine)]!;
    const previous = await matchImportedMotor(old.ref!, { ...options, fetchSpec: curve, exMotors: [] });
    expect(previous.openNote).toBeTruthy();
    const { ref } = readName(engine);
    const opened = await matchImportedMotor(ref!, { ...options, fetchSpec: curve, exMotors: [] });
    expect(opened.motor?.meta.motorId).toBe(previous.motor?.meta.motorId);
    expect(opened.openNote).toBe(previous.openNote);
  });

  it('CDX1-NAMES-2 recomputes case candidates when resolution uses a different catalogue', async () => {
    await loadRasaeroMotorNames();
    const { ref, row: fitting } = readName(examples[0]!);
    const legacy = previousExamples[0]!.row!;
    const catalogue = [
      { ...fitting!, length: fitting!.length + 30 },
      { ...fitting!, designation: 'F52T-ALT', motorId: legacy.motorId },
    ];
    const [changed] = Object.values(importCdx1(cdx1(examples[0]!), { catalogue }).motors);
    expect(resolveDbRow(structuredClone(ref!), { catalogue }).dbMatch?.motorId).toBe(legacy.motorId);
    expect(resolveDbRow(changed!, options).dbMatch?.motorId).toBe(fitting!.motorId);
  });

  it('accepts maker aliases and leaves unlisted names, including older writer names and delays, on the existing path', async () => {
    await loadRasaeroMotorNames();
    const opened = examples.map(readName);
    expect(opened[0]?.row?.designation).toBe('F52T');
    expect(opened[1]?.row?.motorId).toBe(opened[0]?.row?.motorId);
    for (const [i, result] of opened.entries()) {
      expect(result.ref?.statedDelay).toBe(previousExamples[i]?.ref?.statedDelay);
      if (i > 1) expect(result.row?.motorId, examples[i]).toBe(previousExamples[i]?.row?.motorId);
    }
    expect(opened[3]?.ref?.statedDelay).toBe('plugged');
    expect(opened[4]?.ref?.statedDelay).toBe(10);
    expect(opened[5]?.row).not.toBeNull();
    const stable = rows.find(([maker, name], i) => baseline[i]?.row?.designation === name && maker === 'AT')!;
    expect(readName(`${stable[1]}  (${stable[0]})`).row?.motorId).toBe(baseline[rows.indexOf(stable)]?.row?.motorId);
    console.info('CDX1-NAMES-2 writer examples', JSON.stringify([examples[5], show(opened[5]!.row), `${stable[1]}  (${stable[0]})`,
      show(baseline[rows.indexOf(stable)]!.row)]));
  });

  it('uses the existing ranking among case matches without admitting the wrong-case exact spelling', async () => {
    await loadRasaeroMotorNames();
    const motor = readName(examples[0]!).row!;
    const catalogue = [
      { ...motor, designation: 'F52T-OLD', motorId: 'case-old', availability: 'OOP' },
      { ...motor, designation: 'F52T', motorId: 'case-current', availability: 'regular' },
      { ...motor, designation: 'F52', motorId: 'wrong-case-exact', length: motor.length + 20 },
    ];
    const [ref] = Object.values(importCdx1(cdx1(examples[0]!), { catalogue }).motors);
    expect(matchDbMotor('F52', undefined, catalogue, 'AT')?.motor.motorId).toBe('wrong-case-exact');
    expect(rasaeroCaseMotorIds(ref?.matchContext?.rasaeroCase, catalogue)).toEqual(['case-old', 'case-current']);
    expect(resolveDbRow(ref!, { catalogue }).dbMatch?.motorId).toBe('case-current');
  });

  it('falls back to the old match when several written candidates cannot be ranked', async () => {
    await loadRasaeroMotorNames();
    const motor = MOTOR_DB.find(row => row.designation === 'F23-RCW-SK')!;
    const catalogue = [
      { ...motor, designation: 'F23A', motorId: 'case-a' },
      { ...motor, designation: 'F23B', motorId: 'case-b' },
      { ...motor, designation: 'F23-RC-SK', motorId: 'legacy', length: motor.length + 20 },
    ];
    const engine = 'F23-RC-SK  (AT)';
    const [ref] = Object.values(importCdx1(cdx1(engine), { catalogue }).motors);
    expect(rasaeroCaseMotorIds(ref?.matchContext?.rasaeroCase, catalogue)).toEqual(['case-a', 'case-b']);
    expect(matchDbMotor(ref!.designation, undefined, catalogue.slice(0, 2), 'AT')).toBeNull();
    expect(resolveDbRow(ref!, { catalogue }).dbMatch?.motorId).toBe('legacy');
  });

  it('ignores RASAero candidate evidence on a non-RASAero reference', async () => {
    await loadRasaeroMotorNames();
    const { ref } = readName(examples[0]!);
    expect(ref?.matchContext?.rasaeroCase).toBeDefined();
    expect(resolveDbRow({ ...ref!, matchContext: { ...ref!.matchContext, source: 'ork' } }, options).dbMatch?.designation)
      .toBe('F52C');
  });

  it('distinguishes otherwise identical references with and without the list evidence in one open', async () => {
    await loadRasaeroMotorNames();
    const engine = examples[0]!;
    const file = importCdx1(cdx1(engine), options);
    const [ref] = Object.values(file.motors);
    const observed: (string | undefined)[] = [];
    await resolveImportMotors({ ...file, configs: undefined,
      motors: { legacy: { ...ref!, matchContext: { source: 'rasaero' } }, listed: ref! } }, async (input, resolveRow) => {
      observed.push(resolveRow(input, options).dbMatch?.designation);
      return { note: '' };
    });
    expect(observed).toEqual(['F52C', 'F52T']);
  });

  it.each(['Sustainer', 'Booster1'])('loads and flies the Quest D5-0 as %s without simulating a charge on D5-P', async slot => {
    await loadRasaeroMotorNames();
    const fins = '<Fin><Count>3</Count><Chord>2</Chord><Span>1.5</Span><TipChord>1</TipChord>'
      + '<SweepDistance>1</SweepDistance><Thickness>0.08</Thickness><AirfoilSection>Rounded</AirfoilSection></Fin>';
    const booster = slot === 'Booster1';
    const xml = '<RASAeroDocument><RocketDesign><NoseCone><Shape>Ogive</Shape><Length>3</Length><Diameter>1</Diameter></NoseCone>'
      + `<BodyTube><Length>10</Length><Diameter>1</Diameter>${fins}</BodyTube>`
      + (booster ? `<Booster><Length>4</Length><Diameter>1</Diameter>${fins}</Booster>` : '')
      + '<CP>0</CP></RocketDesign><LaunchSite><RodLength>3</RodLength></LaunchSite><SimulationList><Simulation>'
      + `<SustainerEngine>${booster ? 'A8-3  (ES)' : 'D5-0  (QU)'}</SustainerEngine>`
      + '<SustainerLaunchWt>0.18</SustainerLaunchWt><SustainerCG>5</SustainerCG>'
      + (booster ? '<IncludeBooster1>True</IncludeBooster1><Booster1Engine>D5-0  (QU)</Booster1Engine>'
        + '<Booster1LaunchWt>0.35</Booster1LaunchWt><Booster1CG>9</Booster1CG><Booster1SeparationDelay>0</Booster1SeparationDelay>' : '')
      + '</Simulation></SimulationList></RASAeroDocument>';
    const imported = importCdx1(xml, options);
    const ref = Object.values(imported.motors).find(motor => motor.manufacturer === 'QU');
    expect(ref?.statedDelay).toBe(0);
    const out = await simulateFile(new TextEncoder().encode(xml), 'Recorded D5 delay.CDX1', { presets: [] });
    const [mount, motor] = Object.entries(out.plan.snapshot.mountMotors).find(([, entry]) => entry.spec.designation === 'D5-P')!;
    expect(motor.spec.ejectionDelay).toBe(Infinity);
    const events = out.result.events.filter(event => event.motorMountId === mount);
    const delayNotes = out.importNote.text.split('\n').filter(line => line.includes('Quest D5-0 booster'));
    expect(events.map(event => event.type)).toContain('IGNITION');
    expect(events.map(event => event.type), JSON.stringify(out.result.events)).toContain('BURNOUT');
    expect(events.map(event => event.type)).not.toContain('EJECTION_CHARGE');
    if (booster) {
      expect(out.result.events.some(event => event.type === 'IGNITION' && event.motorMountId && event.motorMountId !== mount)).toBe(true);
      expect(delayNotes).toEqual([expect.stringContaining('Quest D5-P, is plugged and flies without an ejection charge.')]);
    } else expect(delayNotes).toEqual([]);
    console.info('CDX1-NAMES-2 D5-0', JSON.stringify({ slot, delay: String(motor.spec.ejectionDelay),
      events: events.map(event => [event.type, event.time]), delayNotes, apogeeM: out.result.summary.maxAltitude }));
  }, 30_000);

  it.runIf(measureCorpus)('measures each tester .CDX1 against the reader without the list', async () => {
    await loadRasaeroMotorNames();
    let engineTags = 0, engineTexts = 0, configurationRefs = 0;
    const changes = files.flatMap(({ file, xml, before }) => {
      const doc = parseXml(decodeXml(xml).xml, 'Invalid tester XML');
      const engines = ['SustainerEngine', 'Booster1Engine', 'Booster2Engine'].flatMap(tag => Array.from(doc.querySelectorAll(tag)));
      engineTags += engines.length;
      engineTexts += engines.filter(engine => engine.textContent?.trim()).length;
      configurationRefs += before.length;
      const after = configRows(xml);
      return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ file, before, after }];
    });
    console.info('CDX1-NAMES-2 tester corpus', JSON.stringify({ files: files.length, engineTags, engineTexts, configurationRefs, changes }));
    expect(files.length).toBeGreaterThan(0);
  }, 60_000);
});

it('CDX1-NAMES-2 falls back once per import when loading the list fails and retries on the next open', async () => {
  vi.resetModules();
  const reader = await import('./rasaeroFile.js');
  const { setXmlParser } = await import('./xmlParse.js');
  setXmlParser(currentXmlParser());
  expect(reader.rasaeroMotorNamesReady()).toBe(false);
  const xml = cdx1('F52  (AT)').replace('</Simulation>', '<SustainerLaunchWt>10</SustainerLaunchWt><SustainerCG>15</SustainerCG></Simulation>');
  const unloaded = reader.importCdx1(xml, options);
  expect(resolved(unloaded).row?.designation).toBe('F52C');
  expect(unloaded.noteTiers?.some(note => note.kind === 'I12.rasaero-motor-list') ?? false).toBe(false);
  vi.doMock('../data/rasaeroMotorNames.json', () => { throw new Error('List unavailable'); });
  try {
    for (const motorless of [xml.replace(/<SimulationList>.*<\/SimulationList>/, ''), cdx1('NoThrust  (NoThrust)'), cdx1('malformed')]) {
      const opened = await reader.importCdx1Flown(motorless, options);
      expect(opened.noteTiers?.filter(note => note.kind === 'I12.rasaero-motor-list') ?? []).toEqual([]);
    }
    const flownSpec = vi.fn(async () => { throw new Error('Curve unavailable'); });
    const failed = await reader.importCdx1Flown(xml, { ...options, flownSpec });
    expect(flownSpec).toHaveBeenCalledTimes(1);
    expect(resolved(failed).row?.motorId).toBe(resolved(unloaded).row?.motorId);
    expect(failed.noteTiers?.filter(note => note.kind === 'I12.rasaero-motor-list')).toEqual([
      expect.objectContaining({ tier: 'caution', text: expect.stringContaining('Check the motor of each stage') }),
    ]);
  } finally {
    vi.doUnmock('../data/rasaeroMotorNames.json');
  }
  expect(resolved(await reader.importCdx1Flown(xml, options)).row?.designation).toBe('F52T');
});

it('CDX1-NAMES-2 keeps the failed list snapshot through a retry between the two import passes', async () => {
  vi.resetModules();
  const reader = await import('./rasaeroFile.js');
  const { setXmlParser } = await import('./xmlParse.js');
  setXmlParser(currentXmlParser());
  vi.doMock('../data/rasaeroMotorNames.json', () => { throw new Error('List unavailable'); });
  try {
    const xml = cdx1('F52  (AT)').replace('</Simulation>', '<SustainerLaunchWt>10</SustainerLaunchWt><SustainerCG>15</SustainerCG></Simulation>');
    const flownSpec = vi.fn(async (row: MotorDbEntry, delay: number) => {
      vi.doUnmock('../data/rasaeroMotorNames.json');
      await reader.loadRasaeroMotorNames();
      return curve(row, delay);
    });
    const result = await reader.importCdx1Flown(xml, { ...options, flownSpec });
    expect(flownSpec.mock.calls.map(([row]) => row.designation)).toEqual(['F52C']);
    expect(reader.rasaeroMotorNamesReady()).toBe(true);
    expect(resolved(result).row?.designation).toBe('F52C');
    expect(result.noteTiers?.filter(note => note.kind === 'I12.rasaero-motor-list')).toHaveLength(1);
    expect(resolved(await reader.importCdx1Flown(xml, options)).row?.designation).toBe('F52T');
  } finally {
    vi.doUnmock('../data/rasaeroMotorNames.json');
  }
});

it.each([false, true])('CDX1-NAMES-2 checks the retained engine in save and preview after opening with no list (failed load: %s)', async fail => {
  vi.resetModules();
  const reader = await import('./rasaeroFile.js');
  const { checkFormatLoss: preview } = await import('./formatLoss.js');
  const { setXmlParser } = await import('./xmlParse.js');
  setXmlParser(currentXmlParser());
  const fileText = 'F52  (AT)';
  let file: ReturnType<typeof importCdx1>;
  if (fail) {
    vi.doMock('../data/rasaeroMotorNames.json', () => { throw new Error('List unavailable'); });
    try { file = await reader.importCdx1Flown(cdx1(fileText), options); }
    finally { vi.doUnmock('../data/rasaeroMotorNames.json'); }
  } else file = reader.importCdx1(cdx1(fileText), options);
  const [id, ref] = Object.entries(file.motors)[0]!;
  const { motor } = await matchImportedMotor(ref, { ...options, fetchSpec: curve, exMotors: [] });
  expect(motor?.spec.designation).toBe('F52C');
  const motors = { [id]: toOrkMotor(motor!, undefined, () => []) };
  expect(motors[id]!.cdx1SourceEngine).toBe(fileText);
  await reader.loadRasaeroMotorNames();
  const design = { name: 'Older file', tree: file.tree, motors };
  const notes: string[] = [];
  const saved = reader.exportCdx1({ ...design, notes });
  expect(saved).toContain(`<SustainerEngine>${fileText}</SustainerEngine>`);
  expect(resolved(reader.importCdx1(saved, options)).row?.designation).toBe('F52T');
  const warning = notes.find(note => note.includes('If you open the file here again'));
  expect(warning).toContain('the file names the motor “F52”');
  expect(warning).toContain('AeroTech F52T');
  expect(warning).toContain('choose the F52C again');
  expect(preview('cdx1', { ...design, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null,
    measured: { massKg: null, cgM: null }, flightData: {} }).losses).toContain(warning);
});
