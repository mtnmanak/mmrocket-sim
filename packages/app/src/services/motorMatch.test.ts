import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MotorSpec } from '@online-openrocket/engine';
import { findDbMotor, getCatalogue, MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay, type MotorDbEntry } from './motorDb.js';
import type { OrkMotorRef } from './orkFile.js';
import {
  baseDesignation, stripDelay, loadCatalogueMotor, matchImportedMotor, mountMotorFromDb, refToExportMotor,
  withMountCount, resolveDbRow,
} from './motorMatch.js';
import { exToMotorSpec, parseEng, type ExMotor } from './exMotors.js';
import { toOrkMotor } from './orkExportMotors.js';
import { savedConfigLabel } from '../model/design.js';
import { bundledSimFiles, NoPublishedCurveError } from './thrustcurve.js';
import { INITIAL_UNITS, IMPERIAL_UNITS, noticeQuantity } from '../prefs/units.js';

/** A .ork <motor> block as the importer hands it over. SI: metres, seconds. */
const ref = (over: Partial<OrkMotorRef> = {}): OrkMotorRef => ({
  designation: 'C6',
  manufacturer: 'Estes',
  diameter: 0.018,
  length: 0.07,
  delay: 5,
  ...over,
});

const dbEntry = (over: Partial<MotorDbEntry> = {}): MotorDbEntry => ({
  motorId: 'x', manufacturerAbbrev: 'Estes', designation: 'C6', commonName: 'C6',
  impulseClass: 'C', diameter: 18, length: 70, type: 'SU',
  avgThrustN: 4.7, maxThrustN: 14.1, totImpulseNs: 8.82, burnTimeS: 1.86,
  totalWeightG: 25.5, propWeightG: 12.5, delays: '3,5,7', availability: 'regular',
  ...over,
});

it.each(['K700', 'K700-P', 'K700-10', 'K700P', 'K700-P-14', 'K700-14P'])('discloses both AMW K700 propellants while keeping the existing %s pick', async designation => {
  const rows = getCatalogue().filter(m => m.manufacturerAbbrev === 'AMW' && m.commonName === 'K700');
  expect(rows.length).toBeGreaterThan(1);
  const picked = findDbMotor(designation, undefined, undefined, 'AMW')!;
  const result = await matchImportedMotor(ref({ designation, manufacturer: 'AMW', diameter: 0 }), {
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
      + ' none for it. Import its .eng/.rse via Browse motor database.');
    expect(res.missing).toBe('curve');
  });

  it('says a curve that could not be loaded could not be loaded, and why — not that none exists', async () => {
    const why = 'thrustcurve.org could not be reached for C6 — are you offline? Check the connection and try'
      + ' again, or import the motor\'s .rse/.eng file.';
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
    expect(plugged.motor?.label).toBe('C6-P');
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

describe('mountMotorFromDb / loadCatalogueMotor — the one place a mounted motor is built', () => {
  it('names the motor by designation and delay, P for plugged', () => {
    const ign = { event: 'automatic' as const, delay: 0 };
    expect(mountMotorFromDb(dbEntry(), spec('C6', 5), 5, ign).label).toBe('C6-5');
    expect(mountMotorFromDb(dbEntry(), spec('C6', Infinity), Infinity, ign).label).toBe('C6-P');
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
    expect((await matchImportedMotor(rkt, { fetchSpec: async (m) => spec(m.designation, 10) })).note)
      .toBe('Motor: Cesaroni G115-10 (loaded from the motor database).');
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
      // Wildman_2stage.rkt: Cesaroni catalogues no K1075, and RockSim 11's own
      // motor list has K1075SK under Animal Motor Works only.
      const res = await open(rkt('K1075-SK', 'Cesaroni Technology Inc.', Infinity));
      expect(res.motor?.meta.manufacturer).toBe('AMW');
      expect(res.openNote).toBe('Motor “K1075-SK”: the file names Cesaroni Technology Inc., but it loaded as '
        + 'AMW 2245K1075-P (54 mm [2.126 in], 2245.1 Ns, Skidmark) — the motor the database matched to it. '
        + 'Check it is the motor you fly, or pick another via Browse motor database.');
      // The motor carries it, so applying its configuration says it again.
      expect(res.motor?.openNote).toBe(res.openNote);
      // Not “Cesaroni Technology Inc.” beside “2245K1075-P”: that pair names no
      // motor, and desktop OpenRocket filters on the maker strictly.
      expect(res.motor?.meta.orkManufacturer).toBeUndefined();
    });

    it('one of two motors that match equally well', async () => {
      const res = await open(rkt('H123-SK', 'CTI'));
      expect(res.openNote).toBe('Motor “H123-SK” loaded as Cesaroni H123-12A (29 mm [1.142 in], 176.5 Ns, Skidmark). '
        + 'Another motor matches it as well: Cesaroni H123-14A (38 mm [1.496 in], 232.4 Ns, Skidmark). '
        + 'Check it is the motor you fly, or pick another via Browse motor database.');
      // The file's own maker IS the row's, so it is kept for Save.
      expect(res.motor?.meta.orkManufacturer).toBe('CTI');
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
  const db = dbEntry({ manufacturerAbbrev: 'Cesaroni', designation: '1013J453-16A', commonName: 'J453' });
  const result = await matchImportedMotor(ref({ designation: db.designation, manufacturer: 'Cesaroni', delay: 12 }),
    { findDb: () => db, fetchSpec: async () => spec(db.designation, 12) });
  expect(result.motor?.label).toBe('J453-12');
  expect(result.motor?.meta.label).toBe('J453-12');
  expect(result.note).toContain('Cesaroni J453-12 (loaded');
  expect(result.motor?.spec).toEqual(spec(db.designation, 12));
});

it.each(['F67C', 'F67W'])('the shared mount constructor names %s and unnamed configurations', (designation) => {
  const db = dbEntry({ designation, commonName: 'F67', manufacturerAbbrev: 'AeroTech' });
  const mm = mountMotorFromDb(db, spec(designation, 9), 9, { event: 'automatic', delay: 0 });
  expect(mm.label).toBe(designation + '-9');
  expect(savedConfigLabel({ id: 'A', name: null, isDefault: true, motors: { mount: mm } })).toBe('[' + designation + '-9]');
});
it('an embedded EX import uses its file designation and the selected delay in its note', async () => {
  const ex = parseEng('F67 29 100 9 0.02 0.05 Home\n0 0\n0.5 67\n1 0\n')[0]!;
  const got = await matchImportedMotor(ref({ designation: 'F67', delay: 9, exMotorId: ex.motorId, exDefinition: ex }));
  expect(got.motor?.label).toBe('F67-9');
  expect(got.note).toContain('EX F67-9 (loaded');
  expect(got.motor?.spec).toEqual(exToMotorSpec(ex, 9));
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

  it.each([true, false])('does not choose between two imports, catalogue present: %s', async (withCatalogue) => {
    const ex = enerjet();
    const deps = { catalogue: withCatalogue ? catalogue : [], fetchSpec };
    const before = await matchImportedMotor(fileRef(), { ...deps, exMotors: [] });
    const result = await matchImportedMotor(fileRef(), { ...deps, exMotors: [ex, { ...ex, motorId: ex.motorId + '~2' }] });
    expect(result.motor?.spec).toEqual(before.motor?.spec);
    expect(result.motor?.meta).toEqual(before.motor?.meta);
    const sentence = ' Your imported EX motors include 2 that match it (Enerjet F67 [ex:enerjet-f67]; Enerjet F67 [ex:enerjet-f67~2]); pick one via Browse motor database.';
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
});
