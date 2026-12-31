import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { MotorSpec } from '@online-openrocket/engine';
import { findDbMotor, flownMotorLabel, isAvailable, namedDelayChoices, getCatalogue, matchDbMotor, MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay, type MotorDbEntry } from './motorDb.js';
import { delayOptions, delayPolicy, policyDelayOptions } from './motorDelayPolicy.js';
import { MOTOR_MATCH_POLICY as P } from './motorMatchPolicy.js';
import { importOrk, type OrkMotorRef } from './orkFile.js';
import { importRkt } from './rocksimFile.js';
import { parseCdx1Engine } from './rasaeroFile.js';
import { AEROTECH_PURCHASE_NAME_MODELS, LEGACY_AEROTECH_DELAY_POLICY } from '../../scripts/aerotech-delay-policy.mjs';
import { setXmlParser, currentXmlParser } from './xmlParse.js';
import { jsXmlParser } from './xmlParseJs.js';
import { labelMotor, listedCustomDmsMotor } from './motorLabels.testSupport.js';
import {
  baseDesignation, stripDelay, loadCatalogueMotor, matchImportedMotor, mountMotorFromDb, refToExportMotor,
  withMountCount, resolveDbRow,
} from './motorMatch.js';
import { exToMotorSpec, parseEng, type ExMotor } from './exMotors.js';
import { toOrkMotor } from './orkExportMotors.js';
import { savedConfigLabel } from '../model/design.js';
import { bundledSimFiles, NoPublishedCurveError } from './thrustcurve.js';
import { INITIAL_UNITS, IMPERIAL_UNITS, noticeQuantity } from '../prefs/units.js';
import { MOTOR_PICKER_LABEL } from '../components/MotorPicker.js';

/** A .ork <motor> block as the importer hands it over. SI: metres, seconds. */
const ref = (over: Partial<OrkMotorRef> = {}): OrkMotorRef => ({
  designation: 'C6',
  manufacturer: 'Estes',
  diameter: 0.018,
  length: 0.07,
  delay: 5,
  ...over,
});

it.each([
  ['Müller', 'Möller', false],
  ['कल', 'काल', false],
  ['Ракета', 'Ракета', true],
  // No alias, code or prefix for the user's own curves: another name is another maker.
  ['Estes Industries', 'Estes', false],
  ['CTI', 'Cesaroni', false],
  ['Alpha Hybrids', 'Alpha Rocketry', false],
  ['Home', 'home', true],
  ['AT/RCS', 'AT RCS', true],
  ['Mu\u0308ller', 'Müller', true],
])('V257-3 compares EX makers %s and %s through library matches', async (fileMaker, libraryMaker, matches) => {
  const [ex] = parseEng(`X99 29 100 6 0.01 0.024 ${libraryMaker}\n0 0\n0.5 12\n1 0`);
  const source = ref({ manufacturer: fileMaker, designation: 'X99', diameter: 0.029, length: 0.1 });
  const result = await matchImportedMotor(source, { catalogue: [], exMotors: [ex!] });
  expect(result.motor?.meta.exMotorId).toBe(matches ? ex!.motorId : undefined);
});

it('V257-3 prefers the maker spelling of the file, as v0.257 did, over another spelling of it', async () => {
  const library = ['AT/RCS', 'AT RCS'].map((maker, i) => ({ ...parseEng(`X99 29 100 6 0.01 0.024 X\n0 0\n0.5 ${12 + i}\n1 0`)[0]!, realManufacturer: maker, motorId: `ex:x99-${i}` }));
  const open = (manufacturer: string) => matchImportedMotor(ref({ manufacturer, designation: 'X99', diameter: 0.029, length: 0.1 }), { catalogue: [], exMotors: library });
  expect((await open('at/rcs')).motor?.meta.exMotorId).toBe('ex:x99-0');
  expect((await open('AT RCS')).motor?.meta.exMotorId).toBe('ex:x99-1');
  expect((await open('AT-RCS')).motor).toBeUndefined(); // both fit equally: the app asks
});

it('V257-3 retains the design’s 12 mm exit on the matching embedded Ракета motor', async () => {
  const [ex] = parseEng('X99 29 100 6 0.01 0.024 Ракета\n0 0\n0.5 12\n1 0');
  const source = ref({ manufacturer: 'Ракета', designation: 'X99', diameter: 0.029, length: 0.1,
    exMotorId: ex!.motorId, exDefinition: ex, statedNozzleExitM: 0.012 });
  const result = await matchImportedMotor(source, { catalogue: [], exMotors: [] });
  expect(result.motor?.meta.statedNozzleExitM).toBe(0.012);
});

const dbEntry = (over: Partial<MotorDbEntry> = {}): MotorDbEntry => ({
  motorId: 'x', manufacturerAbbrev: 'Estes', designation: 'C6', commonName: 'C6',
  impulseClass: 'C', diameter: 18, length: 70, type: 'SU',
  avgThrustN: 4.7, maxThrustN: 14.1, totImpulseNs: 8.82, burnTimeS: 1.86,
  totalWeightG: 25.5, propWeightG: 12.5, delays: '3,5,7', availability: 'regular',
  ...over,
});

it('matches a RASAero purchase name to the LMS kit and keeps its 4 s delay', () => {
  const kit = { ...labelMotor('G77R/L', 'AeroTech'), commonName: 'G77', length: 124, diameter: 29, propInfo: 'Redline' };
  const rms = { ...labelMotor('G77R', 'AeroTech'), commonName: 'G77', length: 150, diameter: 29, propInfo: 'Redline',
    type: 'reload' as const, delays: '4,6,8,10' };
  const catalogue = [rms, kit];
  const parsed = parseCdx1Engine('G77-4R/L  (AT)', catalogue)!;
  expect(parsed).toEqual({ designation: 'G77R/L', manufacturer: 'AT', delay: 4, explicitDelay: 4 });
  expect(resolveDbRow(ref({ ...parsed, diameter: 0, length: 0 }), { catalogue }).dbMatch).toBe(kit);
});

it('round-trips the shipped catalogue purchase spellings through name-based imports', () => {
  const previous = currentXmlParser();
  setXmlParser(jsXmlParser);
  onTestFinished(() => setXmlParser(previous));
  const rows = MOTOR_DB.filter(m => m.manufacturerAbbrev === 'AeroTech');
  const entries = rows.flatMap(row => namedDelayChoices(row, MOTOR_DB).filter(({ label }) =>
    AEROTECH_PURCHASE_NAME_MODELS.has(row.designation)
    || Object.hasOwn(LEGACY_AEROTECH_DELAY_POLICY, row.designation) && /-(?:\d+|P)[A-Z]+(?:\/L)?(?: \([^)]*\))?$/i.test(label))
    .map(choice => ({ row, ...choice })));
  expect(entries.length).toBeGreaterThanOrEqual(20);
  for (const { row, delay, label } of entries) {
    const cdx = parseCdx1Engine(`${label}  (AT)`)!;
    expect(cdx.delay, label).toBe(delay);
    expect(findDbMotor(cdx.designation, undefined, MOTOR_DB, cdx.manufacturer)?.designation, label).toBe(row.designation);
    const ork = importOrk(`<openrocket version="1.10"><rocket><subcomponents><stage><subcomponents>
      <bodytube><motormount><motor configid="one"><manufacturer>AeroTech</manufacturer><designation>${label}</designation>
      <diameter>${row.diameter / 1000}</diameter><length>${row.length / 1000}</length><delay>${delay}</delay></motor>
      </motormount></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`);
    const orkRef = Object.values(ork.motors)[0]!;
    expect(orkRef.delay, label).toBe(delay);
    expect(resolveDbRow(orkRef, { catalogue: MOTOR_DB }).dbMatch?.designation, label).toBe(row.designation);
    const rkt = importRkt(`<RockSimDocument><DesignInformation><RocketDesign><StageCount>1</StageCount>
      <Stage3Parts><BodyTube><OD>${row.diameter + 2}</OD><ID>${row.diameter}</ID><Len>${row.length}</Len>
      <IsMotorMount>1</IsMotorMount><SerialNo>7</SerialNo></BodyTube></Stage3Parts>
      <SimulationResultsList><SimulationResults><Stage3Engines><EngineSet><EngineCode>${label}</EngineCode>
      <EngineMfg>AeroTech</EngineMfg><MountSerialNo>7</MountSerialNo><EjectionDelay>${delay === Infinity ? -2 : delay}</EjectionDelay>
      </EngineSet></Stage3Engines></SimulationResults></SimulationResultsList></RocketDesign></DesignInformation></RockSimDocument>`);
    const rktRef = Object.values(rkt.motors)[0]!;
    expect(rktRef.delay, label).toBe(delay);
    expect(resolveDbRow(rktRef, { catalogue: MOTOR_DB }).dbMatch?.designation, label).toBe(row.designation);
    // A RASP header's designation is one token. Use the raw catalogue identity
    // when the UI adds a separate disambiguation qualifier to the maker name.
    const engName = /\s/.test(label) ? row.designation : label;
    const [eng] = parseEng(`${engName} ${row.diameter} ${row.length} ${delay === Infinity ? 'P' : delay} 0.01 0.03 AeroTech\n0 0\n0.2 20\n1 0`);
    expect(findDbMotor(eng!.designation, eng!.diameter, MOTOR_DB, eng!.realManufacturer)?.designation, label).toBe(row.designation);
    expect(delayOptions(eng!), label).toEqual([delay]);
  }
});

it.each([
  ['F25-6W', 'F25W', 6], ['F23-7FJ', 'F23FJ', 7], ['HP-G75-4M', 'HP-G75M', 4],
  ['E15-PW', 'E15W', Infinity], ['F52-8C', 'F52C', 8], ['F67-9C', 'F67C', 9],
])('Dec21:S1e-g2 reads the AeroTech purchase spelling %s', (name, designation, delay) => {
  const row = { ...labelMotor(designation, 'AeroTech'), commonName: designation.replace(/[A-Z]+$/, ''), delays: '4,6,7,8,9' };
  const otherPropellant = designation === 'F52C' ? 'F52T' : designation === 'F67C' ? 'F67W' : undefined;
  const catalogue = otherPropellant
    ? [{ ...row, designation: otherPropellant, motorId: otherPropellant, totImpulseNs: 60 }, row] : [row];
  expect(parseCdx1Engine(`${name}  (AT)`, catalogue)).toMatchObject({ designation, delay });
  expect(parseCdx1Engine(`${name} (AT)`, catalogue)).toMatchObject({ designation, delay });
  expect(parseCdx1Engine(`${name}  (AT)`, catalogue, true)?.delay).toBeUndefined();
  expect(parseCdx1Engine(`${name} (AT)`, catalogue, true)).toBeNull();
  expect(matchDbMotor(name, undefined, catalogue, 'AeroTech')).toMatchObject({ motor: row, rivals: [] });
});

it('Dec21:S1e-g2 still requires a verified purchase name for the compact RASAero form', () => {
  const row = labelMotor('F25W', 'AeroTech');
  expect(parseCdx1Engine('F25W (AT)', [row])).toBeNull();
  expect(parseCdx1Engine('F25-8W (AT)', [row])).toBeNull();
});

it.each([['burn time', { burnTimeS: 2.5 }], ['average thrust', { avgThrustN: 250 }]] as const)(
  'Dec21:S1e-b2 discloses a bare match differing only in %s', async (_field, difference) => {
    const current = dbEntry({ manufacturerAbbrev: 'Acme', designation: 'J350W', commonName: 'J350',
      diameter: 38, avgThrustN: 200, burnTimeS: 2, delays: '6' });
    const old = { ...current, motorId: 'old', designation: 'J350W-OLD', availability: 'OOP', ...difference };
    const catalogue = [current, old];
    const file = ref({ designation: 'J350', manufacturer: 'Acme', diameter: 0.038, length: 0, delay: 6 });
    const result = await matchImportedMotor(file, { catalogue, fetchSpec: async (m, delay) => spec(m.designation, delay) });
    expect(result.motor?.spec.designation).toBe(current.designation);
    expect(result.openNote).toMatch(/Another motor matches.*J350W-OLD/);
    const exact = resolveDbRow({ ...file, designation: old.designation }, { catalogue });
    expect(exact.dbMatch).toBe(old);
    expect(exact.how?.rivals).toEqual([]);
  });

it('Dec21:S1e-g2 discloses the single-use plugged name without changing the reload match', async () => {
  const reload = { ...labelMotor('K1050W', 'AeroTech'), type: 'reload' as const, diameter: 54, delays: '10,12' };
  const single = { ...labelMotor('K1050W-SU', 'AeroTech'), diameter: 54, delays: 'P' };
  const catalogue = [reload, single];
  const name = flownMotorLabel(single, Infinity, catalogue)!;
  expect(name).toBe('K1050W-P');
  const deps = { catalogue, fetchSpec: async (m: MotorDbEntry, delay: number) => spec(m.designation, delay) };
  const file = ref({ designation: name, manufacturer: 'AT', diameter: 0, length: 0, delay: Infinity });
  const result = await matchImportedMotor(file, deps);
  expect(result.motor?.spec.designation).toBe(reload.designation);
  expect(result.openNote).toMatch(/Another motor matches.*K1050W-SU/);
  // A RASAero name has lost the difference between -P and the reload's own -PS: no guess there.
  for (const suffix of ['-P', '-PS']) {
    const cdx = parseCdx1Engine('K1050W' + suffix + '  (AT)', catalogue)!;
    const imported = await matchImportedMotor({ ...file, designation: cdx.designation,
      matchContext: { source: 'rasaero', explicitDelay: cdx.explicitDelay } }, deps);
    expect(imported.motor?.spec.designation).toBe(reload.designation);
    expect(imported.openNote).toBeUndefined();
  }
  expect((await matchImportedMotor({ ...file, designation: reload.designation }, deps)).openNote).toBeUndefined();
});

it('Dec21:S1e-g3 records the listed out-of-range delay on the imported motor', async () => {
  const row = listedCustomDmsMotor;
  const fetchSpec = async (m: MotorDbEntry, delay: number) => spec(m.designation, delay);
  const file = ref({ designation: row.designation, manufacturer: row.manufacturerAbbrev, diameter: row.diameter / 1000, length: 0 });
  const result = await matchImportedMotor(file, { catalogue: [row], fetchSpec });
  expect(result.motor?.spec.ejectionDelay).toBe(file.delay);
  expect(result.motor?.label).toContain('Custom (simulation)');
  expect(result.motor?.fileCustomDelay).toBe(5);
  expect((await matchImportedMotor({ ...file, delay: 7 }, { catalogue: [row], fetchSpec })).motor?.fileCustomDelay).toBeUndefined();
});

it.each([false, true])('resolves every current Q-Jet purchase spelling (legacy defaults: %s)', legacyRktDefaults => {
  const propellants = new Map([['Black Max', 'FJ'], ['White Lightning', 'W'], ['Fast White Lightning', 'W']]);
  const rows = MOTOR_DB.filter(m => m.manufacturerAbbrev === 'Quest' && isAvailable(m)
    && delayPolicy(m).kind === 'fixed' && propellants.has(m.propInfo ?? ''));
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    const delays = policyDelayOptions(row);
    expect(delays.length, row.designation).toBeGreaterThan(0);
    for (const delay of delays) {
      const suffix = propellants.get(row.propInfo ?? '')!;
      const stem = row.designation.endsWith(suffix) ? row.designation.slice(0, -suffix.length) : row.designation;
      const label = `${stem}-${delay}${suffix}`;
      expect(flownMotorLabel(row, delay, MOTOR_DB), row.designation).toBe(label);
      for (const diameter of [row.diameter, undefined]) {
        for (const maker of ['Quest', undefined]) {
          const match = matchDbMotor(label, diameter, MOTOR_DB, maker, undefined, undefined, undefined, { legacyRktDefaults });
          const context = `${label} (${diameter ?? 'no diameter'}, ${maker ?? 'no maker'})`;
          expect(match?.motor, context).toBe(row);
          expect(match?.tier, context).toBe(0);
        }
      }
      expect(parseCdx1Engine(`${label}  (Quest)`, MOTOR_DB, legacyRktDefaults), label).toEqual({
        manufacturer: 'Quest', designation: row.designation, delay, explicitDelay: delay,
      });
    }
  }
});

it.each(['K700', 'K700-P', 'K700-10', 'K700P', 'K700-P-14', 'K700-14P'])('discloses both AMW K700 propellants while keeping the existing %s pick', async designation => {
  const rows = getCatalogue().filter(m => m.manufacturerAbbrev === 'AMW' && m.commonName === 'K700');
  expect(rows.length).toBeGreaterThan(1);
  const picked = findDbMotor(designation, undefined, undefined, 'AMW')!;
  const result = await matchImportedMotor(ref({ designation, manufacturer: 'AMW', diameter: 0, length: 0 }), {
    fetchSpec: async m => ({ designation: m.designation, diameter: m.diameter / 1000, length: m.length / 1000,
      cgX: m.length / 2000, ejectionDelay: 5, times: [0, 1], thrusts: [0, 1], masses: [1, 0.5] }),
  });
  expect(result.motor?.meta.motorId).toBe(picked.motorId);
  expect(result.openNote).toContain('bare AMW K700');
  expect(result.openNote).toContain('Black Bear');
  expect(result.openNote).toContain('Blue Baboon');
});

it('puts the mount count after the real closing quote when a file name contains one', async () => {
  const result = await matchImportedMotor(ref({ designation: 'F32” (3 mounts)X' }), { findDb: () => null });
  expect(withMountCount(result.note, 2)).toContain('Motor “F32[U+201D] (3 mounts)X” (2 mounts)');
});

const spec = (designation: string, ejectionDelay: number): MotorSpec => ({
  designation, diameter: 0.018, length: 0.07,
  times: [0, 1], thrusts: [0, 0], masses: [0.02, 0.01], cgX: 0.035, ejectionDelay,
});

it.each([
  ['5', '10', true, 5, 10, false],
  ['', '10', true, 0, 10, false],
  ['5', '', true, 5, 0, true],
  ['5', '10', false, 5, 5, false],
] as const)('S7a-b2 resolves RockSim every-delay against a refreshed row (%j to %j, every %s)',
  async (before, after, every, parsedDelay, expected, auto) => {
    const row = MOTOR_DB.find(m => m.type === 'SU' && /^[A-Z]\d+$/.test(m.designation)
      && delayPolicy(m).kind === 'unknown')!;
    const install = (delays: string) => setCatalogueOverlay({
      baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length,
      added: [], changed: [{ motorId: row.motorId, before: row, after: { ...row, delays }, fields: ['delays'] }],
      removed: [], rejected: [],
    });
    install(before);
    const fetchSpec = vi.fn(async (motor: MotorDbEntry, delay: number) => {
      if (fetchSpec.mock.calls.length === 1) install(after);
      return spec(motor.designation, delay);
    });
    try {
      const result = await matchImportedMotor(ref({ designation: row.designation, manufacturer: row.manufacturerAbbrev,
        diameter: 0, length: 0, delay: parsedDelay, ...(every ? { rktEveryDelay: true } : {}),
        ...(every && !before ? { autoDelay: true } : {}) }), { fetchSpec, exMotors: [] });
      expect(fetchSpec).toHaveBeenCalledTimes(2);
      expect(result.motor?.spec.ejectionDelay).toBe(expected);
      expect(result.motor?.meta.autoDelay === true).toBe(auto);
    } finally { setCatalogueOverlay(null); }
  });

describe('in-production motor notice (A30-11)', () => {
  const old = dbEntry({ motorId: 'old', manufacturerAbbrev: 'AeroTech', designation: 'C6W',
    length: 100, totalWeightG: 200, propInfo: 'White Lightning', availability: 'OOP' });
  const current = { ...old, motorId: 'current', designation: 'HP-C6W', length: 80, availability: 'regular' };
  const file = ref({ designation: old.designation, manufacturer: old.manufacturerAbbrev, length: old.length / 1000 });
  const fetchSpec = async (m: MotorDbEntry, delay: number) => spec(m.designation, delay);

  it('finds a shipped OOP/current pair at runtime and keeps the digest-owned original', async () => {
    const a = MOTOR_DB.find(m => m.availability === 'OOP' && [resolveDbRow(ref({ designation: m.designation,
      manufacturer: m.manufacturerAbbrev, diameter: m.diameter / 1000, length: m.length / 1000 }),
    { catalogue: MOTOR_DB }).how].filter(how => how?.motor.motorId === m.motorId)[0]?.productionAlternatives?.length)!;
    expect(a).toBeDefined();
    const input = ref({ designation: a.designation, manufacturer: a.manufacturerAbbrev,
      diameter: a.diameter / 1000, length: a.length / 1000, digest: 'owned' });
    const b = resolveDbRow(input, { catalogue: MOTOR_DB }, [a.motorId]).how!.productionAlternatives![0]!;
    const result = await matchImportedMotor(input, {
      catalogue: MOTOR_DB, fetchSpec, digestOwners: async () => [a.motorId],
    });
    expect(result.motor?.meta.motorId).toBe(a.motorId);
    expect(result.openNote).toContain(`also makes the in-production ${b.designation}`);
    if (Number.isFinite(a.length) && a.length > 0 && Number.isFinite(b.length) && b.length > 0
        && Math.abs(a.length - b.length) > 5) {
      expect(result.openNote).toContain(noticeQuantity('motorDimensions', b.length / 1000, INITIAL_UNITS, { parenthesized: true }));
    }
    expect(result.motor?.openNote).toBe(result.openNote);
  });

  it.each([INITIAL_UNITS, IMPERIAL_UNITS])('formats dimensions and the length difference in the chosen units: %j', async units => {
    const result = await matchImportedMotor(file, { catalogue: [old, current], fetchSpec, units });
    expect(result.motor?.meta.motorId).toBe(old.motorId);
    expect(result.openNote).toContain(`${noticeQuantity('motorDimensions', 0.08, units, { parenthesized: true })}, ${noticeQuantity('motorDimensions', 0.02, units, { parenthesized: true })} shorter`);
    expect(result.openNote).toContain(`pick it via “${MOTOR_PICKER_LABEL}” if that is the motor you fly`);
    expect(result.openNote).not.toContain('Browse motor database');
    const massive = await matchImportedMotor(file, { catalogue: [old, { ...current, totalWeightG: 220 }], fetchSpec, units });
    expect(massive.openNote).toContain(`${noticeQuantity('mass', 0.02, units, { parenthesized: true })} more total mass`);
  });

  it.each(['production', 'length'] as const)('disambiguates the loaded row against a named %s alternative', async kind => {
    const { unconfirmedMatchNote } = await import('./motorMatch.js');
    const loaded = { ...old, designation: 'HP-C6W' };
    const alternative = { ...current, designation: 'C6W' };
    const note = unconfirmedMatchNote({ ...file, designation: loaded.designation,
      length: kind === 'length' ? alternative.length / 1000 : loaded.length / 1000 }, loaded, {
      motor: loaded, tier: 0, rivals: [],
      ...(kind === 'production' ? { productionAlternatives: [alternative] } : { lengthAlternatives: [alternative] }),
    });
    expect(note).toContain('loaded as AeroTech HP-C6W (');
    expect(note).toContain(kind === 'production' ? 'also makes the in-production C6W (' : 'which fits C6W rather than the loaded HP-C6W');
  });

  it.each([false, true])('finds current versions outside the relaxed retry length filter (digest-owned: %s)', async owned => {
    const input = { ...file, diameter: 0.020, ...(owned ? { digest: 'owned' } : {}) };
    const result = await matchImportedMotor(input, { catalogue: [old, current], fetchSpec,
      digestOwners: async () => owned ? [old.motorId] : [] });
    expect(result.motor?.meta.motorId).toBe(old.motorId);
    expect(result.openNote).toContain('The file gives a motor diameter');
    expect(result.openNote).toContain('also makes the in-production HP-C6W');
    expect(result.openNote?.match(/[Dd]ifferent motors? can change thrust, mass and flight results\./g)).toHaveLength(1);
  });

  it.each([
    { length: 105, totalWeightG: 190, delays: '7,3,5', absent: ['longer', 'total mass', 'delays offered'] },
    { length: 105.001, totalWeightG: 189.999, delays: '3,7', present: ['longer', 'less total mass', 'delays offered: 3,7'] },
    { totalWeightG: 211, present: ['more total mass'] },
    { totalWeightG: 0, length: NaN, delays: undefined, absent: ['total mass', 'shorter', 'delays offered'] },
  ])('reports only meaningful differences: %j', async ({ absent = [], present = [], ...over }) => {
    const result = await matchImportedMotor(file, { catalogue: [old, { ...current, length: old.length, ...over }], fetchSpec });
    expect(result.openNote).toContain('in-production');
    for (const text of absent) expect(result.openNote).not.toContain(text);
    for (const text of present) expect(result.openNote).toContain(text);
  });

  it.each([1, 1.001])('uses both the 1 g and 5 percent mass thresholds: %s', async delta => {
    const small = { ...old, totalWeightG: 10 };
    const result = await matchImportedMotor(file, { catalogue: [small, { ...current, totalWeightG: 10 - delta }], fetchSpec });
    expect(result.openNote?.includes('less total mass')).toBe(delta > 1);
  });

  it.each([
    { availability: 'OOP' }, { manufacturerAbbrev: 'Other' }, { commonName: 'C7', designation: 'HP-C7W' },
    { designation: 'HP-C6T' }, { diameter: 29 }, { type: 'hybrid' }, { propInfo: 'Blue Thunder' },
  ])('does not offer a different motor as the current version: %j', async over => {
    const result = await matchImportedMotor(file, { catalogue: [old, { ...current, ...over }], fetchSpec });
    expect(result.motor?.meta.motorId).toBe(old.motorId);
    expect(result.openNote).toBeUndefined();
  });

  it('does not add the notice to an in-production load', async () => {
    const catalogue = [old, current, { ...current, motorId: 'occasional', designation: 'C6W-7', availability: 'occasional' }];
    const input = { ...file, designation: current.designation };
    expect(resolveDbRow(input, { catalogue }).how?.productionAlternatives).toBeUndefined();
    const result = await matchImportedMotor(input, { catalogue, fetchSpec });
    expect(result.motor?.meta.motorId).toBe(current.motorId);
    expect(result.openNote).toBeUndefined();
  });

  it.each([2, 3, 4])('bounds multiple candidates and escapes catalogue text: %s', async count => {
    const maker = 'AeroTech\n<maker>';
    const catalogue = [{ ...old, manufacturerAbbrev: maker }, ...Array.from({ length: count }, (_, i) => ({
      ...current, motorId: `new-${i}`, manufacturerAbbrev: maker, designation: `HP-C6W-${i + 1}\n`, delays: '3,7\n<delay>',
    }))];
    const result = await matchImportedMotor({ ...file, manufacturer: maker }, { catalogue, fetchSpec });
    expect(result.openNote).toContain('HP-C6W-1');
    expect(result.openNote).toContain('HP-C6W-2');
    if (count > 2) expect(result.openNote).toContain(`and ${count - 2} other${count === 3 ? '' : 's'};`);
    expect(result.openNote).not.toContain('and 1 others');
    expect(result.openNote).toContain(`pick one via “${MOTOR_PICKER_LABEL}” if that is the motor you fly`);
    expect(result.openNote).not.toContain('HP-C6W-3');
    expect(result.openNote).not.toContain('\n<maker>');
    expect(result.openNote).not.toContain('\n<delay>');
    expect(result.openNote).not.toContain('\n');
  });

  it.each([0.08, 0.1])('names a production alternative once with one consequence at file length %s', async length => {
    const input = { ...file, length, ...(length === 0.1 ? { designation: 'C6', manufacturer: '' } : {}) };
    const result = await matchImportedMotor(input, { catalogue: [old, current], fetchSpec });
    expect(result.motor?.meta.motorId).toBe(old.motorId);
    expect(result.openNote?.match(/HP-C6W/g)).toHaveLength(1);
    expect(result.openNote?.match(/Different motors can change thrust, mass and flight results\./g)).toHaveLength(1);
    expect(result.openNote).toContain('Check it is the motor you fly');
  });

  it.each(['other', 'unread', 'oopGuess', 'rival', 'reason', 'length', 'none'])('retains a general remedy with another warning: %s', async warning => {
    const { unconfirmedMatchNote } = await import('./motorMatch.js');
    const input = { ...file, ...(warning === 'other' ? { manufacturer: 'Other' } : {}),
      ...(warning === 'oopGuess' ? { manufacturer: '' } : {}), ...(warning === 'length' ? { length: 0.08 } : {}) };
    const note = unconfirmedMatchNote(input, old, { motor: old, tier: warning === 'unread' ? 4 : 2,
      rivals: warning === 'rival' ? [{ ...current, motorId: 'rival', designation: 'C6T' }] : [],
      ...(warning === 'reason' ? { reason: 'Check the recorded identity.' } : {}),
      ...(warning === 'length' ? { lengthAlternatives: [{ ...current, motorId: 'length', designation: 'C6V' }] } : {}),
      productionAlternatives: [current] });
    expect(note?.includes('Check it is the motor you fly')).toBe(warning !== 'none');
    expect(note?.match(/Different motors can change thrust, mass and flight results\./g)).toHaveLength(1);
  });

  it('preserves catalogue text when deduplicating consequence sentences', async () => {
    const { unconfirmedMatchNote } = await import('./motorMatch.js');
    const designation = 'HP-C6W Different motors can change thrust, mass and flight results.';
    const note = unconfirmedMatchNote(file, old, { motor: old, tier: 0, rivals: [],
      productionAlternatives: [{ ...current, designation }] });
    expect(note).toContain(`in-production ${designation} (`);
  });

  it('keeps a production alternative only counted rather than named by the length note', async () => {
    const { unconfirmedMatchNote } = await import('./motorMatch.js');
    const note = unconfirmedMatchNote({ ...file, length: 0.08 }, old, { motor: old, tier: 0, rivals: [],
      lengthAlternatives: [{ ...current, motorId: 'a', designation: 'C6A' },
        { ...current, motorId: 'b', designation: 'C6B' }, current], productionAlternatives: [current] });
    expect(note).toContain('which fits C6A; C6B; and 1 other');
    expect(note).toContain(`also makes the in-production ${current.designation}`);
  });

  it.each([0.03, 0.03001])('names total impulse only beyond a 3 percent difference: %s', async difference => {
    const result = await matchImportedMotor(file, { catalogue: [{ ...old, totImpulseNs: 100 },
      { ...current, totImpulseNs: 100 * (1 - difference) }], fetchSpec });
    expect(result.openNote?.includes('less total impulse')).toBe(difference > 0.03);
  });

});

describe('same-impulse motor rivals (A30-4)', () => {
  const first = dbEntry({ motorId: 'first', designation: 'C6W', manufacturerAbbrev: 'AeroTech',
    length: 100, propWeightG: 100, totalWeightG: 200, propInfo: 'White Lightning' });
  const other = { ...first, motorId: 'other', designation: 'C6T' };
  const file = ref({ manufacturer: 'AeroTech', length: 0 });
  const fetchSpec = async (m: MotorDbEntry, delay: number) => spec(m.designation, delay);

  it.each([
    { length: 106 }, { propWeightG: 94 }, { totalWeightG: 189 },
    { propInfo: 'Blue Thunder' }, { type: 'reload' },
  ])('discloses an equal-impulse alternative differing in %j without changing the pick', async difference => {
    const alternative = { ...other, ...difference };
    const catalogue = [first, alternative];
    const resolved = resolveDbRow(file, { catalogue });
    expect(resolved.dbMatch?.motorId).toBe(first.motorId);
    expect(resolved.how?.rivals).toEqual([alternative]);
    const result = await matchImportedMotor(file, { catalogue, fetchSpec });
    expect(result.motor?.meta.motorId).toBe(first.motorId);
    expect(result.openNote).toContain('Another motor matches');
    expect(result.openNote).toContain(alternative.designation);
    expect(result.openNote).toContain('Different motors can change thrust, mass and flight results.');
    expect(result.motor?.openNote).toBe(result.openNote);
  });

  it.each([
    { length: 105 }, { propWeightG: 95 }, { totalWeightG: 190 },
    { propInfo: ' white-lightning ', type: 'su' },
    { length: 0, propWeightG: 0, totalWeightG: 0, propInfo: undefined, type: '' },
    { length: NaN, propWeightG: NaN, totalWeightG: NaN },
  ])('does not turn rounding, spelling or absent measurements into rivals: %j', difference => {
    expect(resolveDbRow(file, { catalogue: [first, { ...other, ...difference }] }).how?.rivals).toEqual([]);
  });

  it.each([
    { length: 105.0001 }, { propWeightG: 94.9999 }, { totalWeightG: 189.9999 },
  ])('includes differences just beyond the material boundary: %j', difference => {
    const alternative = { ...other, ...difference };
    expect(resolveDbRow(file, { catalogue: [first, alternative] }).how?.rivals).toEqual([alternative]);
  });

  it.each([1, 1.0001])('uses a 1 g rounding floor for small published masses: %s g', delta => {
    for (const field of ['propWeightG', 'totalWeightG'] as const) {
      const a = { ...first, [field]: 10 };
      const b = { ...other, [field]: 10 - delta };
      expect(resolveDbRow(file, { catalogue: [a, b] }).how?.rivals).toEqual(delta > 1 ? [b] : []);
    }
  });

  it('keeps a unique digest authoritative over materially different rivals', async () => {
    const alternative = { ...other, length: 130, propInfo: 'Blue Thunder' };
    const result = await matchImportedMotor({ ...file, digest: 'synthetic' }, {
      catalogue: [first, alternative], fetchSpec, digestOwners: async () => [alternative.motorId],
    });
    expect(result.motor?.meta.motorId).toBe(alternative.motorId);
    expect(result.openNote).toBeUndefined();
  });
});

describe('file motor length preference (A30-4 round 2)', () => {
  const first = dbEntry({ motorId: 'long', designation: 'C6W', length: 100 });
  const short = dbEntry({ motorId: 'short', designation: 'C6T', length: 70 });
  const catalogue = [first, short];
  const file = ref({ length: 0.07 });
  const fetchSpec = async (m: MotorDbEntry, delay: number) => spec(m.designation, delay);

  it.each([65, 70, 75])('uses a unique length match at %s mm without listing the excluded row', async lengthMm => {
    const input = { ...file, length: lengthMm / 1000 };
    const resolved = resolveDbRow(input, { catalogue });
    expect(resolved.dbMatch?.motorId).toBe(short.motorId);
    expect(resolved.how?.rivals).toEqual([]);
    const result = await matchImportedMotor(input, { catalogue, fetchSpec });
    expect(result.motor?.meta.motorId).toBe(short.motorId);
    expect(result.openNote).toContain("file's motor length");
    expect(result.openNote).toContain('Different motors can change thrust, mass and flight results.');
    expect(result.openNote).not.toContain('Check the motor you intend to fly.');
    expect(result.openNote?.match(/Check it is the motor you fly/g)).toHaveLength(1);
    expect(result.openNote).not.toContain('C6W');
    expect(result.openNote).not.toContain('The file gives this motor as');
  });

  it('never overrides the unique digest owner with length', async () => {
    const result = await matchImportedMotor({ ...file, digest: 'synthetic' }, {
      catalogue, fetchSpec, digestOwners: async () => [first.motorId],
    });
    expect(result.motor?.meta.motorId).toBe(first.motorId);
    expect(result.openNote).toBeUndefined();
  });

  it.each([
    { length: 0.095, shown: false }, { length: 0.105, shown: false },
    { length: 0.0949999, shown: true }, { length: 0.1050001, shown: true },
    { length: 0, shown: false }, { length: NaN, shown: false },
    { length: Infinity, shown: false }, { length: -0.1, shown: false },
  ].flatMap(test => [INITIAL_UNITS, IMPERIAL_UNITS].map(units => ({ ...test, units }))))('discloses only usable file lengths more than 5 mm from the loaded row with a fitting candidate: $length', async ({ length, shown, units }) => {
    const alternative = { ...short, delays: '7', length: Number.isFinite(length) && length > 0 ? length * 1000 : 70 };
    const result = await matchImportedMotor(ref({ length, matchContext: { source: 'ork', explicitDelay: 5 } }), {
      catalogue: [first, alternative], fetchSpec, units,
    });
    expect(result.motor?.meta.motorId).toBe(first.motorId);
    expect(result.openNote?.includes('The file gives this motor as') ?? false).toBe(shown);
  });

  it.each([0, NaN, Infinity, -1])('does not report disagreement with a missing catalogue length: %s', async length => {
    const result = await matchImportedMotor(ref({ designation: first.designation, length: 0.1 }), {
      catalogue: [{ ...first, length }, { ...short, length: 100 }], fetchSpec,
    });
    expect(result.motor?.meta.motorId).toBe(first.motorId);
    expect(result.openNote).toBeUndefined();
  });

  it('formats both length values with the selected units and escapes both designations', async () => {
    const row = { ...first, designation: 'C6\u201d\n<forged>' };
    const alternative = { ...short, designation: 'C6T\u201d\n<other>', length: 430, delays: '7' };
    const result = await matchImportedMotor(ref({ length: 0.43, matchContext: { source: 'ork', explicitDelay: 5 } }), {
      catalogue: [row, alternative], fetchSpec, units: IMPERIAL_UNITS,
    });
    expect(result.openNote).toContain(noticeQuantity('motorDimensions', 0.43, IMPERIAL_UNITS));
    expect(result.openNote).toContain(noticeQuantity('motorDimensions', 0.1, IMPERIAL_UNITS));
    expect(result.openNote).toContain('[U+201D]');
    expect(result.openNote).not.toContain('\n<forged>');
    expect(result.openNote).not.toContain('\n<other>');
    expect(result.openNote).toContain('C6T[U+201D]');
  });

  it('names the fitting OOP K700 even when delay ranking prevents length choosing it', async () => {
    const loaded = { ...first, manufacturerAbbrev: 'AMW', commonName: 'K700', designation: '1660K700-P',
      length: 491, delays: '5' };
    const alternative = { ...short, manufacturerAbbrev: 'AMW', commonName: 'K700', designation: 'BB-54-1400',
      length: 430, delays: '10', availability: 'OOP' };
    const input = ref({ designation: 'K700', manufacturer: 'AMW', length: 0.43, matchContext: { source: 'ork', explicitDelay: 5 } });
    const result = await matchImportedMotor(input, { catalogue: [loaded, alternative], fetchSpec });
    expect(result.motor?.meta.motorId).toBe(loaded.motorId);
    expect(resolveDbRow(input, { catalogue: [loaded, alternative] }).how?.rivals).toEqual([]);
    expect(result.openNote).toContain(`The file gives this motor as ${noticeQuantity('motorDimensions', 0.43, INITIAL_UNITS)} long, which fits BB-54-1400 rather than the loaded 1660K700-P (${noticeQuantity('motorDimensions', 0.491, INITIAL_UNITS)}).`);
  });

  it('replaces the bare-K700 policy warning with the length sentence when a considered row fits', async () => {
    const loaded = { ...first, motorId: P.blackBearK700, manufacturerAbbrev: 'AMW', commonName: 'K700', designation: '1660K700-P',
      length: 491, delays: '5' };
    const alternative = { ...short, manufacturerAbbrev: 'AMW', commonName: 'K700', designation: 'BB-54-1400',
      length: 430, delays: '10', availability: 'OOP' };
    const input = ref({ designation: 'K700', manufacturer: 'AMW', length: 0.43, matchContext: { source: 'ork', explicitDelay: 5 } });
    const how = resolveDbRow(input, { catalogue: [loaded, alternative] }).how;
    expect(how?.motor.motorId).toBe(P.blackBearK700);
    expect(how?.lengthAlternatives?.map(m => m.motorId)).toEqual([alternative.motorId]);
    expect(how?.reason ?? '').not.toContain('kept');
    const result = await matchImportedMotor(input, { catalogue: [loaded, alternative], fetchSpec });
    expect(result.openNote).toContain('which fits BB-54-1400');
    expect(result.openNote).not.toContain('the app kept Black Bear');
  });

  it('says nothing about length when no candidate fits the file', async () => {
    const result = await matchImportedMotor(ref({ length: 0.43 }), { catalogue, fetchSpec });
    expect(result.motor?.meta.motorId).toBe(first.motorId);
    expect(result.openNote).not.toContain('The file gives this motor as');
  });

  it.each([
    { manufacturerAbbrev: 'Other' }, { commonName: 'D10', designation: 'D10T' }, { diameter: 30 },
  ])('does not search outside the resolver candidate set: %j', async excluded => {
    const result = await matchImportedMotor(file, { catalogue: [first, { ...short, ...excluded }], fetchSpec });
    expect(result.motor?.meta.motorId).toBe(first.motorId);
    expect(result.openNote).toBeUndefined();
  });

  it('keeps catalogue order when two lengths fit within 5 mm', () => {
    const rows = [{ ...first, length: 75 }, short];
    expect(resolveDbRow(file, { catalogue: rows }).dbMatch?.motorId).toBe(first.motorId);
  });

  it('keeps an outside-window best when two other tied rows fit', () => {
    const resolved = resolveDbRow(file, { catalogue: [first, short, { ...short, motorId: 'third', length: 74 }] });
    expect(resolved.dbMatch?.motorId).toBe(first.motorId);
    expect(resolved.how?.reason).toBeUndefined();
  });

  it.each([2, 3, 4])('names fitting length alternatives with a two-name limit: %s', async count => {
    const alternatives = Array.from({ length: count }, (_, i) => ({ ...short, motorId: `fit-${i}`, designation: `C6T-${i + 1}` }));
    const result = await matchImportedMotor(file, { catalogue: [first, ...alternatives], fetchSpec });
    expect(result.motor?.meta.motorId).toBe(first.motorId);
    expect(result.openNote).toContain('which fits C6T-1; C6T-2');
    expect(result.openNote).toContain(count > 2 ? `and ${count - 2} other${count === 3 ? '' : 's'} rather than` : 'C6T-2 rather than');
    expect(result.openNote?.split('which fits')[1]).not.toContain('C6T-3');
  });

  it.each(['tier', 'named', 'direct'] as const)('searches the full admitted set for length alternatives across %s ranking', async scope => {
    const input = { ...file, manufacturer: scope === 'direct' ? 'Kosdon' : 'AeroTech',
      designation: scope === 'named' ? 'C6-5' : 'C6' };
    const loaded = { ...first, manufacturerAbbrev: input.manufacturer,
      designation: scope === 'tier' ? 'HP-C6' : scope === 'named' ? 'C6' : 'C6W' };
    const fitting = { ...short, manufacturerAbbrev: scope === 'direct' ? 'KBA' : 'AeroTech' };
    const result = await matchImportedMotor(input, { catalogue: [loaded, fitting], fetchSpec });
    expect(result.motor?.meta.motorId).toBe(loaded.motorId);
    expect(result.openNote).toContain(`which fits ${fitting.designation} rather than`);
  });

  it('does not override tier alone', () => {
    const resolved = resolveDbRow({ ...file, manufacturer: 'AeroTech' }, { catalogue: [
      { ...first, manufacturerAbbrev: 'AeroTech', designation: 'HP-C6' },
      { ...short, manufacturerAbbrev: 'AeroTech' },
    ] });
    expect(resolved.how?.tier).toBe(0);
    expect(resolved.dbMatch?.motorId).toBe(first.motorId);
    expect(resolved.how?.reason).toBeUndefined();
  });

  it('does not override named designation standing alone', () => {
    const resolved = resolveDbRow({ ...file, designation: 'C6-5' }, { catalogue: [
      { ...first, designation: 'C6' }, short,
    ] });
    expect(resolved.how?.tier).toBe(1);
    expect(resolved.dbMatch?.motorId).toBe(first.motorId);
    expect(resolved.how?.reason).toBeUndefined();
  });

  it('does not override direct maker standing alone', () => {
    const resolved = resolveDbRow({ ...file, manufacturer: 'Kosdon' }, { catalogue: [
      { ...first, manufacturerAbbrev: 'Kosdon' }, { ...short, manufacturerAbbrev: 'KBA' },
    ] });
    expect(resolved.how?.tier).toBe(1);
    expect(resolved.dbMatch?.motorId).toBe(first.motorId);
    expect(resolved.how?.reason).toBeUndefined();
  });

  it.each([0, NaN, Infinity, -0.07, 0.0649999, 0.0750001, 0.2])('keeps the existing pick without a usable unique length: %s m', length => {
    expect(resolveDbRow({ ...file, length }, { catalogue }).dbMatch?.motorId).toBe(first.motorId);
  });

  it('does not override exact raw spelling even when its length disagrees', () => {
    // Both are tier 0: HP-C6 displays as C6. Only the raw-spelling key
    // separates them, so a tier-only guard cannot make this test pass.
    const resolved = resolveDbRow({ ...file, manufacturer: 'AeroTech' }, { catalogue: [
      { ...first, designation: 'C6', manufacturerAbbrev: 'AeroTech' },
      { ...short, designation: 'HP-C6', manufacturerAbbrev: 'AeroTech' },
    ] });
    expect(resolved.how?.tier).toBe(0);
    expect(resolved.dbMatch?.motorId).toBe(first.motorId);
  });

  it('prefers the file length over production status', () => {
    expect(resolveDbRow(file, { catalogue: [first, { ...short, availability: 'OOP' }] }).dbMatch?.motorId).toBe(short.motorId);
  });

  it('loads the out-of-production K700 identified by the file at 430 mm', async () => {
    const rows = [
      dbEntry({ motorId: P.blackBearK700, designation: '1660K700-P', commonName: 'K700', manufacturerAbbrev: 'AMW', diameter: 54, length: 491 }),
      dbEntry({ motorId: P.blueBaboonK700, designation: 'BB-54-1400', commonName: 'K700', manufacturerAbbrev: 'AMW', diameter: 54, length: 430, availability: 'OOP' }),
    ];
    const result = await matchImportedMotor(ref({ designation: 'K700', manufacturer: 'AMW', diameter: 0.054, length: 0.430 }), { catalogue: rows, fetchSpec });
    expect(result.motor?.meta.motorId).toBe(P.blueBaboonK700);
    expect(result.openNote).toContain("file's motor length");
    expect(result.openNote).not.toContain('kept');
    expect(result.openNote).not.toContain('does not establish');
  });

  it.each([
    { designation: 'K700', manufacturer: 'AMW', motorId: P.blackBearK700, raw: '1660K700-P' },
    { designation: 'G69', manufacturer: 'Cesaroni', motorId: P.skidmarkG69, raw: '117G69-14A' },
    { designation: 'K700BB', manufacturer: 'AMW', motorId: P.blueBaboonK700, raw: 'BB-54-1400' },
  ])('keeps the $designation policy unless a length sentence replaces it', async ({ designation, manufacturer, motorId, raw }) => {
    const rows = [dbEntry({ motorId, designation: raw, commonName: designation, manufacturerAbbrev: manufacturer, length: 100 })];
    const baseline = resolveDbRow(ref({ designation, manufacturer, length: 0 }), { catalogue: rows }).how?.reason;
    expect(baseline).toContain('kept');
    // No other row can fit the file's length, so no length sentence can replace
    // the warning: it stays whether the length agrees or contradicts the row.
    for (const length of [0, NaN, Infinity, -1, 0.095, 0.1, 0.105, 0.07, 0.0949999, 0.1050001]) {
      const input = ref({ designation, manufacturer, length });
      expect(resolveDbRow(input, { catalogue: rows }).how?.reason).toBe(baseline);
      expect(matchDbMotor(designation, 18, rows, manufacturer, undefined, undefined, undefined,
        { lengthMm: length * 1000 })?.reason).toBe(baseline);
      expect((await matchImportedMotor(input, { catalogue: rows, fetchSpec })).openNote).toContain(baseline!);
    }
  });

  it.each([70, 94.9999, 95, 100, 103, 105, 105.0001])('lists only rivals fitting an agreeing file length: %s mm', length => {
    const alternative = { ...short, length, propInfo: 'different propellant' };
    const got = resolveDbRow(ref({ length: 0.1 }), { catalogue: [{ ...first, propInfo: 'White Lightning' }, alternative] });
    expect(got.dbMatch?.motorId).toBe(first.motorId);
    expect(got.how?.rivals).toEqual(Math.abs(length - 100) <= 5 ? [alternative] : []);
  });

  it.each([0, 0.2])('retains rivals when file length is absent or contradicts the loaded row: %s m', length => {
    expect(resolveDbRow(ref({ length }), { catalogue }).how?.rivals).toEqual([short]);
  });

  it.each([70, 103])('applies the file length to cross-tier J360SK alternatives: %s mm', length => {
    const loaded = dbEntry({ designation: 'J360SK', commonName: 'J360', manufacturerAbbrev: 'Cesaroni', diameter: 54, length: 100 });
    const alternative = { ...loaded, motorId: 'alternative', designation: 'J360', diameter: 38, length };
    const got = resolveDbRow(ref({ designation: 'J360SK', manufacturer: 'Cesaroni', diameter: 0, length: 0.1 }),
      { catalogue: [loaded, alternative] });
    expect(got.dbMatch?.motorId).toBe(loaded.motorId);
    expect(got.how?.rivals).toEqual(length === 103 ? [alternative] : []);
  });

  it('does not override the file maker', () => {
    expect(resolveDbRow(file, { catalogue: [first, { ...short, manufacturerAbbrev: 'AeroTech' }] }).dbMatch?.motorId).toBe(first.motorId);
  });

  it('does not override a matching delay', () => {
    expect(resolveDbRow({ ...file, matchContext: { source: 'ork', explicitDelay: 5 } },
      { catalogue: [first, { ...short, delays: '3,7' }] }).dbMatch?.motorId).toBe(first.motorId);
  });

  it.each([0, NaN])('does not invent a unique fit from a missing catalogue length: %s', length => {
    // A 0 mm row would be the ONLY row within 5 mm of the positive file length.
    const resolved = resolveDbRow({ ...file, length: 0.001 }, { catalogue: [
      first, short, { ...short, motorId: 'missing', length },
    ] });
    expect(resolved.dbMatch?.motorId).toBe(first.motorId);
    expect(resolved.how?.reason).toBeUndefined();
  });

  it.each(['', 'AMW'])('preserves the length reason without a kept policy for K700 maker %s', manufacturer => {
    const rows = [
      dbEntry({ motorId: 'initial', designation: 'K700W', commonName: 'K700', manufacturerAbbrev: 'AeroTech', length: 100 }),
      dbEntry({ motorId: P.blackBearK700, designation: '1660K700-P', commonName: 'K700', manufacturerAbbrev: 'AMW', length: 70 }),
    ];
    if (manufacturer) rows[0] = { ...rows[0]!, manufacturerAbbrev: 'AMW' };
    const resolved = resolveDbRow({ ...file, designation: 'K700', manufacturer }, { catalogue: rows });
    expect(resolved.dbMatch?.motorId).toBe(P.blackBearK700);
    expect(resolved.how?.reason).toContain("file's motor length");
    expect(resolved.how?.reason).not.toContain('kept');
    expect(resolved.how?.reason).not.toContain('bare AMW');
  });

  it.each([
    { designation: 'G69', manufacturer: 'Cesaroni', motorId: P.skidmarkG69, raw: '117G69-14A' },
    { designation: 'K700BB', manufacturer: 'CTI', motorId: P.blueBaboonK700, raw: 'BB-54-1400' },
  ])('preserves the length reason for sibling policy $designation', ({ designation, manufacturer, motorId, raw }) => {
    const rows = [first, short].map((m, i) => ({ ...m, manufacturerAbbrev: manufacturer === 'CTI' ? 'AMW' : manufacturer,
      motorId: i ? motorId : 'initial', designation: i ? raw : `${designation}X`, commonName: designation }));
    const resolved = resolveDbRow({ ...file, designation, manufacturer }, { catalogue: rows });
    expect(resolved.dbMatch?.motorId).toBe(motorId);
    expect(resolved.how?.reason).toContain("file's motor length");
    expect(resolved.how?.reason).not.toContain('kept');
  });

  it('does not claim a makerless unchanged K700 was named as AMW', () => {
    const rows = [dbEntry({ motorId: P.blackBearK700, designation: '1660K700-P', commonName: 'K700', manufacturerAbbrev: 'AMW' })];
    expect(resolveDbRow({ ...file, designation: 'K700', manufacturer: '', length: 0 }, { catalogue: rows }).how?.reason).toBeUndefined();
  });

  it('retains the makerless G80 curve equivalence despite a disagreeing primary length', () => {
    const rows = [
      dbEntry({ motorId: P.estesG80, designation: 'G80', commonName: 'G80', diameter: 29 }),
      dbEntry({ motorId: P.aeroTechG80, designation: 'G80T', commonName: 'G80', diameter: 29, manufacturerAbbrev: 'AeroTech' }),
    ];
    const got = resolveDbRow(ref({ designation: 'G80', manufacturer: '', diameter: 0.029, length: 0.2 }), { catalogue: rows });
    expect(got.how?.curveEquivalent?.motorId).toBe(P.aeroTechG80);
  });

  it('lists no rivals ranked against the original row once the G80 curve equivalent loads', async () => {
    const original = dbEntry({ motorId: P.estesG80, designation: 'G80', commonName: 'G80', diameter: 29, length: 128 });
    const target = { ...original, motorId: P.aeroTechG80, manufacturerAbbrev: 'AeroTech', designation: 'G80T', length: 124 };
    const other = { ...original, motorId: 'roadrunner-g80', manufacturerAbbrev: 'Roadrunner', length: 180, propWeightG: 200 };
    const input = ref({ designation: 'G80', manufacturer: '', diameter: 0.029, delay: 7 });
    expect(resolveDbRow(input, { catalogue: [original, target, other] }).how?.rivals.map(m => m.motorId)).toContain(other.motorId);
    const fetch = vi.fn(async (m: MotorDbEntry, delay: number) => ({ ...spec(m.designation, delay),
      diameter: m.diameter / 1000, length: m.length / 1000 }));
    const result = await matchImportedMotor(input, { catalogue: [original, target, other], fetchSpec: fetch, digestOwners: async () => [] });
    expect(result.motor?.meta.motorId).toBe(target.motorId);
    expect(result.openNote).toContain("Estes' G80 has no published thrust curve");
    expect(result.openNote).not.toContain('Another motor matches');
  });

  it.each([false, true])('names the fitting original G80 after successfully loading its curve equivalent unless a digest establishes it: %s', async digestPicked => {
    const original = dbEntry({ motorId: P.estesG80, designation: 'G80', commonName: 'G80', diameter: 29, length: 128 });
    const target = { ...original, motorId: P.aeroTechG80, manufacturerAbbrev: 'AeroTech', designation: 'G80T', length: 124 };
    const other = { ...original, motorId: 'other-g80', manufacturerAbbrev: 'Roadrunner', designation: 'G80R', length: 132 };
    const input = ref({ designation: 'G80', manufacturer: '', diameter: 0.029, length: 0.132, delay: 7,
      ...(digestPicked ? { digest: 'synthetic' } : {}) });
    const fetch = vi.fn(async (m: MotorDbEntry, delay: number) => ({ ...spec(m.designation, delay),
      diameter: m.diameter / 1000, length: m.length / 1000 }));
    const result = await matchImportedMotor(input, { catalogue: [original, target, other], fetchSpec: fetch,
      digestOwners: async () => digestPicked ? [original.motorId] : [] });
    expect(fetch).toHaveBeenCalledWith(target, 7, input.digest);
    expect(result.motor?.meta.motorId).toBe(target.motorId);
    expect(result.openNote).toContain("Estes' G80 has no published thrust curve");
    if (digestPicked) expect(result.openNote).not.toContain('The file gives this motor as');
    else expect(result.openNote).toContain(`The file gives this motor as ${noticeQuantity('motorDimensions', 0.132, INITIAL_UNITS)} long, which fits G80; G80R rather than the loaded G80T (${noticeQuantity('motorDimensions', 0.124, INITIAL_UNITS)}).`);
  });

  it('retains a complete impulse-prefix identity despite a disagreeing primary length', () => {
    const rows = [
      dbEntry({ motorId: 'exact', manufacturerAbbrev: 'Cesaroni', designation: '217H135-12A', commonName: 'H135', propInfo: 'White', totImpulseNs: 217 }),
      dbEntry({ motorId: 'own', manufacturerAbbrev: 'AeroTech', designation: 'H135W', commonName: 'H135', propInfo: 'White Lightning', totImpulseNs: 217 }),
    ];
    const lookup = (lengthMm?: number) => matchDbMotor('217-H135-WH-12A', 18, rows, 'AeroTech', undefined, undefined, undefined, { lengthMm });
    expect(lookup()?.motor.motorId).toBe('exact');
    expect(lookup(200)?.motor.motorId).toBe('exact');
  });

  it('keeps embedded EX identity ahead of a matching catalogue length', async () => {
    const result = await matchImportedMotor({ ...file, exMotorId: 'ex:missing' }, { catalogue, fetchSpec });
    expect(result.motor).toBeUndefined();
    expect(result.missing).toBe('curve');
    expect(result.note).toContain('re-import the original .eng, .rse or .txt');
  });

  it('does not override an injected explicit choice', async () => {
    const result = await matchImportedMotor(file, { catalogue, findDb: () => first, fetchSpec });
    expect(result.motor?.meta.motorId).toBe(first.motorId);
  });
});

describe('file motor row identity (F6-1 / F6-2)', () => {
  const plain = dbEntry({ motorId: 'plain', designation: 'C6', availability: 'OOP' });
  const display = dbEntry({ motorId: 'display', designation: 'HP-C6', manufacturerAbbrev: 'AeroTech' });
  const pair = [display, { ...plain, manufacturerAbbrev: 'AeroTech' }];
  const file = ref({ manufacturer: 'AeroTech' });
  const fetchSpec = vi.fn(async (m: MotorDbEntry, delay: number) => spec(m.designation, delay));

  it('ranks a raw-exact designation above an available display-only spelling', async () => {
    const result = await matchImportedMotor(file, { catalogue: pair, fetchSpec });
    expect(result.motor?.meta.motorId).toBe(plain.motorId);
    expect(result.openNote).toBeUndefined();
    expect(resolveDbRow(file, { catalogue: pair }).dbMatch?.motorId).toBe(plain.motorId);
  });

  it.each(['display first', 'raw first'])('excludes a display-only row with different impulse from raw-exact rivals: %s', async order => {
    // A 20% impulse difference exceeds the 3% rival threshold; equal impulses
    // would hide a missing raw-spelling check in the rival filter.
    const raw = { ...pair[1]!, totImpulseNs: 8 };
    const displayOnly = { ...display, totImpulseNs: 10 };
    const catalogue = order === 'display first' ? [displayOnly, raw] : [raw, displayOnly];
    const resolved = resolveDbRow(file, { catalogue });
    expect(resolved.dbMatch?.motorId).toBe(raw.motorId);
    expect(resolved.how?.rivals).toEqual([]);
    const result = await matchImportedMotor(file, { catalogue, fetchSpec });
    expect(result.motor?.meta.motorId).toBe(raw.motorId);
    expect(result.openNote).toBeUndefined();
  });

  it.each(['plain', 'display'])('uses the unique equivalent digest owner %s, including before fetching the curve', async motorId => {
    const digest = '0123456789abcdef0123456789abcdef';
    const fetch = vi.fn(async (m: MotorDbEntry, delay: number) => spec(m.designation, delay));
    const result = await matchImportedMotor({ ...file, digest }, { catalogue: pair, fetchSpec: fetch, digestOwners: async () => [motorId] });
    expect(fetch.mock.calls[0]![0].motorId).toBe(motorId);
    expect(result.motor?.meta.motorId).toBe(motorId);
    expect(result.motor?.meta.orkDigest).toBe(digest);
    expect(resolveDbRow({ ...file, digest }, { catalogue: pair }, [motorId]).dbMatch?.motorId).toBe(motorId);
  });

  it('resolves a digest from the shipped bundle before curve fetching, without pinning a data row', async () => {
    let owner: MotorDbEntry | undefined;
    let digest: string | undefined;
    for (const row of MOTOR_DB) {
      digest = (await bundledSimFiles(row.motorId)).flatMap(f => f.digests ?? [])[0];
      if (digest) { owner = row; break; }
    }
    expect(owner).toBeDefined();
    expect(digest).toBeDefined();
    const catalogue = [{ ...display, motorId: owner!.motorId }, pair[1]!];
    const fetch = vi.fn(async (m: MotorDbEntry, delay: number) => spec(m.designation, delay));
    const result = await matchImportedMotor({ ...file, digest }, { catalogue, fetchSpec: fetch });
    expect(fetch.mock.calls[0]![0].motorId).toBe(owner!.motorId);
    expect(result.motor?.meta.orkDigest).toBe(digest);
  });

  it.each([[], ['plain', 'display'], ['unrelated']].map(owners => ({ owners })))('does not let an unknown, shared or foreign digest override ranking: %j', async ({ owners }) => {
    const unrelated = dbEntry({ motorId: 'unrelated', designation: 'D12' });
    const result = await matchImportedMotor({ ...file, digest: 'synthetic' }, {
      catalogue: [...pair, unrelated], fetchSpec, digestOwners: async () => owners,
    });
    expect(result.motor?.meta.motorId).toBe(plain.motorId);
  });

  it('does not let a digest change makers when the file names none', async () => {
    const own = { ...plain, availability: 'regular' };
    const foreign = { ...plain, motorId: 'foreign', manufacturerAbbrev: 'OtherMaker' };
    const result = await matchImportedMotor(ref({ manufacturer: '', digest: 'synthetic' }), {
      catalogue: [own, foreign], fetchSpec, digestOwners: async () => [foreign.motorId],
    });
    expect(result.motor?.meta.motorId).toBe(own.motorId);
    expect(result.motor?.meta.orkDigest).toBeUndefined();
  });

  it('uses a unique digest to disambiguate the same maker\'s common-name candidates', async () => {
    const catalogue = [{ ...pair[1]!, designation: 'C6W' }, { ...display, designation: 'C6T' }];
    const result = await matchImportedMotor({ ...file, digest: 'synthetic' }, {
      catalogue, fetchSpec, digestOwners: async () => [display.motorId],
    });
    expect(result.motor?.meta.motorId).toBe(display.motorId);
  });

  it('never lists the digest-selected J360 row as its own historical rival', () => {
    const catalogue = ['first', 'second'].map(motorId => dbEntry({ motorId, designation: 'J360SK',
      commonName: 'J360', manufacturerAbbrev: 'Cesaroni' }));
    const result = resolveDbRow(ref({ designation: 'J360SK', manufacturer: 'Cesaroni' }), { catalogue }, ['second']);
    expect(result.dbMatch?.motorId).toBe('second');
    expect(result.how?.rivals.map(m => m.motorId)).toEqual(['first']);
  });

  it.each([1.5, 1.5001, 2, 5])('loads a unique diameter match at a %s mm difference, disclosing the relaxed match', async delta => {
    const result = await matchImportedMotor(ref({ diameter: (18 + delta) / 1000 }), { catalogue: [plain], fetchSpec });
    expect(result.motor?.meta.motorId).toBe(plain.motorId);
    if (delta > 1.5) {
      expect(result.openNote).toContain('difference of');
      expect(result.openNote).toContain('flight results');
      expect(result.openNote).toContain('Check it is the motor you fly');
      expect(result.motor?.openNote).toBe(result.openNote);
    } else expect(result.openNote).toBeUndefined();
  });

  it.each([INITIAL_UNITS, IMPERIAL_UNITS])('formats the relaxed-match diameter and difference in selected units: %j', async units => {
    const result = await matchImportedMotor(ref({ diameter: 0.020 }), { catalogue: [plain], fetchSpec, units });
    expect(result.openNote).toContain(`diameter of ${noticeQuantity('motorDimensions', 0.020, units)}`);
    expect(result.openNote).toContain(`motor is ${noticeQuantity('motorDimensions', 0.018, units)}`);
    expect(result.openNote).toContain(`difference of ${noticeQuantity('motorDimensions', 0.002, units)}`);
  });

  it.each([
    { diameter: 0.023001 }, { diameter: 0.020, length: 0.075001 },
  ])('refuses a fallback outside either 5 mm dimension window: %j', async dimensions => {
    const result = await matchImportedMotor(ref(dimensions), { catalogue: [plain], fetchSpec });
    expect(result.motor).toBeUndefined();
    expect(result.missing).toBe('database');
  });

  it('accepts the inclusive 5 mm length boundary on a relaxed diameter', async () => {
    const result = await matchImportedMotor(ref({ diameter: 0.020, length: 0.075 }), { catalogue: [plain], fetchSpec });
    expect(result.motor?.meta.motorId).toBe(plain.motorId);
  });

  it('refuses ambiguous relaxed matches even if their impulse and diameter are identical', async () => {
    const result = await matchImportedMotor(ref({ diameter: 0.020 }), {
      catalogue: [plain, { ...plain, motorId: 'twin', availability: 'regular' }], fetchSpec,
    });
    expect(result.motor).toBeUndefined();
    expect(result.missing).toBe('database');
  });

  it('keeps EX references out of digest ownership lookup', async () => {
    const digestOwners = vi.fn(async () => ['display']);
    const result = await matchImportedMotor({ ...file, exMotorId: 'ex:missing', digest: 'synthetic' }, { digestOwners });
    expect(result.motor).toBeUndefined();
    expect(digestOwners).not.toHaveBeenCalled();
  });
});

describe('stripDelay — the one delay-strip rule (label, catalogue match, overlay)', () => {
  it('drops a bare delay, a plugged P in either case, or the picker label\'s "(auto delay)", keeping case', () => {
    expect(stripDelay('H220-14')).toBe('H220');
    expect(stripDelay('H220-P')).toBe('H220');
    expect(stripDelay('H220-p')).toBe('H220');
    expect(stripDelay('H220 (auto delay)')).toBe('H220');
    expect(stripDelay('G80T-7.5')).toBe('G80T');
    expect(stripDelay('J460T')).toBe('J460T');
    expect(stripDelay(' B6-4 ')).toBe('B6');
  });

  it('leaves a delay with a propellant letter whole — it is not a bare delay', () => {
    expect(stripDelay('I224-15A')).toBe('I224-15A');
  });

  it('preserves AMW impulse suffixes, including on Auto labels', () => {
    for (const suffix of ['', '-P', '-9', ' (auto delay)']) {
      expect(stripDelay('BB-54-2550' + suffix)).toBe('BB-54-2550');
    }
  });

  it('strips only the Auto token from a ROS-40 label', () => {
    expect(stripDelay('ROS-40 (auto delay)')).toBe('ROS-40');
  });

  it('retains the PS designation token for plugged, numeric and Auto labels', () => {
    for (const suffix of ['', '-9', ' (auto delay)']) {
      expect(stripDelay('N1975W-PS' + suffix)).toBe('N1975W-PS');
      expect(baseDesignation('N1975W-PS' + suffix)).toBe('n1975w-ps');
    }
  });
});

describe('baseDesignation', () => {
  it('drops a bare delay suffix and nothing else', () => {
    expect(baseDesignation('C6-5')).toBe('c6');
    expect(baseDesignation('C6')).toBe('c6');
    expect(baseDesignation('H220-P')).toBe('h220');
    expect(baseDesignation(' B6-4 ')).toBe('b6');
    // A delay with a propellant letter is not a bare delay — left whole.
    expect(baseDesignation('I224-15A')).toBe('i224-15a');
  });
});

describe('matchImportedMotor — catalogue matching', () => {
  it('loads the database motor with its published curve', async () => {
    const estesC6 = dbEntry();
    const fetchSpec = vi.fn(async () => spec('C6', 5));
    const res = await matchImportedMotor(ref(), { findDb: () => estesC6, fetchSpec });
    expect(fetchSpec).toHaveBeenCalledOnce();
    expect(res.motor?.label).toBe('C6-5');
    expect(res.motor?.meta.manufacturer).toBe('Estes');
    expect('approximated' in res).toBe(false);
    expect(res.note).toContain('loaded from the motor database');
  });

  it('passes the file’s manufacturer and diameter to the database lookup', async () => {
    const findDb = vi.fn(() => null);
    await matchImportedMotor(ref({ manufacturer: 'Public Missiles', designation: 'G80T', diameter: 0.029 }), { findDb });
    expect(findDb).toHaveBeenCalledWith('G80T', 29, undefined, 'Public Missiles');
  });

  it('omits the diameter for a RockSim ref, which carries none (0)', async () => {
    const findDb = vi.fn(() => null);
    await matchImportedMotor(ref({ diameter: 0 }), { findDb });
    expect(findDb).toHaveBeenCalledWith('C6', undefined, undefined, 'Estes');
  });

  // THE RULING OF 2026-09-05. Until then a curve that would not load fell back
  // to one of three hand-written approximations. Now nothing is loaded and the
  // note says exactly that. A wrong curve flown silently is the worse outcome.
  it('loads NOTHING when the curve cannot be had, and never substitutes', async () => {
    for (const failure of [new NoPublishedCurveError('C6'), new Error('offline')]) {
      const res = await matchImportedMotor(ref(), {
        findDb: () => dbEntry(),
        fetchSpec: async () => { throw failure; },
      });
      expect(res.motor).toBeUndefined();
      expect('approximated' in res).toBe(false);
    }
  });

  /**
   * Audit 2026-09-30: the catch around the fetch took EVERY failure for "no
   * curve exists". Offline, a motor the catalogue check added — not in the
   * bundle — was reported as having none, and a user hunted for a file they
   * did not need when opening the design again online would have flown it.
   */
  it('says the motor has no thrust curve only when thrustcurve.org publishes none', async () => {
    const res = await matchImportedMotor(ref(), {
      findDb: () => dbEntry(),
      fetchSpec: async () => { throw new NoPublishedCurveError('C6'); },
    });
    expect(res.note).toBe('Motor “C6” is in the motor database but has no thrust curve — thrustcurve.org publishes'
      + ` none for it. Import its .eng/.rse/.txt via “${MOTOR_PICKER_LABEL}”.`);
    expect(res.missing).toBe('curve');
  });

  it('says a curve that could not be loaded could not be loaded, and why — not that none exists', async () => {
    const why = 'thrustcurve.org could not be reached for C6 — are you offline? Check the connection and try'
      + ' again, or import the motor\'s .eng, .rse or .txt file.';
    const res = await matchImportedMotor(ref(), {
      findDb: () => dbEntry(),
      fetchSpec: async () => { throw new Error(why); },
    });
    expect(res.motor).toBeUndefined();
    expect(res.note).toBe(`Motor “C6” is in the motor database, but its thrust curve could not be loaded: ${why}`);
    expect(res.note).not.toMatch(/no thrust curve|publishes none/);
    expect(res.missing).toBeUndefined();
  });

  it('knows a SHIPPED motor the bundle has nothing for has no curve, offline too — unless the bundle did not load', async () => {
    // The bundle holds every curve thrustcurve.org published for the shipped
    // catalogue, so Estes's G80 — catalogued, no curve — has none whether or
    // not thrustcurve.org can be asked. A bundle chunk that failed knows nothing.
    const estesG80 = MOTOR_DB.find((m) => m.manufacturerAbbrev === 'Estes' && m.designation === 'G80')!;
    const offline = async (): Promise<never> => { throw new Error('thrustcurve.org could not be reached for G80'); };
    const g80 = ref({ designation: 'G80', diameter: 0.029 });
    expect((await matchImportedMotor(g80, { findDb: () => estesG80, fetchSpec: offline })).missing).toBe('curve');
    vi.resetModules();
    vi.doMock('../data/motorCurves.json', () => {
      throw new Error('Failed to fetch dynamically imported module');
    });
    try {
      const fresh = await import('./motorMatch.js');
      const res = await fresh.matchImportedMotor(g80, { findDb: () => estesG80, fetchSpec: offline });
      expect(res.missing).toBeUndefined();
      expect(res.note).toBe('Motor “G80” is in the motor database, but its thrust curve could not be loaded:'
        + ' thrustcurve.org could not be reached for G80');
    } finally {
      vi.doUnmock('../data/motorCurves.json');
      vi.resetModules();
    }
  });

  it('loads NOTHING when the database has no such motor', async () => {
    const res = await matchImportedMotor(ref(), { findDb: () => null });
    expect(res.motor).toBeUndefined();
    expect(res.note).toContain('matched no motor in the motor database');
  });

  it('keeps the FILE’s ejection delay, plugged included', async () => {
    const seven = await matchImportedMotor(ref({ delay: 7 }), {
      findDb: () => dbEntry(), fetchSpec: async (_m, d) => spec('C6', d),
    });
    expect(seven.motor?.spec.ejectionDelay).toBe(7);
    expect(seven.motor?.label).toBe('C6-7');

    const plugged = await matchImportedMotor(ref({ delay: Infinity }), {
      findDb: () => dbEntry(), fetchSpec: async (_m, d) => spec('C6', d),
    });
    expect(plugged.motor?.spec.ejectionDelay).toBe(Infinity);
    expect(plugged.motor?.label).toBe('C6 (Custom simulation, plugged)');
  });

  it('loads a reference flagged for auto delay on Auto, labelled as the browser labels it', async () => {
    // The RockSim reader's "every delay" on a catalogue motor that lists no
    // numeric delay (rktEveryDelay): the browser starts such a motor on
    // "Auto (optimal)" — meta.autoDelay, first flown at 0 s, then re-flown at
    // the optimum (flightRunner) — and the import must start it the same way.
    const kba = dbEntry({ manufacturerAbbrev: 'KBA', designation: 'G135R', commonName: 'G135', delays: 'M' });
    const res = await matchImportedMotor(ref({ designation: 'G135R', manufacturer: 'KBA', delay: 0, autoDelay: true }), {
      findDb: () => kba, fetchSpec: async (_m, d) => spec('G135R', d),
    });
    expect(res.motor?.meta.autoDelay).toBe(true);
    expect(res.motor?.spec.ejectionDelay).toBe(0);
    expect(res.motor?.label).toBe('G135R (auto delay)');
    expect(res.motor?.meta.label).toBe('G135R (auto delay)');
    expect(res.note).toContain('G135R (auto delay)');
    // Without the flag, nothing about an ordinary reference changes.
    const plain = await matchImportedMotor(ref({ delay: 5 }), {
      findDb: () => dbEntry(), fetchSpec: async (_m, d) => spec('C6', d),
    });
    expect(plain.motor?.meta.autoDelay).toBeUndefined();
    expect(plain.motor?.label).toBe('C6-5');
  });

  it('carries the file’s motor identity onto the meta for write-back', async () => {
    const res = await matchImportedMotor(
      ref({ manufacturer: 'Estes Industries', motorType: 'single', digest: 'abc' }),
      { findDb: () => dbEntry(), fetchSpec: async () => spec('C6', 5) },
    );
    expect(res.motor?.meta.orkManufacturer).toBe('Estes Industries');
    expect(res.motor?.meta.orkType).toBe('single');
    expect(res.motor?.meta.orkDigest).toBe('abc');
  });

  it('never re-exports the reader’s own sentinels as a manufacturer', async () => {
    for (const m of ['unknown', 'custom', 'Unknown', 'CUSTOM', ' custom ']) {
      const res = await matchImportedMotor(ref({ manufacturer: m }), {
        findDb: () => dbEntry(), fetchSpec: async () => spec('C6', 5),
      });
      expect(res.motor?.meta.orkManufacturer, m).toBeUndefined();
    }
  });

  it('carries the file’s ignition event and delay', async () => {
    const res = await matchImportedMotor(ref({ ignitionEvent: 'burnout', ignitionDelay: 1.5 }), {
      findDb: () => dbEntry(), fetchSpec: async () => spec('C6', 5),
    });
    expect(res.motor?.ignition).toEqual({ event: 'burnout', delay: 1.5 });
  });
});

it('says that a motor whose wrong file was deleted upstream has no published curve', async () => {
  const row = MOTOR_DB.find(m => m.designation === 'K600TR-P' && m.manufacturerAbbrev === 'RATT')!;
  const result = await matchImportedMotor(ref({
    designation: row.designation, manufacturer: row.manufacturerAbbrev,
    diameter: row.diameter / 1000, length: row.length / 1000, delay: Infinity,
  }), { catalogue: [row], exMotors: [] });
  expect(result.motor).toBeUndefined();
  expect(result.missing).toBe('curve');
  expect(result.note).toContain('thrustcurve.org publishes none for it');
  expect(result.note).not.toContain('withheld');
});

describe('mountMotorFromDb / loadCatalogueMotor — the one place a mounted motor is built', () => {
  it('names a listed version as sold and a simulated plug as Custom', () => {
    const ign = { event: 'automatic' as const, delay: 0 };
    expect(mountMotorFromDb(dbEntry(), spec('C6', 5), 5, ign).label).toBe('C6-5');
    expect(mountMotorFromDb(dbEntry(), spec('C6', Infinity), Infinity, ign).label).toBe('C6 (Custom simulation, plugged)');
    expect(mountMotorFromDb(dbEntry({ type: 'reload', delayAdjustable: false }), spec('C6', Infinity), Infinity, ign).label).toBe('C6-P');
  });

  it('fills the meta from the catalogue entry', () => {
    const m = mountMotorFromDb(dbEntry({ propInfo: 'black powder', caseInfo: '' }), spec('C6', 5), 5,
      { event: 'automatic', delay: 0 });
    expect(m.meta.manufacturer).toBe('Estes');
    expect(m.meta.availableDelays).toEqual([3, 5, 7]);
    expect(m.meta.propellant).toBe('black powder');
    expect(m.meta.type).toBe('SU');
  });

  it('loads a named catalogue motor, or null when the catalogue lacks it', async () => {
    const fetchSpec = vi.fn(async (_m: MotorDbEntry, d: number) => spec('C6', d));
    const got = await loadCatalogueMotor('Estes', 'C6', 5, { findDb: () => dbEntry(), fetchSpec });
    expect(got?.label).toBe('C6-5');
    expect(fetchSpec).toHaveBeenCalledOnce();
    expect(await loadCatalogueMotor('Nobody', 'Z9', 1, { findDb: () => null, fetchSpec })).toBeNull();
  });

  it('asks the real catalogue for Estes C6 and gets Estes, not Apogee or Klima', () => {
    // The starter motor for a new design goes through this lookup; a
    // manufacturer-blind match here would be the day-one bug in a new coat.
    const db = findDbMotor('C6', undefined, undefined, 'Estes')!;
    expect(db.manufacturerAbbrev).toBe('Estes');
    expect(db.totImpulseNs).toBe(8.82);
  });
});

/**
 * The same three references against the REAL shipped catalog, because the whole
 * point of the reordering is which published curve a file ends up flying.
 * `fetchSpec` is stubbed — only the catalog choice is under test here.
 */
describe('matchImportedMotor against the shipped catalog', () => {
  const chosen = async (r: OrkMotorRef): Promise<string> => {
    let picked = '';
    await matchImportedMotor(r, {
      fetchSpec: async (m) => { picked = `${m.manufacturerAbbrev} ${m.totImpulseNs}`; return spec(m.designation, 5); },
    });
    return picked;
  };

  it('an Apogee C6 file flies Apogee’s 13 mm C6', async () => {
    expect(await chosen(ref({ manufacturer: 'Apogee', diameter: 0.013, length: 0.083 })))
      .toBe('Apogee 9.98');
  });

  it('an Estes C6 file flies Estes’ published 8.82 Ns curve', async () => {
    expect(await chosen(ref())).toBe('Estes 8.82');
  });

  it('a Klima C6 file flies Klima’s, not Estes’, at the same 18 mm', async () => {
    expect(await chosen(ref({ manufacturer: 'Klima' }))).toBe('Klima 10');
  });

  /**
   * RockSim's “G115-WT” (no diameter: a .rkt carries none) flew AeroTech's
   * 29 mm G11 until audit 2026-09-23 — the owner's Katana-38mm.rkt to 0.2 m.
   * It is Cesaroni's 38 mm G115 White Thunder, 140.6 Ns.
   */
  it('a RockSim G115-WT flies Cesaroni’s 38 mm G115, never AeroTech’s G11', async () => {
    const rkt = ref({ designation: 'G115-WT', manufacturer: 'Cesaroni Technology Inc.', diameter: 0, length: 0, delay: 10 });
    expect(await chosen(rkt)).toBe('Cesaroni 140.6');
    const result = await matchImportedMotor(rkt, { fetchSpec: async m => spec(m.designation, 10) });
    expect(result.note).toBe('Motor: Cesaroni G115 (loaded from the motor database).');
    expect(result.motor?.spec.ejectionDelay).toBe(10);
  });

  /**
   * A motor the file does not CONFIRM is loaded and said (review of audit
   * 2026-09-23). Until then each of these loaded in silence: the import note
   * reports only motor problems, and the mount card shows “K1075-P”.
   */
  describe('the open says what the file did not confirm', () => {
    const rkt = (designation: string, manufacturer: string, delay = 7) =>
      ref({ designation, manufacturer, diameter: 0, length: 0, delay });
    const open = (r: OrkMotorRef) => matchImportedMotor(r, { fetchSpec: async (m) => spec(m.designation, r.delay) });

    it('another maker’s motor than the file names — and a Save writes the row’s maker', async () => {
      const row = dbEntry({ manufacturerAbbrev: 'AeroTech', designation: 'C6W', totImpulseNs: 10 });
      const res = await matchImportedMotor({ ...rkt('C6W', 'Other maker', Infinity), statedNozzleExitM: 0.008 }, {
        catalogue: [row], fetchSpec: async m => spec(m.designation, Infinity),
      });
      // The exit belongs to the motor the file names, not to the one that loaded in its place.
      expect(res.motor?.meta.statedNozzleExitM).toBeUndefined();
      expect(res.motor?.meta.manufacturer).toBe(row.manufacturerAbbrev);
      expect(res.openNote).toBe('Motor “C6W”: the file names Other maker, but it loaded as '
        + 'AeroTech C6W (18 mm [0.709 in], 10 Ns) — the motor the database matched to it. '
        + `Check it is the motor you fly, or pick another via “${MOTOR_PICKER_LABEL}”.`);
      // The motor carries it, so applying its configuration says it again.
      expect(res.motor?.openNote).toBe(res.openNote);
      // Saving must use the loaded row's maker rather than the unconfirmed one.
      expect(res.motor?.meta.orkManufacturer).toBeUndefined();
    });

    it('one of two motors that match equally well', async () => {
      const row = dbEntry({ manufacturerAbbrev: 'AeroTech', designation: 'C6W', totImpulseNs: 10 });
      const rival = { ...row, motorId: 'rival', designation: 'C6T', diameter: 24, totImpulseNs: 12 };
      const res = await matchImportedMotor(rkt('C6', 'AT'), {
        catalogue: [row, rival], fetchSpec: async m => spec(m.designation, 7),
      });
      expect(res.openNote).toBe('Motor “C6” loaded as AeroTech C6W (18 mm [0.709 in], 10 Ns). '
        + 'Another motor matches it as well: AeroTech C6T (24 mm [0.945 in], 12 Ns). '
        + 'Different motors can change thrust, mass and flight results. '
        + `Check it is the motor you fly, or pick another via “${MOTOR_PICKER_LABEL}”.`);
      // The file's own maker IS the row's, so it is kept for Save.
      expect(res.motor?.meta.orkManufacturer).toBe('AT');
    });

    it('an out-of-production motor for a file that names no maker', async () => {
      // 25 Public Missiles MAC-8 files name a bare “H55”; the only H55 is this.
      const res = await open(rkt('H55', 'unknown', 6));
      expect(res.openNote).toMatch(/^Motor “H55”: the file names no manufacturer, and it loaded as AeroTech H55W \(29 mm \[1\.142 in\], 162\.3 Ns, White Lightning, out of production\)/);
    });

    it('the maker’s only motor of that name, with letters it could not read', async () => {
      const res = await open(rkt('G80NBT', 'Aerotech'));
      expect(res.motor?.spec.designation).toBe('G80T');
      expect(res.openNote).toMatch(/^Motor “G80NBT” matched no motor in the database exactly; it loaded as the closest, AeroTech G80T \(29 mm/);
    });

    /**
     * Second review of the audit: the note printed a catalogue diameter as
     * stored (“18.000000000000004 mm”, Altaira_N-1.rkt's D12), and named
     * AeroTech's HP-H45W and H45W alike, “AeroTech H45W” twice, on both
     * ZephyrMod files.
     */
    it('names each row once and plainly: a tidy diameter, and the raw designation where two display alike', async () => {
      const d12 = await open(rkt('D12', 'unknown', 5));
      expect(d12.openNote).toBeDefined();
      expect(d12.openNote).not.toMatch(/\.0000/);
      expect(d12.openNote).toContain('Jambol D12 (18 mm');
      // A bare common name is still ambiguous; raw-exact H45W now resolves
      // ahead of the display-only HP-H45W spelling (F6-1).
      const h45 = await open(rkt('H45', 'unknown', 10));
      expect(h45.openNote).toMatch(/loaded as AeroTech HP-H45W \(38 mm \[1\.496 in\], 320 Ns/);
      expect(h45.openNote).toContain('Another motor matches it as well: AeroTech H45W (38 mm [1.496 in], 289 Ns');
    });

    it('a cluster of mounts says it once, with the count', () => {
      const note = 'Motor “F32”: the file names Quest, but it loaded as AeroTech F32T. Check it.';
      expect(withMountCount(note, 1)).toBe(note);
      expect(withMountCount(note, 12)).toBe('Motor “F32” (12 mounts): the file names Quest, but it loaded as AeroTech F32T. Check it.');
    });

    it('nothing for a motor the file confirms', async () => {
      expect((await open(rkt('G115-WT', 'Cesaroni Technology Inc.', 10))).openNote).toBeUndefined();
      expect((await open(ref())).openNote).toBeUndefined();
      expect((await open(ref())).motor?.openNote).toBeUndefined();
      // The makers' codes RockSim and RASAero write are the makers themselves
      // (second review of the audit): these opened with a note saying the file
      // named another maker. PK-12 Onyx.RKT, ThreeCarbYen-2018.CDX1.
      for (const [d, mfr, row] of [['F25', 'A-WL', 'F25W'], ['M745WC', 'GM', 'M745WC'],
        ['H125W', 'AT-SU', 'H125W'], ['I550R', 'Kosdon-by-Aerot', 'I550R']] as const) {
        const res = await open(rkt(d, mfr));
        expect(res.motor?.spec.designation, `${d} | ${mfr}`).toBe(row);
        expect(res.openNote, `${d} | ${mfr}`).toBeUndefined();
      }
      // A maker's own suffix after the full designation (Estes's 13 mm “T”) is
      // not worth a warning on every Estes mini-motor file.
      const a10t = await open(rkt('A10T', 'Estes', 3));
      expect(a10t.motor?.spec.designation).toBe('A10');
      expect(a10t.openNote).toBeUndefined();
    });
  });
});

describe('findDbMotor with the file’s manufacturer', () => {
  /**
   * 18 designation+diameter groups in the shipped catalog span more than one
   * vendor, and the in-production entry won every one of them.
   */
  it('prefers the vendor the file names over the in-production tie-break', () => {
    expect(findDbMotor('G80T', 29)!.manufacturerAbbrev).toBe('AeroTech');
    expect(findDbMotor('G80T', 29, undefined, 'Public Missiles')!.manufacturerAbbrev).toBe('PML');
    expect(findDbMotor('E6', 24, undefined, 'AeroTech')!.manufacturerAbbrev).toBe('AeroTech');
    expect(findDbMotor('E6', 24, undefined, 'Apogee')!.manufacturerAbbrev).toBe('Apogee');
  });

  it('an unknown or absent manufacturer reproduces the old ordering exactly', () => {
    for (const m of [undefined, 'unknown', 'custom', 'Nobody Rocket Works']) {
      expect(findDbMotor('G80T', 29, undefined, m)!.manufacturerAbbrev, String(m))
        .toBe(findDbMotor('G80T', 29)!.manufacturerAbbrev);
    }
  });

  it('still ranks the designation match above the manufacturer', () => {
    // A manufacturer that names nothing in this group must not promote a worse
    // designation match from elsewhere.
    expect(findDbMotor('C6', 18, undefined, 'Quest')!.manufacturerAbbrev).toBe('Quest');
    expect(findDbMotor('C6', 18, undefined, 'Quest')!.designation.toLowerCase()).toBe('c6');
  });
});

describe('refToExportMotor', () => {
  it('writes the reference back whole', () => {
    expect(refToExportMotor(ref({
      designation: 'K550W', manufacturer: 'AeroTech', diameter: 0.054, length: 0.41,
      delay: 10, digest: 'deadbeef', motorType: 'reload',
      ignitionEvent: 'burnout', ignitionDelay: 2,
    }))).toEqual({
      designation: 'K550W', manufacturer: 'AeroTech', type: 'reload', digest: 'deadbeef',
      diameter: 0.054, length: 0.41, delay: 10, ignitionEvent: 'burnout', ignitionDelay: 2,
    });
  });

  it.each(['unknown', 'custom', 'Unknown', 'CUSTOM', ' custom '])('drops the sentinel manufacturer %j rather than writing it into the file', manufacturer => {
    expect(refToExportMotor(ref({ manufacturer })).manufacturer).toBeUndefined();
  });

  it('keeps a plugged delay as Infinity for the writer to render as "none"', () => {
    expect(refToExportMotor(ref({ delay: Infinity })).delay).toBe(Infinity);
  });

  it('carries padMassKg through and omits the key when the reference has none', () => {
    // A file's pad mass left on an unmatched primary (v0.118) must reach the
    // writer, or Save loses a number the user weighed. The key is written only
    // when set — the same rule as orkExportMotors.toOrkMotor — so a reference
    // without one produces the object it always did.
    expect(refToExportMotor(ref({ padMassKg: 10.574 })).padMassKg).toBe(10.574);
    expect('padMassKg' in refToExportMotor(ref({}))).toBe(false);
    // A zero pad mass is nonsense the writer would drop anyway; not carried.
    expect('padMassKg' in refToExportMotor(ref({ padMassKg: 0 }))).toBe(false);
  });
});

/**
 * An ignition event that is none of the five (audit 2026-09-22). It used to
 * reach the MountMotor verbatim through an `as IgnitionEvent` cast; the build
 * then put the motor on the handle, the ignition write threw, and the mount was
 * reported as REFUSED — so recovery weight and the pad-mass arithmetic left it
 * out — while the handle flew it on AUTOMATIC. The .ork reader now maps it to
 * AUTOMATIC with a note, as desktop OpenRocket's does (orkFile.test.ts); this is
 * the backstop for a reference from anywhere else.
 */
describe('an ignition event nothing knows', () => {
  const deps = { findDb: () => dbEntry(), fetchSpec: async () => spec('C6', 5) };

  it('flies AUTOMATIC rather than reaching the kernel as it was written', async () => {
    const res = await matchImportedMotor(ref({ ignitionEvent: 'sideways', ignitionDelay: 2 }), deps);
    expect(res.motor?.ignition).toEqual({ event: 'automatic', delay: 2 });
  });

  it('keeps a known event in the spelling the kernel parses it by', async () => {
    const res = await matchImportedMotor(ref({ ignitionEvent: 'EJECTION_CHARGE' }), deps);
    expect(res.motor?.ignition.event).toBe('ejectioncharge');
  });
});

it('loads designation labels and import notes without stacking catalogue delays', async () => {
  const db = dbEntry({ manufacturerAbbrev: 'Cesaroni', designation: '1013J453-16A', commonName: 'J453', delayAdjustable: true });
  const result = await matchImportedMotor(ref({ designation: db.designation, manufacturer: 'Cesaroni', delay: 12 }),
    { findDb: () => db, fetchSpec: async () => spec(db.designation, 12) });
  expect(result.motor?.label).toBe('J453');
  expect(result.motor?.meta.label).toBe('J453');
  expect(result.note).toContain('Cesaroni J453 (loaded');
  expect(result.motor?.spec).toEqual(spec(db.designation, 12));
});

it.each([['F67C', 'F67-9C'], ['F67W', 'F67-9W']] as const)('the shared mount constructor names %s and unnamed configurations', (designation, label) => {
  const db = dbEntry({ designation, commonName: 'F67', manufacturerAbbrev: 'AeroTech' });
  const mm = mountMotorFromDb(db, spec(designation, 9), 9, { event: 'automatic', delay: 0 });
  expect(mm.label).toBe(label);
  expect(savedConfigLabel({ id: 'A', name: null, isDefault: true, motors: { mount: mm } })).toBe(`[${label}]`);
});
it('an embedded EX import uses its file designation and the selected delay in its note', async () => {
  const ex = parseEng('F67 29 100 9 0.02 0.05 Home\n0 0\n0.5 67\n1 0\n')[0]!;
  const got = await matchImportedMotor(ref({ designation: 'F67', delay: 9, exMotorId: ex.motorId, exDefinition: ex }));
  expect(got.motor?.label).toBe('F67-9');
  expect(got.note).toContain('EX F67-9 (loaded');
  expect(got.motor?.spec).toEqual(exToMotorSpec(ex, 9));
  expect(got.openNote).toBeUndefined();
  expect(got.motor?.openNote).toBe(got.openNote);
});

describe('imported EX library matching — @atestani, TRF #162, 2026-10-06', () => {
  const enerjet = (): ExMotor => parseEng('F67 28.6 127 6 0.0430 0.1120 Enerjet\n0 0\n0.5 67\n1.2 0\n')[0]!;
  const fileRef = (over: Partial<OrkMotorRef> = {}) => ref({ designation: 'F67', manufacturer: 'Enerjet',
    diameter: 0.0286, length: 0.127, delay: 9, ignitionEvent: 'burnout', ignitionDelay: 1.5,
    digest: '40ab647d93fd4070f6afdd37e5bbe0e6', motorType: 'single', ...over });
  const catalogue = MOTOR_DB.filter(m => m.manufacturerAbbrev === 'AeroTech' && /^F67[CW]$/.test(m.designation));
  const fetchSpec = vi.fn(async (m: MotorDbEntry, d: number) => spec(m.designation, d));

  it.each([true, false])('loads the single EX match with a cross-maker catalogue match present: %s', async (withCatalogue) => {
    fetchSpec.mockClear();
    const ex = enerjet();
    const result = await matchImportedMotor(fileRef(), { catalogue: withCatalogue ? catalogue : [], exMotors: [ex], fetchSpec });
    expect(result.motor?.spec).toEqual(exToMotorSpec(ex, 9));
    expect(result.motor?.ignition).toEqual({ event: 'burnout', delay: 1.5 });
    expect(result.motor?.meta).toMatchObject({ manufacturer: 'EX', exMotorId: ex.motorId,
      orkManufacturer: 'Enerjet', orkDigest: fileRef().digest, orkType: 'single' });
    expect(result.note).toBe('Motor “F67”: loaded as your imported EX motor Enerjet F67 — the motor database has no Enerjet F67.');
    expect(result.openNote).toBeUndefined();
    expect(result.motor?.openNote).toBeUndefined();
    expect(fetchSpec).not.toHaveBeenCalled();
    const saved = toOrkMotor(result.motor!, undefined, () => []);
    expect(saved).toMatchObject({ designation: 'F67', manufacturer: 'Enerjet', exMotorId: ex.motorId,
      diameter: 0.0286, length: 0.127, delay: 9, ignitionEvent: 'burnout', ignitionDelay: 1.5, type: 'single' });
    expect(saved.exMotorSpec).toEqual(result.motor?.spec);
    expect(saved.digest).toBeUndefined();
  });

  it('keeps a same-maker catalogue match without consulting the EX library', async () => {
    const same = dbEntry({ manufacturerAbbrev: 'Enerjet', designation: 'F67', commonName: 'F67', diameter: 28.6 });
    const getLibrary = vi.fn(() => [enerjet()]);
    const result = await matchImportedMotor(fileRef(), { catalogue: [same], get exMotors() { return getLibrary(); }, fetchSpec });
    expect(result.motor?.meta.motorId).toBe(same.motorId);
    expect(result.motor?.meta.exMotorId).toBeUndefined();
    expect(getLibrary).not.toHaveBeenCalled();
  });

  it.each([[132, true], [132.01, false], [100, false]] as const)(
    'S7a-4 matches a library EX of length %s mm only within 5 mm of the file', async (length, fits) => {
    const ex = { ...enerjet(), length };
    const result = await matchImportedMotor(fileRef(), { catalogue: [], exMotors: [ex], fetchSpec });
    expect(result.motor?.meta.exMotorId).toBe(fits ? ex.motorId : undefined);
    if (!fits) expect(result.missing).toBe('database');
  });

  it.each([true, false])('does not choose between two imports, catalogue present: %s', async (withCatalogue) => {
    const ex = enerjet();
    const deps = { catalogue: withCatalogue ? catalogue : [], fetchSpec };
    const before = await matchImportedMotor(fileRef(), { ...deps, exMotors: [] });
    const result = await matchImportedMotor(fileRef(), { ...deps, exMotors: [ex, { ...ex, motorId: ex.motorId + '~2' }] });
    expect(result.motor?.spec).toEqual(before.motor?.spec);
    expect(result.motor?.meta).toEqual(before.motor?.meta);
    const sentence = ` Your imported EX motors include 2 that match it (Enerjet F67 [ex:enerjet-f67]; Enerjet F67 [ex:enerjet-f67~2]); pick one via “${MOTOR_PICKER_LABEL}”.`;
    if (withCatalogue) {
      // The EX sentence closes the note's first line; fileRef's digest names
      // none of the F67's bundled files, which the note's later line says.
      const [first, ...rest] = before.openNote!.split('\n');
      expect(rest.filter((line) => line.includes('is not among the app’s bundled curves'))).toHaveLength(1);
      expect(result.openNote).toBe([first + sentence, ...rest].join('\n'));
      expect(result.motor?.openNote).toBe(result.openNote);
    } else expect(result.note).toBe(before.note + sentence);
  });

  it.each([
    [{}, { realManufacturer: 'Enerjet Other' }],
    [{}, { realManufacturer: 'AeroTech' }],
    [{}, { diameter: 29.101 }],
    [{}, { designation: 'F67W' }],
    [{ manufacturer: '' }, {}],
    [{ manufacturer: undefined }, {}],
    [{ manufacturer: ' unknown ' }, {}],
    [{ manufacturer: 'CUSTOM' }, {}],
  ] satisfies [Partial<OrkMotorRef>, Partial<ExMotor>][])('leaves a nonmatch unchanged (%j, %j)', async (refOver, exOver) => {
    const deps = { catalogue, fetchSpec };
    const input = fileRef(refOver);
    expect(await matchImportedMotor(input, { ...deps, exMotors: [{ ...enerjet(), ...exOver }] }))
      .toEqual(await matchImportedMotor(input, { ...deps, exMotors: [] }));
  });

  it.each([
    [' f67-9 ', 'F67-6', 28.6, 0.0286],
    ['F67', 'f67', 29.1, 0.0286],
    ['F67', 'F67', 28.1, 0.0286],
    ['F67', 'F67', 38, 0],
  ])('matches case, delay suffixes and diameter rules (%s / %s)', async (designation, exDesignation, diameter, refDiameter) => {
    const ex = { ...enerjet(), designation: exDesignation, diameter, realManufacturer: ' eNeRjEt ' };
    const result = await matchImportedMotor(fileRef({ designation, diameter: refDiameter, manufacturer: ' ENERJET ' }),
      { catalogue: [], exMotors: [ex] });
    expect(result.motor?.meta.exMotorId).toBe(ex.motorId);
  });

  it('keeps the embedded definition authoritative over the library', async () => {
    const embedded = { ...enerjet(), motorId: 'ex:embedded', totalWeightG: 150 };
    const result = await matchImportedMotor(fileRef({ exMotorId: embedded.motorId, exDefinition: embedded }),
      { catalogue, exMotors: [enerjet()], fetchSpec });
    expect(result.motor?.spec).toEqual(exToMotorSpec(embedded, 9));
  });

  it('reads a matching motor from the real storage path when no library is injected', async () => {
    const ex = enerjet();
    const getItem = vi.fn(() => JSON.stringify([ex]));
    vi.stubGlobal('localStorage', { getItem });
    try {
      const result = await matchImportedMotor(fileRef(), { catalogue, fetchSpec });
      expect(result.motor?.meta.exMotorId).toBe(ex.motorId);
      expect(getItem).toHaveBeenCalledWith('online-openrocket.ex-motors.v1');
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(['{broken', '{"not":"an array"}', '[null,{"motorId":"bad"}]', 'blocked'])('tolerates bad EX storage: %s', async (raw) => {
    vi.stubGlobal('localStorage', { getItem: () => { if (raw === 'blocked') throw new Error('blocked'); return raw; } });
    try {
      const result = await matchImportedMotor(fileRef(), { catalogue, fetchSpec });
      expect(result.motor?.meta.manufacturer).toBe('AeroTech');
      expect(result.openNote).not.toContain('Your imported EX motors');
    } finally { vi.unstubAllGlobals(); }
  });
});

/**
 * D (2026-10-28 audit): the first-visit starter (App.tsx) and the quick picks
 * resolve their row, then wait for the curve. An automatic catalogue check
 * that installs during that wait changed the row; the motor landed with the
 * pre-check row, and App, which works out the check's notice from the motors
 * loaded when the result arrives, said nothing.
 */
describe('loadCatalogueMotor while the catalogue changes under it', () => {
  afterEach(() => setCatalogueOverlay(null));
  const c6 = (): MotorDbEntry => MOTOR_DB.find(m => m.manufacturerAbbrev === 'Estes' && m.designation === 'C6')!;
  const changing = (after: MotorDbEntry) => setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE,
    fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length, added: [], removed: [], rejected: [],
    changed: [{ motorId: after.motorId, before: c6(), after, fields: ['propInfo'] }] });
  /** fetchSpec whose first call waits for `release`, as a curve chunk still loading does. */
  const deferred = () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fetchSpec = vi.fn(async (motor: MotorDbEntry, delay: number) => {
      if (fetchSpec.mock.calls.length === 1) await gate;
      return spec(motor.designation, delay);
    });
    return { fetchSpec, release: () => release() };
  };

  it('a check that changes the row during the wait: the motor carries the row after the change', async () => {
    const after = { ...c6(), propInfo: 'post-check propellant' };
    const { fetchSpec, release } = deferred();
    const pending = loadCatalogueMotor('Estes', 'C6', 5, { fetchSpec });
    changing(after);
    release();
    const motor = (await pending)!;
    expect(motor.meta.propellant).toBe('post-check propellant');
    expect(fetchSpec).toHaveBeenCalledTimes(2);
    expect(fetchSpec.mock.calls[1]![0]).toEqual(after);
  });

  it('a check that installs during the wait without touching the row: one curve load, the same row', async () => {
    const { fetchSpec, release } = deferred();
    const before = getCatalogue();
    const pending = loadCatalogueMotor('Estes', 'C6', 5, { fetchSpec });
    changing({ ...MOTOR_DB.find(m => m.motorId !== c6().motorId)!, propInfo: 'another motor' });
    expect(getCatalogue()).not.toBe(before);
    release();
    const motor = (await pending)!;
    expect(fetchSpec).toHaveBeenCalledOnce();
    expect(motor.meta.propellant).toBe(c6().propInfo);
  });

  it('an unchanged catalogue: exactly one curve load', async () => {
    const { fetchSpec, release } = deferred();
    const pending = loadCatalogueMotor('Estes', 'C6', 5, { fetchSpec });
    release();
    expect((await pending)!.meta.propellant).toBe(c6().propInfo);
    expect(fetchSpec).toHaveBeenCalledOnce();
  });

  it('a caller that passes its own catalogue keeps the row it resolved there', async () => {
    const { fetchSpec, release } = deferred();
    const pending = loadCatalogueMotor('Estes', 'C6', 5, { fetchSpec, catalogue: MOTOR_DB });
    changing({ ...c6(), propInfo: 'post-check propellant' });
    release();
    expect((await pending)!.meta.propellant).toBe(c6().propInfo);
    expect(fetchSpec).toHaveBeenCalledOnce();
  });
});

/**
 * D's sibling (owner, 2026-10-28): opening a design resolves each motor's
 * row, then waits for its curve; an automatic check that installs during the
 * wait left the opened motor on the pre-check row, as it did the starter.
 */
describe('matchImportedMotor while the catalogue changes under it', () => {
  afterEach(() => setCatalogueOverlay(null));
  const c6 = (): MotorDbEntry => MOTOR_DB.find(m => m.manufacturerAbbrev === 'Estes' && m.designation === 'C6')!;
  const changing = (after: MotorDbEntry) => setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE,
    fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length, added: [], removed: [], rejected: [],
    changed: [{ motorId: after.motorId, before: MOTOR_DB.find(m => m.motorId === after.motorId)!, after, fields: ['propInfo'] }] });
  const deferred = () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fetchSpec = vi.fn(async (motor: MotorDbEntry, delay: number) => {
      if (fetchSpec.mock.calls.length === 1) await gate;
      return spec(motor.designation, delay);
    });
    return { fetchSpec, release: () => release() };
  };

  it('a check that changes the row during the wait: the opened motor carries the row after the change', async () => {
    const after = { ...c6(), propInfo: 'post-check propellant' };
    const { fetchSpec, release } = deferred();
    const pending = matchImportedMotor(ref(), { fetchSpec, exMotors: [] });
    changing(after);
    release();
    const result = await pending;
    expect(result.motor?.meta.propellant).toBe('post-check propellant');
    expect(fetchSpec).toHaveBeenCalledTimes(2);
    expect(fetchSpec.mock.calls[1]![0]).toEqual(after);
  });

  it('a check that installs during the wait without touching the row: one curve load', async () => {
    const { fetchSpec, release } = deferred();
    const pending = matchImportedMotor(ref(), { fetchSpec, exMotors: [] });
    changing({ ...MOTOR_DB.find(m => m.motorId !== c6().motorId)!, propInfo: 'another motor' });
    release();
    expect((await pending).motor?.meta.propellant).toBe(c6().propInfo);
    expect(fetchSpec).toHaveBeenCalledOnce();
  });

  it('a check that adds only a rival refreshes the note without replacing the picked motor', async () => {
    const before = c6();
    const alternative = { ...before, motorId: 'new-rival', propInfo: 'Other propellant' };
    const { fetchSpec, release } = deferred();
    const pending = matchImportedMotor(ref(), { fetchSpec, exMotors: [] });
    setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(),
      liveCount: MOTOR_DB.length + 1, added: [alternative], removed: [], rejected: [], changed: [] });
    release();
    const result = await pending;
    expect(result.motor?.meta.motorId).toBe(before.motorId);
    expect(result.openNote).toContain('Other propellant');
    expect(fetchSpec).toHaveBeenCalledTimes(2);
  });

  it('a check that adds a current version refreshes the note for a digest-owned OOP motor', async () => {
    const original = MOTOR_DB[0]!;
    const before = { ...original, availability: 'OOP', designation: 'C6W', commonName: 'C6' };
    changing(before);
    const alternative = { ...before, motorId: 'new-current-version', designation: 'HP-C6W', availability: 'occasional' };
    const { fetchSpec, release } = deferred();
    const pending = matchImportedMotor(ref({ designation: before.designation, manufacturer: before.manufacturerAbbrev,
      diameter: before.diameter / 1000, length: before.length / 1000, digest: 'owned' }), {
      fetchSpec, exMotors: [], digestOwners: async () => [before.motorId],
    });
    // Let digest ownership settle and the first curve load start before the check.
    await vi.waitFor(() => expect(fetchSpec).toHaveBeenCalledOnce());
    setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(),
      liveCount: MOTOR_DB.length + 1, added: [alternative], removed: [], rejected: [],
      changed: [{ motorId: before.motorId, before: original, after: before, fields: ['availability', 'designation', 'commonName'] }] });
    release();
    const result = await pending;
    expect(result.motor?.meta.motorId).toBe(before.motorId);
    expect(result.openNote).toContain('also makes the in-production HP-C6W');
    expect(fetchSpec).toHaveBeenCalledTimes(2);
  });

  it('an unchanged catalogue: exactly one curve load', async () => {
    const { fetchSpec, release } = deferred();
    const pending = matchImportedMotor(ref(), { fetchSpec, exMotors: [] });
    release();
    expect((await pending).motor?.meta.propellant).toBe(c6().propInfo);
    expect(fetchSpec).toHaveBeenCalledOnce();
  });

  it('a caller that passes its own catalogue (a headless open) keeps the row it resolved there', async () => {
    const { fetchSpec, release } = deferred();
    const pending = matchImportedMotor(ref(), { fetchSpec, exMotors: [], catalogue: MOTOR_DB });
    changing({ ...c6(), propInfo: 'post-check propellant' });
    release();
    expect((await pending).motor?.meta.propellant).toBe(c6().propInfo);
    expect(fetchSpec).toHaveBeenCalledOnce();
  });

  it('refreshes a length note when a newly fitting candidate is excluded from rivals by delay', async () => {
    const before = c6();
    const lengthMm = before.length + 100;
    const alternative = { ...before, motorId: 'new-length-alternative', designation: `${before.designation}X`,
      length: lengthMm, delays: '10' };
    const { fetchSpec, release } = deferred();
    const pending = matchImportedMotor(ref({ length: lengthMm / 1000, matchContext: { source: 'ork', explicitDelay: 5 } }), { fetchSpec, exMotors: [] });
    setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(),
      liveCount: MOTOR_DB.length + 1, added: [alternative], removed: [], rejected: [], changed: [] });
    release();
    const result = await pending;
    expect(result.motor?.meta.motorId).toBe(before.motorId);
    expect(result.openNote).toContain(`which fits ${alternative.designation} rather than the loaded ${before.designation}`);
    expect(fetchSpec).toHaveBeenCalledTimes(2);
  });
});
