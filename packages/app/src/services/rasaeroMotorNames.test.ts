// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { OrkRocket, type MotorSpec } from '@online-openrocket/engine';
import rasaeroNames from '../data/rasaeroMotorNames.json';
import { APP_VERSION } from '../version.js';
import { num } from '../tree/nodeNum.js';
import { engineTree } from '../tree/treeModel.js';
import { parseEng } from './exMotors.js';
import { checkFormatLoss } from './formatLoss.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { getCatalogueOverlay, MOTOR_DB, MOTOR_DB_DATE, rasaeroCaseMotorIds, setCatalogueOverlay } from './motorDb.js';
import { planMotorAssignment } from './motorAssignment.js';
import { matchImportedMotor, mountMotorFromDb, resolveDbRow } from './motorMatch.js';
import { toOrkMotor } from './orkExportMotors.js';
import { cdx1MotorName, exportCdx1, importCdx1, loadRasaeroMotorNames, rasaeroManufacturerAbbrev } from './rasaeroFile.js';
import { loadSession } from './session.js';
import { reconcileIncludedMotor } from './statedLaunchWeight.js';

beforeAll(loadRasaeroMotorNames);

describe('CDX1-NAMES-1 RASAero catalogue export', () => {
  const design = { name: 'Catalogue export', tree: { components: [{ type: 'stage' as const, children: [
    { type: 'bodytube' as const, id: 'b', length: 0.8, outerRadius: 0.04 },
  ] }] } };

  it('CDX1-NAMES-1 leaves out an unknown engine from a known maker and gives the same save preview', () => {
    const notes: string[] = [];
    const motors = { b: { designation: 'Unknown “engine”', manufacturer: 'AeroTech', diameter: 0.054, length: 0.3, delay: Infinity } };
    const xml = exportCdx1({ ...design, motors, notes });
    expect(xml).not.toContain('<SustainerEngine>');
    const loss = notes.find(note => note.includes('Choose the motor on RASAero’s Flight Simulation screen.'));
    expect(loss).toContain('AeroTech');
    expect(loss).toContain('Unknown');
    expect(loss).toContain('[U+201C]engine[U+201D]');
    expect(checkFormatLoss('cdx1', { ...design, motors, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null,
      measured: { massKg: null, cgM: null }, flightData: {} }).losses).toContain(loss);
  });

  const cdx1Motor = (row: (typeof MOTOR_DB)[number]) => ({ designation: row.designation,
    manufacturer: row.manufacturerAbbrev, diameter: row.diameter / 1000, length: row.length / 1000, delay: Infinity });

  it.runIf(process.env.CDX1_NAMES_CORPUS === '1')('CDX1-NAMES-1 writer census', () => {
    const counts: Record<string, number> = {};
    const amw: unknown[] = [];
    for (const row of MOTOR_DB) {
      const match = cdx1MotorName(cdx1Motor(row));
      counts[match.kind] = (counts[match.kind] ?? 0) + 1;
      if (row.manufacturerAbbrev === 'AMW') amw.push([row.designation, row.propInfo,
        'entry' in match ? match.entry.name : null, match.kind]);
    }
    console.info('CDX1 writer census', JSON.stringify({ counts, amw }));
  });

  it('CDX1-NAMES-1 writes each of the three AMW case codes under its own propellant and omits the ProX siblings', () => {
    for (const [name, propellant, otherPropellant] of [
      ['J400RR', 'Red Rhino', 'Black Bear'], ['K670GG', 'Green Gorilla', 'Red Rhino'], ['K1075GG', 'Green Gorilla', 'Skidmark'],
    ] as const) {
      const [, , diameter, length] = rasaeroNames.motors.find(([maker, label]) => maker === 'AMW' && label === name)!;
      const fits = (row: (typeof MOTOR_DB)[number]) => Math.abs(row.diameter - Number(diameter)) <= Math.max(1, row.diameter * 0.02)
        && Math.abs(row.length - Number(length)) <= Math.max(3, row.length * 0.02);
      const siblings = MOTOR_DB.filter(row => row.manufacturerAbbrev === 'AMW' && row.commonName === name.slice(0, -2) && fits(row));
      const own = siblings.find(row => row.propInfo === propellant)!;
      const other = siblings.find(row => row.propInfo === otherPropellant)!;
      expect(cdx1MotorName(cdx1Motor(own)), name).toMatchObject({ entry: { name } });
      const xml = exportCdx1({ ...design, motors: { b: cdx1Motor(own) } });
      const [ref] = Object.values(importCdx1(xml, { catalogue: MOTOR_DB }).motors);
      expect(resolveDbRow(ref!, { catalogue: MOTOR_DB }).dbMatch, name).toMatchObject({ motorId: own.motorId, propInfo: propellant });
      expect(cdx1MotorName(cdx1Motor(other)), other.designation).toEqual({ kind: 'missing' });
      const notes: string[] = [];
      expect(exportCdx1({ ...design, motors: { b: cdx1Motor(other) }, notes })).not.toContain('<SustainerEngine>');
      expect(notes).toContainEqual(expect.stringContaining('Choose the motor on RASAero’s Flight Simulation screen.'));
    }
  });

  it('CDX1-NAMES-1 keeps the propellant guard with a reduced catalogue or live overlay', () => {
    const blackBear = MOTOR_DB.find(row => row.designation === '977J400-P')!;
    const redRhino = MOTOR_DB.find(row => row.designation === 'RR-54-1050')!;
    const listedXml = exportCdx1({ ...design, motors: { b: cdx1Motor(redRhino) } });
    const reduced = [blackBear];
    const [reducedRef] = Object.values(importCdx1(listedXml, { catalogue: reduced }).motors);
    expect(rasaeroCaseMotorIds(reducedRef?.matchContext?.rasaeroCase, reduced)).toBeUndefined();
    const previous = getCatalogueOverlay();
    try {
      setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '', liveCount: MOTOR_DB.length,
        added: [], removed: [], rejected: [],
        changed: [{ motorId: redRhino.motorId, before: redRhino, after: { ...redRhino, length: redRhino.length + 30 }, fields: ['length'] }] });
      expect(exportCdx1({ ...design, motors: { b: cdx1Motor(blackBear) } })).not.toContain('<SustainerEngine>');
      const [browser] = Object.values(importCdx1(listedXml).motors);
      const [worker] = Object.values(importCdx1(listedXml, { catalogue: MOTOR_DB }).motors);
      expect(resolveDbRow(browser!).dbMatch?.motorId).not.toBe(blackBear.motorId);
      expect(resolveDbRow(browser!, { catalogue: MOTOR_DB }).dbMatch?.motorId).toBe(redRhino.motorId);
      expect(resolveDbRow(worker!, { catalogue: MOTOR_DB }).dbMatch?.motorId).toBe(redRhino.motorId);
    } finally {
      setCatalogueOverlay(previous);
    }
  });

  it('CDX1-NAMES-1 allows the Cesaroni K530 case even when another maker uses it with a different propellant', () => {
    const row = MOTOR_DB.find(motor => motor.designation === '1412K530-16A')!;
    expect(cdx1MotorName(cdx1Motor(row))).toMatchObject({ entry: { name: 'K530SS', maker: 'CTI' } });
  });

  it.each([
    ['SK-38-390', 'SK', 'common'],
    ['WT-98-11000', 'WT', 'ambiguous'],
  ] as const)('CDX1-NAMES-1 uses the AMW code only when it agrees with the propellant on %s', (designation, code, kind) => {
    const motor = MOTOR_DB.find(row => row.manufacturerAbbrev === 'AMW' && row.designation === designation)!;
    const name = motor.commonName + code;
    const [maker, , diameter, length] = rasaeroNames.motors.find(([m, label]) => m === 'AMW' && label === name)!;
    const entry = { maker: String(maker), name, diameterMm: Number(diameter), lengthMm: Number(length), common: motor.commonName };
    const names = { byMaker: new Map([[entry.maker, [entry, { ...entry, name: motor.commonName + 'X' }]]]), written: new WeakMap() };
    const result = cdx1MotorName(cdx1Motor(motor), names);
    expect(result.kind).toBe(kind);
    if (result.kind === 'common') expect(result.entry.name).toBe(name);
  });

  it('CDX1-NAMES-1 gives a fitting name shared by different propellants only to an independently named motor', () => {
    const ambiguous: string[] = [];
    for (const row of MOTOR_DB) {
      const match = cdx1MotorName(cdx1Motor(row));
      if (!('entry' in match)) continue;
      const { maker, name, diameterMm, lengthMm } = match.entry;
      const siblings = MOTOR_DB.filter(other => other.motorId !== row.motorId
        && rasaeroManufacturerAbbrev(other.manufacturerAbbrev) === maker && other.commonName === row.commonName
        && other.propInfo !== row.propInfo
        && Math.abs(other.diameter - diameterMm) <= Math.max(1, other.diameter * 0.02)
        && Math.abs(other.length - lengthMm) <= Math.max(3, other.length * 0.02));
      if (!siblings.length) continue;
      const suffix = row.propInfo === 'Skidmark' ? 'SK' : row.propInfo?.split(' ').map(word => word[0]).join('');
      const identified = row.designation === name || (maker === 'AT' || maker === 'LR') && row.designation === `HP-${name}`
        || maker === 'AMW' && !!suffix && row.designation.startsWith(`${suffix}-`) && name === row.commonName + suffix;
      if (!identified) ambiguous.push(`${row.designation} → ${name}: ${siblings.map(other => other.designation).join(', ')}`);
    }
    expect(ambiguous).toEqual([]);
  });

  it('CDX1-NAMES-2 explains the K1050W case difference and which motor to choose again', () => {
    const reload = MOTOR_DB.find(row => row.designation === 'K1050W' && row.manufacturerAbbrev === 'AeroTech')!;
    const [, , diameter, length] = rasaeroNames.motors.find(([maker, name]) => maker === 'AT' && name === 'K1050W')!;
    const notes: string[] = [];
    const saved = exportCdx1({ ...design, motors: { b: cdx1Motor(reload) }, notes });
    expect(saved).toContain('<SustainerEngine>K1050W  (AT)</SustainerEngine>');
    expect(notes).toContainEqual(expect.stringContaining(
      `RASAero lists that name with a ${diameter} × ${length} mm case, which fits the K1050W-SU.`));
    expect(notes).toContainEqual(expect.stringContaining('choose the K1050W again before flying'));
  });

  it.each(['J350W-OLD', 'WT-54-1400'])('CDX1-NAMES-2 reports the different catalogue motor without a case difference for %s', designation => {
    const row = MOTOR_DB.find(motor => motor.designation === designation)!;
    const notes: string[] = [];
    exportCdx1({ ...design, motors: { b: cdx1Motor(row) }, notes });
    const warning = notes.find(note => note.includes(`choose the ${designation} again`));
    expect(warning).toBeDefined();
    expect(warning).not.toContain('RASAero lists that name with');
  });

  it('CDX1-NAMES-1 keeps every same-maker exact spelling, even across case sizes', () => {
    let differentCase = 0;
    for (const row of MOTOR_DB) {
      const maker = rasaeroManufacturerAbbrev(row.manufacturerAbbrev);
      const listed = rasaeroNames.motors.find(([m, name]) => m === maker && name === row.designation);
      if (!listed) continue;
      expect(cdx1MotorName(cdx1Motor(row)), row.designation).toMatchObject({ kind: 'exact', entry: { name: row.designation, maker } });
      if (Math.abs(row.diameter - Number(listed[2])) > Math.max(1, row.diameter * 0.02)
        || Math.abs(row.length - Number(listed[3])) > Math.max(3, row.length * 0.02)) differentCase++;
    }
    expect(differentCase).toBeGreaterThan(0);
  });

  it('CDX1-NAMES-1 prefers an exact name and requires one maker-and-size match for another spelling', () => {
    const exact = MOTOR_DB.map(cdx1Motor).find(motor => cdx1MotorName(motor).kind === 'exact')!;
    expect(cdx1MotorName(exact)).toMatchObject({ kind: 'exact', entry: { name: exact.designation } });
    expect(cdx1MotorName({ ...exact, diameter: exact.diameter + 1 })).toMatchObject({ kind: 'exact' });
    expect(cdx1MotorName({ ...exact, manufacturer: 'Other maker' })).toEqual({ kind: 'missing' });
    const common = MOTOR_DB.map(cdx1Motor).find(motor => {
      const match = cdx1MotorName(motor);
      return match.kind === 'common' && /-(?:\d+|P)$/.test(match.entry.name);
    })!;
    const match = cdx1MotorName(common);
    expect(match.kind).toBe('common');
    if (match.kind !== 'common') throw new Error('Expected a unique common designation');
    expect(exportCdx1({ ...design, motors: { b: common } })).toContain(`<SustainerEngine>${match.entry.name}  (${match.entry.maker})</SustainerEngine>`);
    expect(cdx1MotorName({ ...common, length: undefined })).toEqual({ kind: 'missing' });
    const ambiguous = MOTOR_DB.map(cdx1Motor).find(motor => cdx1MotorName(motor).kind === 'ambiguous')!;
    const choices = cdx1MotorName(ambiguous);
    expect(choices.kind).toBe('ambiguous');
    if (choices.kind !== 'ambiguous') throw new Error('Expected competing names');
    const notes: string[] = [];
    expect(exportCdx1({ ...design, motors: { b: ambiguous }, notes })).not.toContain('<SustainerEngine>');
    const motorNote = notes.filter(note => note.includes('Choose the motor on RASAero’s Flight Simulation screen.'));
    expect(motorNote).toHaveLength(1);
    for (const { name } of choices.entries) expect(motorNote[0]).toContain(name);
  });

  it('CDX1-NAMES-1 matches the catalogue’s HP and reversed Hypertek spellings without conflating case sizes', () => {
    const pairs = MOTOR_DB.flatMap(hp => {
      if (!hp.designation.startsWith('HP-')) return [];
      const original = MOTOR_DB.find(row => row.manufacturerAbbrev === hp.manufacturerAbbrev
        && row.designation === hp.designation.slice(3));
      return original ? [{ hp, original }] : [];
    });
    expect(pairs.length).toBeGreaterThan(0);
    for (const { hp, original } of pairs) {
      const a = cdx1MotorName(cdx1Motor(hp)), b = cdx1MotorName(cdx1Motor(original));
      if (a.kind === 'exact' || a.kind === 'common') {
        expect(b.kind === 'exact' || b.kind === 'common' ? b.entry.name : null, hp.designation).not.toBe(a.entry.name);
      }
    }
    const hpRoutes = MOTOR_DB.filter(row => /^HP-/.test(row.designation)
      && ['AT', 'LR'].includes(rasaeroManufacturerAbbrev(row.manufacturerAbbrev) ?? ''));
    for (const maker of ['AeroTech', 'Loki']) {
      const rows = hpRoutes.filter(row => row.manufacturerAbbrev === maker);
      expect(rows.some(row => cdx1MotorName(cdx1Motor(row)).kind === 'common')).toBe(true);
      for (const row of rows) {
        const exact = rasaeroNames.motors.find(([m, name, d, l]) => m === rasaeroManufacturerAbbrev(maker)
          && name === row.designation.slice(3) && Math.abs(row.diameter - Number(d)) <= Math.max(1, row.diameter * 0.02)
          && Math.abs(row.length - Number(l)) <= Math.max(3, row.length * 0.02));
        if (exact) expect(cdx1MotorName(cdx1Motor(row))).toMatchObject({ kind: 'common', entry: { name: exact[1] } });
      }
    }
    const hypertek = MOTOR_DB.filter(row => row.manufacturerAbbrev === 'Hypertek' && /^\d+CC.*-[A-Z]\d/.test(row.designation));
    const renamed = hypertek.map(row => ({ row, match: cdx1MotorName(cdx1Motor(row)) })).filter(({ match }) => match.kind === 'common');
    expect(renamed.length).toBeGreaterThan(0);
    for (const { row, match } of renamed) {
      if (match.kind !== 'common') continue;
      expect(match.entry.name).toMatch(new RegExp(`^${row.designation.split('-').at(-1)!.match(/^[A-Z]\d+/)![0]}(?:-|$)`));
      expect(cdx1MotorName({ ...cdx1Motor(row), length: undefined })).toEqual({ kind: 'missing' });
    }
  });

  const curve = (row: (typeof MOTOR_DB)[number], delay: number): MotorSpec => ({
    designation: row.designation, diameter: row.diameter / 1000, length: row.length / 1000,
    ejectionDelay: delay, cgX: row.length / 2000, times: [0, 1, 2], thrusts: [0, 12, 0], masses: [0.2, 0.1, 0.1],
  });
  const withEngine = (engine: string) => exportCdx1(design).replace('<SustainerLaunchWt>', `<SustainerEngine>${engine}</SustainerEngine><SustainerLaunchWt>`);

  it('CDX1-NAMES-2 warns when a named EX motor reopens as a catalogue motor', async () => {
    const listed = rasaeroNames.motors.find(([maker, name]) => maker === 'AT' && name === 'F52')!;
    for (const designation of ['F52', 'Z97-Custom']) {
      const ex = parseEng(`${designation} ${listed[2]} ${listed[3]} 7 0.10 0.20 AeroTech\n0 0\n0.1 12\n1 0`)[0]!;
      const file = importCdx1(withEngine(`${designation}  (AT)`).replace('<CP>0</CP>', '<CD>0</CD>'));
      const [id, ref] = Object.entries(file.motors)[0]!;
      const { motor } = await matchImportedMotor({ ...ref, exMotorId: ex.motorId, exDefinition: ex }, { catalogue: [], exMotors: [ex] });
      const motors = { [id]: toOrkMotor(motor!, undefined, () => [ex]) };
      expect(motors[id]?.exMotorId).toBe(ex.motorId);
      const input = { ...design, tree: file.tree, motors };
      const notes: string[] = [];
      const xml = exportCdx1({ ...input, notes });
      const preview = checkFormatLoss('cdx1', { ...input, launch: DEFAULT_CONDITIONS, configs: [], activeConfigId: null,
        measured: { massKg: null, cgM: null }, flightData: {} }).losses;
      const warnings = notes.filter(note => note.includes('choose the added motor again'));
      if (designation === 'F52') {
        expect(xml).toContain('<SustainerEngine>F52  (AT)</SustainerEngine>');
        const [reopened] = Object.values(importCdx1(xml).motors);
        const loaded = await matchImportedMotor(reopened!, { catalogue: MOTOR_DB, exMotors: [ex], fetchSpec: async (row, delay) => curve(row, delay) });
        expect(loaded.motor?.spec.designation).toBe('F52T');
        expect(warnings).toEqual([expect.stringContaining('the file holds only the name “F52”')]);
        expect(warnings[0]).toContain('replaces your added curve with the AeroTech F52T from the catalogue');
        expect(preview).toContain(warnings[0]);
      } else {
        expect(xml).not.toContain('<SustainerEngine>');
        expect(warnings).toEqual([]);
        expect(preview.some(note => note.includes('choose the added motor again'))).toBe(false);
      }
    }
  });

  it('CDX1-NAMES-1 keeps a user-added engine verbatim through reload and delay edits, until another motor is picked', async () => {
    const ex = parseEng('Z97-Custom 38 200 7 0.10 0.20 Loki\n0 0\n0.1 12\n1 0')[0]!;
    const engine = '  Z97-Custom-7   (Loki)  ';
    const oldXml = withEngine(engine).replace('<CP>0</CP>', '<CD>0</CD>');
    for (const [xml, preservation] of [[withEngine(engine), true], [oldXml, false]] as const) {
      const file = importCdx1(xml);
      const [id, ref] = Object.entries(file.motors)[0]!;
      const { motor } = await matchImportedMotor(ref, { catalogue: [], exMotors: [ex] });
      expect(motor?.meta.exMotorId).toBe(ex.motorId);
      expect(motor?.meta.cdx1SourceEngine).toBe(preservation ? engine : undefined);
      const notes: string[] = [];
      const save = (loaded: NonNullable<typeof motor>) => exportCdx1({ ...design, tree: file.tree,
        motors: { [id]: toOrkMotor(loaded, undefined, () => [ex]) }, notes });
      if (preservation) {
        const assertRoundTrip = (loaded: NonNullable<typeof motor>) => {
          const saved = save(loaded);
          expect(saved).toContain(`<SustainerEngine>${engine}</SustainerEngine>`);
          expect(Object.values(importCdx1(saved).motors)[0]?.cdx1SourceEngine).toBe(engine);
        };
        assertRoundTrip(motor!);
        motor!.spec.ejectionDelay = 5;
        const setMotor = (picked: NonNullable<typeof motor>, replaced?: NonNullable<typeof motor>) => planMotorAssignment({
          tree: file.tree, targetMountId: id, label: picked.label, spec: picked.spec, meta: picked.meta,
          replaced, fromOtherMount: replaced === undefined, refs: {}, savedConfigs: [], activeConfigId: null,
          massText: String, exitText: String, statedWeightText: { mass: String, length: String },
        }).fresh;
        expect(setMotor(motor!).meta.cdx1SourceEngine).toBeUndefined();
        const repick = { ...motor!, meta: { ...motor!.meta, cdx1SourceEngine: undefined, orkMotorId: undefined, motorId: undefined } }; // as loadMotorForMount returns it
        assertRoundTrip(setMotor(repick, motor!));
        const sessionKey = 'online-openrocket.session.v1';
        try {
          const store = () => localStorage.setItem(sessionKey, JSON.stringify({ tree: file.tree, mountMotors: { [id]: motor },
            appVersion: APP_VERSION, savedAt: Date.now(), launch: DEFAULT_CONDITIONS }));
          store();
          assertRoundTrip(loadSession()!.mountMotors![id]!);
          expect(notes.join(' ')).not.toContain('changes the maker');
          motor!.meta.cdx1SourceEngine = 'x'.repeat(513);
          store();
          expect(loadSession()!.mountMotors?.[id]?.meta.cdx1SourceEngine).toBeUndefined();
          motor!.meta.cdx1SourceEngine = engine;
          const row = MOTOR_DB.find(m => cdx1MotorName(cdx1Motor(m)).kind === 'exact')!;
          const picked = mountMotorFromDb(row, curve(row, 5), 5, motor!.ignition);
          expect(save(setMotor(picked, motor!))).toContain(`<SustainerEngine>${row.designation}  (${rasaeroManufacturerAbbrev(row.manufacturerAbbrev)})</SustainerEngine>`);
        } finally { localStorage.removeItem(sessionKey); }
      } else {
        const saved = save(motor!);
        expect(saved).not.toContain('<SustainerEngine>');
        expect(importCdx1(saved).motors).toEqual({});
      }
    }
  });

  it('CDX1-NAMES-1 gives a file that the app saved with its own name the listed one, and leaves other texts alone', async () => {
    const row = MOTOR_DB.find(m => cdx1MotorName(cdx1Motor(m)).kind === 'common'
      && resolveDbRow(Object.values(importCdx1(withEngine(`${m.designation}  (${rasaeroManufacturerAbbrev(m.manufacturerAbbrev)})`), { catalogue: MOTOR_DB }).motors)[0]!,
        { catalogue: MOTOR_DB }).dbMatch?.motorId === m.motorId)!;
    const match = cdx1MotorName(cdx1Motor(row)), maker = rasaeroManufacturerAbbrev(row.manufacturerAbbrev);
    const listed = match.kind === 'common' ? `${match.entry.name}  (${match.entry.maker})` : '';
    const resave = async (text: string) => {
      const file = importCdx1(withEngine(text), { catalogue: MOTOR_DB });
      const [id, ref] = Object.entries(file.motors)[0]!;
      expect(ref.cdx1SourceEngine).toBe(text);
      const { motor } = await matchImportedMotor(ref, { catalogue: MOTOR_DB, exMotors: [], fetchSpec: async (r, delay) => curve(r, delay) });
      expect(motor?.meta.motorId, text).toBe(row.motorId);
      return exportCdx1({ ...design, tree: file.tree, motors: { [id]: toOrkMotor(motor!, undefined, () => []) } });
    };
    // v0.272 to v0.274 wrote this text into a file with RASAero's <CP>.
    expect(await resave(`${row.designation}  (${maker})`)).toContain(`<SustainerEngine>${listed}</SustainerEngine>`);
    // Three spaces, as one of RASAero's own spellings: not the app's text, so it stays.
    expect(await resave(`${row.designation}   (${maker})`)).toContain(`<SustainerEngine>${row.designation}   (${maker})</SustainerEngine>`);
  });

  it('CDX1-NAMES-1 round-trips a listed engine with its delay suffix and original maker text', async () => {
    const listed = MOTOR_DB.map(row => cdx1MotorName(cdx1Motor(row))).flatMap(match =>
      (match.kind === 'exact' || match.kind === 'common') && /-\d+$/.test(match.entry.name) ? [match.entry] : []);
    const files = listed.map(({ name, maker }) => importCdx1(withEngine(`${name}   (${maker})`), { catalogue: MOTOR_DB }));
    const file = files.find(file => Object.values(file.motors).some(ref => resolveDbRow(ref, { catalogue: MOTOR_DB }).dbMatch))!;
    const [id, ref] = Object.entries(file.motors)[0]!;
    const { motor } = await matchImportedMotor(ref, { catalogue: MOTOR_DB, exMotors: [],
      fetchSpec: async (row, delay) => curve(row, delay) });
    const saved = exportCdx1({ ...design, tree: file.tree, motors: { [id]: toOrkMotor(motor!, undefined, () => []) } });
    const reopened = Object.values(importCdx1(saved, { catalogue: MOTOR_DB }).motors)[0];
    expect(reopened?.cdx1SourceEngine).toMatch(/-\d+ {3}\(/);
    expect(reopened?.cdx1SourceEngine).toBe(ref.cdx1SourceEngine);
    expect(motor?.meta.motorId).toBe(resolveDbRow(reopened!, { catalogue: MOTOR_DB }).dbMatch?.motorId);
  });

  it('CDX1-NAMES-1 takes a leading HP- off for AeroTech and Loki only, and Hypertek alone reads the name behind the tank', () => {
    const rows = rasaeroNames.motors as [string, string, number, number][];
    const fits = (a: typeof rows[number], b: typeof rows[number]) => a[2] === b[2] && Math.abs(a[3] - b[3]) < 1;
    // A name that shares its letter and number and its case with another one: only the exact spelling can tell them apart.
    const twin = rows.find(row => row[0] === 'AT' && /^[A-Z]\d+[A-Z]$/.test(row[1])
      && rows.some(other => other !== row && other[0] === 'AT' && fits(other, row) && other[1].startsWith(row[1].slice(0, -1)) && !/\d/.test(other[1][row[1].length - 1] ?? 'x')))!;
    const motor = (manufacturer: string, designation: string, row = twin) => ({ manufacturer, designation, diameter: row[2] / 1000, length: row[3] / 1000 });
    expect(cdx1MotorName(motor('AeroTech', `HP-${twin[1]}`))).toMatchObject({ kind: 'common', entry: { name: twin[1] } });
    const cesaroni = rows.find(row => row[0] === 'CTI' && /^[A-Z]\d+$/.test(row[1]))!;
    expect(cdx1MotorName(motor('Cesaroni', cesaroni[1], cesaroni))).toMatchObject({ kind: 'exact' });
    expect(cdx1MotorName(motor('Cesaroni', `HP-${cesaroni[1]}`, cesaroni))).toEqual({ kind: 'missing' });
    expect(cdx1MotorName(motor('Cesaroni', `440CC076J-${cesaroni[1]}`, cesaroni))).toEqual({ kind: 'missing' });
  });

  it('CDX1-NAMES-1 warns about unchecked names after a failed load, not while the list is still loading', async () => {
    vi.resetModules();
    const fresh = await import('./rasaeroFile.js');
    const motor = { designation: 'Any motor', manufacturer: 'AeroTech', diameter: 0.054, length: 0.3 };
    const save = () => { const notes: string[] = []; return { xml: fresh.exportCdx1({ ...design, motors: { b: motor }, notes }), notes }; };
    expect(fresh.rasaeroMotorNamesReady()).toBe(false);
    expect(save().xml).toContain('<SustainerEngine>Any motor  (AT)</SustainerEngine>');
    expect(save().notes.join(' ')).not.toContain('could not be checked');
    vi.doMock('../data/rasaeroMotorNames.json', () => { throw new Error('offline'); });
    try { await expect(fresh.loadRasaeroMotorNames()).rejects.toThrow('could not be loaded'); }
    finally { vi.doUnmock('../data/rasaeroMotorNames.json'); }
    expect(save().notes.join(' ')).toContain('could not be checked');
  });

  it('CDX1-NAMES-1 explains the different effects of reopening an omitted sustainer or booster', () => {
    const notes: string[] = [];
    const omitted = { designation: 'Unlisted test motor', manufacturer: 'AeroTech', length: 0.2, diameter: 0.02 };
    const launchMotorKg = 0.2;
    const launchMotor = { designation: omitted.designation, launchMassKg: launchMotorKg, lengthM: 0.2, cgXFromFrontM: 0.1 };
    const text = { mass: String, length: String };
    const single = exportCdx1({ ...design, motors: { b: omitted }, notes, launchMassKg: 1.2, launchCgM: 0.4 });
    expect(single).toContain('<SustainerLaunchWt>2.6455</SustainerLaunchWt>');
    const reopened = importCdx1(single);
    const [stage] = reopened.tree.components;
    expect(num(stage!, 'overrideMass', NaN) + launchMotorKg).toBeCloseTo(1.4, 4);
    expect(reconcileIncludedMotor(reopened.tree, stage!.children![0]!.id!, launchMotor, text)).toBeNull();
    expect(notes).toContainEqual(expect.stringMatching(/launch weight in the file already includes it.*its weight counts twice/));
    // The reader says so too, once, and only where the file names no motor.
    expect(reopened.notes.filter(note => note.includes('names no motor for “Sustainer”')))
      .toEqual([expect.stringMatching(/this weight can already include one.*it counts twice/)]);
    const row = MOTOR_DB.find(m => cdx1MotorName(cdx1Motor(m)).kind === 'exact')!;
    const tree = { components: [...design.tree.components, { type: 'stage' as const, children: [
      { type: 'bodytube' as const, id: 'booster', length: 0.5, outerRadius: 0.04 },
    ] }] };
    const stages = [{ mass: 1.2, cg: 0.4 }, { mass: 2.4, cg: 0.65 }];
    notes.length = 0;
    const stacked = exportCdx1({ ...design, tree, motors: { b: cdx1Motor(row), booster: omitted }, launchStages: stages, notes });
    expect(stacked).toContain('<SustainerLaunchWt>2.6455</SustainerLaunchWt>');
    expect(stacked).toContain('<Booster1LaunchWt>5.2911</Booster1LaunchWt>');
    expect(stacked).toContain('<IncludeBooster1>False</IncludeBooster1>');
    const boosterImport = importCdx1(stacked, { catalogue: MOTOR_DB }), boosterTree = boosterImport.tree;
    expect(boosterImport.notes.join(' ')).not.toContain('names no motor for');
    const booster = boosterTree.components[1]!;
    expect(booster.overrideMass).toBeUndefined();
    expect(booster.overrideCGX).toBeUndefined();
    const tube = booster.children![0]!;
    expect(reconcileIncludedMotor(boosterTree, tube.id!, launchMotor, text)).toBeNull();
    tube.motorMount = true; // Enable the reopened mount before picking the motor.
    const rocket = OrkRocket.buildTree(engineTree(boosterTree));
    try {
      const beforeKg = rocket.staticInfo().mass;
      rocket.setMotorById(tube.id!, { ...curve(row, 5), ...omitted, masses: [launchMotorKg, 0.1, 0.1], cgX: 0.1 });
      const afterKg = rocket.staticInfo().mass;
      expect(afterKg - beforeKg).toBeCloseTo(launchMotorKg, 8);
      console.info('CDX1-NAMES-1 booster pick', JSON.stringify({ beforeKg, afterKg }));
    } finally { rocket.release(); }
    expect(notes.filter(note => note.includes(omitted.designation))).toEqual([
      expect.stringMatching(/RASAero flies without this booster.*include the booster and choose its motor.*the app computes the booster’s weight and CG itself/),
    ]);
    expect(notes.join(' ')).not.toContain('no booster engine is exported');
  });

  it('CDX1-NAMES-2 writes and reopens each eligible shipped catalogue entry', () => {
    const counts: Record<string, Record<string, number>> = {};
    const differences: string[] = [];
    let named = 0, reopened = 0, changedDelaySuffix = 0;
    for (const row of MOTOR_DB) {
      const motor = cdx1Motor(row), match = cdx1MotorName(motor);
      counts[row.manufacturerAbbrev] ??= {};
      const tally = counts[row.manufacturerAbbrev]!;
      tally[match.kind] = (tally[match.kind] ?? 0) + 1;
      const notes: string[] = [];
      const xml = exportCdx1({ ...design, motors: { b: motor }, notes });
      if (match.kind === 'missing' || match.kind === 'ambiguous') {
        expect(xml, row.motorId).not.toContain('<SustainerEngine>');
        continue;
      }
      named++;
      const delaySuffix = /-(?:[0-9]+|[Pp])$/;
      if (row.designation.match(delaySuffix)?.[0] !== match.entry.name.match(delaySuffix)?.[0]) changedDelaySuffix++;
      expect(xml, row.motorId).toContain(`<SustainerEngine>${match.entry.name}  (${match.entry.maker})</SustainerEngine>`);
      const ref = Object.values(importCdx1(xml, { catalogue: MOTOR_DB }).motors)[0];
      expect(ref, row.motorId).toBeDefined();
      expect(ref?.manufacturer, row.motorId).toBe(match.entry.maker);
      const { dbMatch, conflict } = resolveDbRow(ref!, { catalogue: MOTOR_DB });
      // The save says it wherever this app would read the name as another motor, or as none.
      const said = notes.filter(note => note.includes('If you open the file here again') && note.includes(`choose the ${row.designation} again`));
      expect(said, `${row.designation}: ${notes.join(' ')}`).toHaveLength(dbMatch?.motorId === row.motorId ? 0 : 1);
      if (said.length) {
        expect(said[0]).toContain(dbMatch ? `loads the ${dbMatch.manufacturerAbbrev} ${dbMatch.designation} for that name` : 'finds no motor for that name');
        expect(checkFormatLoss('cdx1', { ...design, motors: { b: motor }, launch: DEFAULT_CONDITIONS, configs: [],
          activeConfigId: null, measured: { massKg: null, cgM: null }, flightData: {} }).losses).toContain(said[0]);
      }
      if (dbMatch?.motorId === row.motorId) reopened++;
      else differences.push(`${row.manufacturerAbbrev} ${row.designation} [${row.motorId}] -> ${match.entry.name} (${match.entry.maker}) -> ${dbMatch ? `${dbMatch.manufacturerAbbrev} ${dbMatch.designation} [${dbMatch.motorId}]` : conflict ? 'ambiguous app match' : 'no app match'}`);
    }
    expect(reopened).toBeGreaterThan(0);
    expect(reopened + differences.length).toBe(named);
    console.info('CDX1-NAMES-2 round trip', JSON.stringify({ counts, named, reopened, changedDelaySuffix, differences }));
  }, 60_000);
});
