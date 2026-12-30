import { describe, expect, it, vi } from 'vitest';
import { fitsMount, getCatalogue, getCatalogueOverlay, setCatalogueOverlay, MOTOR_DB_DATE } from './motorDb.js';

import {
  MOTOR_DB, allClasses, classLabel, classesFittingMount, diameterClass,
  displayDesignation, flownMotorLabel, motorLabel, filterMotors, findDbMotor, impulseClassesForMount, impulseLetter,
  isAvailable, isBlackPowder,
  manufacturerMatches, manufacturersForMount, matchDbMotor, matchesMotorText, nearestCommonClass, PROPELLANT_CODES,
  propellantsForMount, rangesForMount, sameMotorManufacturer, sortMotors,
} from './motorDb.js';
import type { MotorDbEntry, MotorFilter } from './motorDb.js';
import { labelMotor } from './motorLabels.testSupport.js';

it('keeps Quest black-powder motors distinct from AeroTech', () => {
  const blackPowder = labelMotor('B4-4', 'Quest');
  expect(manufacturerMatches('AeroTech', blackPowder.manufacturerAbbrev, blackPowder.designation)).toBe(false);
  expect(sameMotorManufacturer('AeroTech', blackPowder.manufacturerAbbrev, blackPowder.designation)).toBe(false);
});

it.each(['G80-7T', 'G80-10T', 'G80-13T', 'G80T-14A'])('finds the combined G80T catalogue row by %s', text => {
  const g80t = { ...labelMotor('G80T', 'AeroTech'), commonName: 'G80', delays: '6,7,8,9,10,11,12,13,14' };
  const other = { ...labelMotor('G80NT', 'AeroTech'), commonName: 'G80', delays: '6,10,14' };
  const filter: MotorFilter = { manufacturers: new Set(), classes: new Set(), boreMm: 24, includeOOP: false, text };
  expect(filterMotors(filter, [other, g80t])).toEqual([g80t]);
  expect(matchDbMotor(text, undefined, [other, g80t], 'AeroTech')).toMatchObject({ motor: g80t, tier: 0, rivals: [] });
});

it.each([
  ['F25-6W', 'F25W'], ['E15-PW', 'E15W'], ['C12-4FJ', 'C12'], ['J1265ST', 'J1265T'],
  ['G11-P', 'G11ST'], ['H45W-PS', 'HP-H45W'],
])('Dec21:S1e-g6 finds %s in the names shown by the app', (text, designation) => {
  const filter: MotorFilter = { manufacturers: new Set(), classes: new Set(), boreMm: 152, includeOOP: true, text };
  const maker = text === 'C12-4FJ' ? 'Quest' : 'AeroTech';
  const fixture = { ...labelMotor(designation, maker), delays: '4,6,9',
    ...(designation === 'J1265T' ? { diameter: 54, delayAdjustable: true, delays: '8,14' } : {}) };
  expect(filterMotors(filter, [fixture])).toEqual([fixture]);
});

it('Dec21:S1e-g6 reuses indexed names for each query on a catalogue snapshot', () => {
  const row = { ...labelMotor('F25W', 'AeroTech'), get designation() { return 'F25W'; } };
  const read = vi.spyOn(row, 'designation', 'get');
  const catalogue = [row];
  expect(matchesMotorText(row, 'f25-6w', catalogue)).toBe(true);
  read.mockClear();
  expect(matchesMotorText(row, 'f25-', catalogue)).toBe(true);
  expect(matchesMotorText(row, 'no such motor', catalogue)).toBe(false);
  expect(read).not.toHaveBeenCalled();
});

describe('EXF imported file types', () => {
  it('filters EX by source without affecting catalogue motors or an empty selection', () => {
    const catalogue = { ...MOTOR_DB[0]!, diameter: 18, availability: 'regular' };
    const imported = (['eng', 'rse', 'snapshot'] as const).map(exSource => ({
      ...catalogue, motorId: `ex:${exSource}`, manufacturerAbbrev: 'EX', exSource,
    }));
    const motors = [catalogue, ...imported];
    const filter: MotorFilter = { manufacturers: new Set(), classes: new Set(), boreMm: 18,
      includeOOP: false, text: '', exSources: new Set(['eng']) };
    expect(filterMotors(filter, motors)).toEqual([catalogue, imported[0]]);
    expect(filterMotors({ ...filter, exSources: new Set() }, motors)).toEqual(motors);
    expect(filterMotors({ ...filter, manufacturers: new Set(['EX', catalogue.manufacturerAbbrev]),
      exSources: new Set(['rse', 'snapshot']) }, motors)).toEqual([catalogue, ...imported.slice(1)]);
  });
  it('S1c-b9 sorts EX motors by the maker displayed in the Mfr column', () => {
    const sample = MOTOR_DB[0]!;
    const zulu = { ...sample, designation: 'A1', manufacturerAbbrev: 'EX', realManufacturer: 'Zulu' };
    const alpha = { ...sample, designation: 'B2', manufacturerAbbrev: 'EX', realManufacturer: 'Alpha' };
    expect(sortMotors([zulu, alpha], 'manufacturerAbbrev', 1)).toEqual([alpha, zulu]);
    expect(sortMotors([zulu, alpha], 'manufacturerAbbrev', -1)).toEqual([zulu, alpha]);
  });

  it('puts a small EX library first and keeps every other maker in count/name order', () => {
    const imported: MotorDbEntry = { ...MOTOR_DB[0]!, motorId: 'ex:small', manufacturerAbbrev: 'EX',
      diameter: 18, availability: 'regular', exSource: 'eng' };
    const catalogue = manufacturersForMount(54, false);
    expect(catalogue.filter(m => m.count > 1).length).toBeGreaterThan(2);
    expect(manufacturersForMount(54, false, [...MOTOR_DB, imported]))
      .toEqual([{ abbrev: 'EX', count: 1 }, ...catalogue]);
  });
});

it('r5 original file motors bypass bore only and obey every other filter', () => {
  const motor = { ...MOTOR_DB[0]!, diameter: 54, length: 124, burnTimeS: 2, totImpulseNs: 100, impulseClass: 'G', availability: 'OOP' };
  const base: MotorFilter = { manufacturers: new Set(), classes: new Set(), boreMm: 18,
    includeOOP: true, text: '', fileMotorIds: [motor.motorId] };
  expect(filterMotors(base, [motor])).toEqual([motor]);
  const mismatches: Partial<MotorFilter>[] = [
    { text: 'zzzz-no-such-motor' }, { manufacturers: new Set(['no-such-maker']) },
    { classes: new Set([18]) }, { impulse: new Set(['A']) }, { propellants: new Set(['no-such-propellant']) },
    { maxLengthM: 0.1 }, { burnS: { min: 3, max: null } }, { burnS: { min: null, max: 1 } },
    { impulseNs: { min: 101, max: null } }, { impulseNs: { min: null, max: 99 } },
    { includeOOP: false },
  ];
  for (const mismatch of mismatches) expect(filterMotors({ ...base, ...mismatch }, [motor]), JSON.stringify(mismatch)).toEqual([]);
});

it('CR-4 fits an EX motor even when its diameter class is absent from the catalogue', () => {
  expect(fitsMount(60, { diameter: 40 })).toBe(true);
  expect(fitsMount(38, { diameter: 40 })).toBe(false);
  expect(fitsMount(52, { diameter: 50.8 })).toBe(true);
});

it('CR-5 caches overlay classes by catalogue identity and protects cached answers', () => {
  const before = getCatalogueOverlay();
  try {
    setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '2026-10-17', liveCount: MOTOR_DB.length + 1,
      added: [{ ...MOTOR_DB[0]!, motorId: 'F2-test', diameter: 45 }], changed: [], removed: [], rejected: [] });
    const catalogue = getCatalogue();
    const scan = vi.spyOn(catalogue, 'map');
    try {
      const first = allClasses();
      expect(first).toContain(45);
      first.splice(0);
      expect(allClasses()).toContain(45);
      expect(scan).toHaveBeenCalledTimes(1);
      // A new effective array needs its own scan and must not keep the old overlay class.
      setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: '2026-10-17', liveCount: MOTOR_DB.length + 1,
        added: [{ ...MOTOR_DB[0]!, motorId: 'F2-test-2', diameter: 50.8 }], changed: [], removed: [], rejected: [] });
      expect(allClasses()).toContain(50.8);
      expect(allClasses()).not.toContain(45);
    } finally { scan.mockRestore(); }
  } finally { setCatalogueOverlay(before); }
});

describe('bundled motor database', () => {
  it('is present and substantial', () => {
    expect(MOTOR_DB.length).toBeGreaterThan(1000);
  });

  it('has both regular and OOP motors', () => {
    expect(MOTOR_DB.some((m) => m.availability === 'regular')).toBe(true);
    expect(MOTOR_DB.some((m) => m.availability === 'OOP')).toBe(true);
  });
});

describe('nearestCommonClass (the Scale tool\u2019s question)', () => {
  it('answers "what should I scale to", which diameterClass deliberately does not', () => {
    // diameterClass leaves an odd diameter alone on purpose (it classifies a
    // CATALOGUED motor); nearestCommonClass always names a real casing size.
    expect(diameterClass(45)).toBe(45);
    expect(nearestCommonClass(45)).toBe(38);
    // The Apogee worked example: 18 mm scaled 2.27x.
    expect(nearestCommonClass(40.86)).toBe(38);
  });

  it('rounds a TIE DOWN to the smaller class \u2014 the safe direction', () => {
    // 26.5 is exactly between 24 and 29. A mount slightly too small can be
    // opened out; one too big cannot be made smaller. This is the documented
    // rule and it had no test.
    expect(nearestCommonClass(26.5)).toBe(24);  // exact tie 24/29 -> down
    expect(nearestCommonClass(46)).toBe(38);    // exact tie 38/54 -> down
    expect(nearestCommonClass(46.5)).toBe(54);  // NOT a tie: 7.5 vs 8.5, so up
  });

  it('clamps to the ends rather than inventing a class', () => {
    expect(nearestCommonClass(1)).toBe(6);
    expect(nearestCommonClass(400)).toBe(152);
  });

  it('never returns a size the 75/76 rule would confuse', () => {
    expect(nearestCommonClass(76)).toBe(75);
    expect(classLabel(nearestCommonClass(76))).toBe('75/76');
  });
});

describe('diameter classes', () => {
  it('treats 75 and 76 mm as the same class (AeroTech vs Loki casings)', () => {
    expect(diameterClass(75)).toBe(75);
    expect(diameterClass(76)).toBe(75);
    expect(classLabel(75)).toBe('75/76');
  });

  it('snaps near-common diameters within tolerance', () => {
    expect(diameterClass(38)).toBe(38);
    expect(diameterClass(37.5)).toBe(38);
    expect(diameterClass(29.5)).toBe(29);
  });

  it('leaves genuinely odd diameters as their own class', () => {
    expect(diameterClass(10.5)).toBe(10.5);
    expect(diameterClass(32)).toBe(32);
    expect(diameterClass(64)).toBe(64);
  });

  it('adapter logic: a 38 mm mount fits 38/29/24… but never 54', () => {
    const classes = classesFittingMount(38.5);
    expect(classes).toContain(38);
    expect(classes).toContain(29);
    expect(classes).toContain(24);
    expect(classes).not.toContain(54);
  });

  it('a 75 mm mount accepts 76 mm-labelled motors', () => {
    const fits = filterMotors({
      manufacturers: new Set(), classes: new Set([75]), boreMm: 76,
      includeOOP: true, text: '',
    });
    expect(fits.some((m) => m.diameter === 76)).toBe(true);
    expect(fits.some((m) => m.diameter === 75)).toBe(true);
  });
});

describe('filtering and sorting', () => {
  const base = {
    manufacturers: new Set<string>(), classes: new Set<number>(),
    boreMm: 39, includeOOP: false, text: '',
  };

  it("shows 'occasional' motors without the OOP toggle — they are in production", () => {
    // v0.108. The 2026-09-05 catalogue refresh brought in Jambol's whole line
    // and Ultra's at availability 'occasional', and every filter tested
    // `!== 'regular'`, so 26 motors you can buy were hidden behind "include
    // out-of-production" and read as discontinued. A bore wide enough that
    // every class fits, so the test is about availability and nothing else.
    const shown = filterMotors({ ...base, boreMm: 160, includeOOP: false });
    expect(shown.some((m) => m.availability === 'occasional')).toBe(true);
    expect(shown.some((m) => m.availability === 'OOP')).toBe(false);
    expect(MOTOR_DB.filter((m) => m.availability === 'occasional').length).toBeGreaterThan(0);
  });

  it('hides OOP unless toggled on', () => {
    const without = filterMotors(base);
    const withOOP = filterMotors({ ...base, includeOOP: true });
    expect(withOOP.length).toBeGreaterThan(without.length);
    // 'regular' AND 'occasional' both show by default since v0.108; only OOP hides.
    expect(without.every((m) => m.availability !== 'OOP')).toBe(true);
  });

  it('manufacturer and class toggles narrow the list', () => {
    const only = filterMotors({
      ...base, manufacturers: new Set(['AeroTech']), classes: new Set([29, 38]),
    });
    expect(only.length).toBeGreaterThan(0);
    expect(only.every((m) => m.manufacturerAbbrev === 'AeroTech')).toBe(true);
    expect(only.every((m) => [29, 38].includes(diameterClass(m.diameter)))).toBe(true);
  });

  it('text search matches designation and common name', () => {
    const hits = filterMotors({ ...base, includeOOP: true, text: 'h128' });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((m) =>
      m.designation.toLowerCase().includes('h128') || m.commonName.toLowerCase().includes('h128'),
    )).toBe(true);
  });

  it('sorts by burn time and impulse both directions', () => {
    const list = filterMotors({ ...base, includeOOP: true });
    const byBurn = sortMotors(list, 'burnTimeS', 1);
    expect(byBurn[0]!.burnTimeS).toBeLessThanOrEqual(byBurn[byBurn.length - 1]!.burnTimeS);
    const byImpulse = sortMotors(list, 'totImpulseNs', -1);
    expect(byImpulse[0]!.totImpulseNs).toBeGreaterThanOrEqual(byImpulse[byImpulse.length - 1]!.totImpulseNs);
  });

  it('manufacturersForMount lists only manufacturers with fitting motors', () => {
    const mfrs = manufacturersForMount(18.5, false);
    expect(mfrs.some((m) => m.abbrev === 'Estes')).toBe(true);
    for (const { count } of mfrs) expect(count).toBeGreaterThan(0);
  });

  it('every DB class is reachable through some mount size', () => {
    expect(classesFittingMount(200).length).toBe(allClasses().length);
  });

  it('the cached default answer cannot be corrupted by a caller', () => {
    // allClasses() is derived once for the default argument and handed back as
    // a COPY. Returning the cache itself would work perfectly until the day
    // some caller sorted or spliced the result in place, at which point every
    // later caller — the motor browser's filters, the Scale dialog's fit
    // check — would silently see the mangled list. Nothing mutates it today,
    // which is exactly why the contract needs a test rather than a habit.
    const first = allClasses();
    const expected = [...first];
    first.length = 0;
    first.push(-1);
    expect(allClasses()).toEqual(expected);
    // …and the cache is still the same answer as a fresh uncached derivation.
    expect(allClasses()).toEqual(allClasses(MOTOR_DB.slice()));
  });
});

describe('display designations (the owner\'s cleanup rules)', () => {
  it('strips the Cesaroni total-impulse prefix', () => {
    expect(displayDesignation('381I224-15A', 'Cesaroni')).toBe('I224-15A');
    expect(displayDesignation('10347N10000-P', 'Cesaroni')).toBe('N10000-P');
    expect(displayDesignation('107G83-14A', 'Cesaroni')).toBe('G83-14A');
  });

  it('leaves non-Cesaroni leading digits alone (Estes 1/2A etc.)', () => {
    expect(displayDesignation('1/2A6', 'Estes')).toBe('1/2A6');
    expect(displayDesignation('G80T', 'AeroTech')).toBe('G80T');
  });

  it('strips HP- prefixes regardless of manufacturer', () => {
    expect(displayDesignation('HP-I140W', 'AeroTech')).toBe('I140W');
    expect(displayDesignation('HP-G75M', 'Loki')).toBe('G75M');
  });

  it('every Cesaroni motor in the DB cleans to letter-first', () => {
    for (const m of MOTOR_DB.filter((m) => m.manufacturerAbbrev === 'Cesaroni')) {
      expect(displayDesignation(m.designation, 'Cesaroni')).toMatch(/^[A-O]\d/);
    }
  });
});

describe('findDbMotor (.ork motor matching)', () => {
  it('finds an exact designation (the G80T case from the owner\'s report)', () => {
    const m = findDbMotor('G80T');
    expect(m).not.toBeNull();
    expect(m!.manufacturerAbbrev).toBe('AeroTech');
  });

  it('finds Cesaroni motors by display designation', () => {
    const m = findDbMotor('I224-15A');
    expect(m?.designation).toBe('381I224-15A');
  });

  it('uses the file diameter to disambiguate', () => {
    const m = findDbMotor('G80T', 29);
    expect(m).not.toBeNull();
    expect(Math.abs(m!.diameter - 29)).toBeLessThanOrEqual(1.5);
  });

  it('returns null for fantasy motors', () => {
    expect(findDbMotor('Z9999-XX')).toBeNull();
    expect(findDbMotor('')).toBeNull();
  });

  /**
   * A PREFIX MAY NOT CUT A NUMBER IN TWO (audit 2026-09-23). RockSim's
   * “G115-WT” — Cesaroni's 38 mm G115 — began with AeroTech's 29 mm “G11”, and
   * six RockSim files in the owner's collection opened on the G11: Apogee's
   * Katana-38mm.rkt flew to 0.2 m, and flies 117.0 m on the G115. Every case
   * below is a reference from that collection or the tester uploads, with what
   * the bare prefix used to pick.
   */
  it('never matches by cutting a number in two', () => {
    const des = (d: string, mfr?: string) => findDbMotor(d, undefined, undefined, mfr)?.designation ?? null;
    const g11 = MOTOR_DB.filter(m => m.manufacturerAbbrev === 'AeroTech' && m.commonName === 'G11');
    expect(g11).toHaveLength(1);
    expect(des('G115-WT', 'Cesaroni Technology Inc.')).not.toBe(g11[0]!.designation);
    expect(des('G118-BS', 'CTI')).not.toBe(g11[0]!.designation);
    expect(des('G117WH', 'Cesaroni Technology Inc.')).not.toBe(g11[0]!.designation);
    const bareG11 = labelMotor('G11', 'AeroTech');
    const catalogue = [...MOTOR_DB.filter(m => m.manufacturerAbbrev === 'Cesaroni'), bareG11];
    expect(matchDbMotor('G119ZZ', undefined, catalogue)).toBeNull();
    expect(des('I800-Vmax', 'Cesaroni Technology Inc.')).not.toBe('I80');   // RATT's
    expect(des('H55', 'unknown')).toBe('H55W');                             // was the 38 mm H550ST
    expect(des('J100', 'HYPER')).toBeNull();                                // was Loki's J1000-LW
    // The catalogue's own short common names now find their own rows.
    expect(des('G8', 'AeroTech')).toBe('G8ST');                             // was the G80T
    expect(des('H13', 'AeroTech')).toBe('H13ST');                           // was the H130W
    expect(des('I59', 'AeroTech')).toBe('I59WN');                           // was the I599N
  });

  it('still takes a delay or propellant suffix on either side', () => {
    expect(findDbMotor('h128')?.designation).toBe('H128W');
    expect(findDbMotor('H128W-14A')?.designation).toBe('H128W');
    expect(findDbMotor('I224-15A')?.designation).toBe('381I224-15A');
    expect(findDbMotor('G80T-7', 29, undefined, 'AeroTech')?.designation).toBe('G80T');
    // A delay glued to AeroTech's propellant letter: the cut falls between a
    // letter and a digit, not inside a number. The first form of the guard
    // barred ANY digit after the cut and lost these (review of the audit).
    expect(findDbMotor('H128W14A', undefined, undefined, 'AeroTech')?.designation).toBe('H128W');
    expect(findDbMotor('H128W14')?.designation).toBe('H128W');
    // Nor may a bare impulse letter begin a designation: it has no number to cut.
    expect(findDbMotor('H')).toBeNull();
  });

  /**
   * BY COMMON NAME AND PROPELLANT (audit 2026-09-23). Cesaroni's catalogue
   * designation carries no propellant, so a file's “G115-WT” found nothing once
   * it stopped finding the G11. Every reference below is from the owner's
   * RockSim collection or the tester uploads.
   */
  describe('a Cesaroni motor named by common name and propellant code', () => {
    const find = (d: string, mfr = 'Cesaroni Technology Inc.') => findDbMotor(d, undefined, undefined, mfr);

    it('finds the one the file names — dash, no dash, spelled out, with a delay', () => {
      expect(find('G115-WT')?.designation).toBe('141G115-13A');         // Katana-38mm.rkt, 38 mm White Thunder
      expect(find('G118-BS', 'CTI')?.designation).toBe('159G118-15A');
      expect(find('G118BS')?.designation).toBe('159G118-15A');
      expect(find('G117WH')?.designation).toBe('142G117-11A');          // White
      expect(find('I800-Vmax')?.designation).toBe('419I800-15A');
      expect(find('H125-Classic', 'CTI')?.designation).toBe('266H125-12A');
      expect(find('I165 C-Star')?.designation).toBe('518I165-17A');
      expect(find('I165CS')?.designation).toBe('518I165-17A');
      expect(find('H110-WH-14A', 'CTI')?.designation).toBe('269H110-14A');
      expect(find('N2501-WH-P', 'CTI')?.designation).toBe('15227N2501-P'); // ThreeCarbYen-2018.CDX1
      // Cesaroni's own name wins over another maker's bare designation.
      expect(find('G125-RL', 'CTI')?.designation).toBe('159G125-14A');   // was SkyR's G125
    });

    it('picks between two rows of one common name by the propellant, never by catalogue order', () => {
      // Classic 312 Ns and Skidmark 220 Ns: the first-listed took both until now.
      expect(find('H160-CL', 'CTI')?.designation).toBe('312H160-12A');
      expect(find('H160-SK', 'CTI')?.designation).toBe('220H160-14A');
      expect(find('F36-BS', 'CTI')?.designation).toBe('51F36-14A');
      expect(find('F36-SS', 'CTI')?.designation).toBe('41F36-11A');
      expect(find('H255-BS', 'CTI')?.designation).toBe('315H255-14A');
      expect(find('H255-WT', 'CTI')?.designation).toBe('229H255-14A');
    });

    it('matches nothing it cannot confirm: a propellant that disagrees, or none named', () => {
      // The only Cesaroni G69 is Skidmark; the only E31 White Thunder. The
      // first assertion here was `.not.toBe('Cesaroni')`, which passed on
      // SkyR's 29 mm G69 hybrid — what it resolved to in a simulation of five of
      // the owner's files (review of the audit). Nothing is the answer, with
      // the maker or without.
      expect(find('G69-Classic')).toBeNull();
      expect(findDbMotor('G69-Classic')).toBeNull();
      expect(find('E31WH')).toBeNull();
      expect(find('G107WH')).toBeNull();                                // the only G107 is White Thunder
      expect(find('H123A')).toBeNull();                                 // “A” names no propellant
      // AeroTech's glued propellant letter is not a Cesaroni code: F52T stays F52T, never F52C.
      expect(findDbMotor('F52T-8', undefined, undefined, 'AeroTech')?.designation).toBe('F52T');
      // A common name is not cut short of a digit either.
      expect(find('G1150-WT')?.designation).not.toBe('141G115-13A');
    });

    it('reads “DT” as a Dual Thrust propellant, which no common name carries twice', () => {
      // Wildman_2stage.rkt's sustainer: its booster loaded and this did not, so
      // the design flew the booster alone, 2375.5 m against RockSim's 7679.2.
      expect(find('L640-DT')?.designation).toBe('2772L640-P');
      expect(find('L640 Dual Thrust')?.designation).toBe('2772L640-P');
      expect(find('K590-DT')?.designation).toBe('2398K590-15A');
      const dual = new Map<string, number>();
      for (const m of MOTOR_DB.filter((r) => /\/dual thrust$/i.test(r.propInfo ?? ''))) {
        const k = `${m.manufacturerAbbrev} ${m.commonName}`;
        dual.set(k, (dual.get(k) ?? 0) + 1);
      }
      expect([...dual].filter(([, n]) => n > 1)).toEqual([]);
    });

    it('names only propellants the shipped catalogue carries', () => {
      const carried = new Set(MOTOR_DB.map((m) => m.propInfo));
      for (const [code, names] of Object.entries(PROPELLANT_CODES)) {
        for (const name of names) expect(carried.has(name), `${code} → ${name}`).toBe(true);
      }
    });

    /**
     * Loki's and AMW's codes are the ones their OWN designations carry — pinned
     * here, so a catalogue refresh that gives a code a second meaning fails.
     */
    it('reads Loki’s and AMW’s codes as their own designations write them', () => {
      const own = (mfr: string, code: (d: string) => string | undefined) => {
        const seen = new Map<string, Set<string>>();
        for (const m of MOTOR_DB.filter((r) => r.manufacturerAbbrev === mfr && r.propInfo)) {
          const c = code(m.designation)?.toLowerCase();
          if (c) seen.set(c, (seen.get(c) ?? new Set<string>()).add(m.propInfo!));
        }
        return seen;
      };
      const loki = own('Loki', (d) => /([A-Z]{2})$/.exec(d)?.[1]);
      const amw = own('AMW', (d) => /^([A-Z]{2})-\d/.exec(d)?.[1]);
      for (const seen of [loki, amw]) {
        for (const [code, props] of seen) {
          for (const p of props) expect(PROPELLANT_CODES[code], `${code} → ${p}`).toContain(p);
        }
      }
      expect([...loki.keys()].sort()).toEqual(['ct', 'ib', 'lb', 'lc', 'lr', 'lw', 'sf']);
      expect([...amw.keys()].sort()).toEqual(['bb', 'gg', 'rr', 'sk', 'st', 'wt', 'ww']);
    });
  });

  /**
   * THE REVIEW OF AUDIT 2026-09-23. Each case is a reviewer's measured
   * finding, or a reference from the owner's RockSim collection.
   */
  describe('the order of the matches, and what a file’s maker decides', () => {
    const find = (d: string, mfr?: string) => findDbMotor(d, undefined, undefined, mfr);

    it('a propellant after a full designation has to be the row’s own', () => {
      // “F36-11A” is the Smoky Sam's designation; the BS after it is not.
      expect(find('F36-11A-BS', 'Cesaroni')?.designation).toBe('51F36-14A');
      expect(find('H255-14A-BS', 'Cesaroni')?.designation).toBe('315H255-14A');
      expect(find('K650-16A-PK', 'Cesaroni')?.propInfo).toBe('Pink');
      // A row that records no propellant cannot contradict one: Cesaroni's old
      // H153 is the Classic reload the owner's file names — unless it is a
      // hybrid, which burns no solid propellant at all (G69-Classic, above).
      expect(find('H153-Classic', 'Cesaroni Technology Inc.')?.designation).toBe('H153');
    });

    it('a full designation outranks a common name and a propellant', () => {
      // Two Skidmark H123s: the file's “H123-14A” IS the 38 mm one's designation.
      expect(find('H123-14A-SK', 'Cesaroni')?.designation).toBe('232H123-14A');
      expect(find('H123-14A-SK')?.designation).toBe('232H123-14A');
      // Both AeroTech E6s are Blue Thunder; “E6” is the designation of one.
      expect(find('E6 Blue Thunder', 'AeroTech')?.designation).toBe('E6');
      expect(find('E6-RCT Blue Thunder', 'AeroTech')?.designation).toBe('E6-RCT');
    });

    it('a match the letters confirm outranks one they only follow', () => {
      // AeroTech's H135W is a prefix of “H135WH”, but only Cesaroni's H135 is White.
      expect(find('H135WH')?.designation).toBe('217H135-12A');
      expect(find('H135WH', 'unknown')?.designation).toBe('217H135-12A');
      expect(find('K1000SK')?.designation).toBe('SK-54-2550');          // not KBA's K1000S
      expect(find('J280SS')?.designation).toBe('716J280-16A');          // not Kosdon's J280S
    });

    it('the delay a designation names picks between two rows that tie', () => {
      // Only the 38 mm H123 lists a 14 s delay.
      expect(find('H123-SK-14A', 'Cesaroni')?.designation).toBe('232H123-14A');
    });

    it('with nothing to pick between two, takes the first and says there were two', () => {
      // Pinned: all seven corpus references to H123-SK are the 29 mm motor
      // (stored burnout 1.53 s, the end of 176H123-12A's curve), and an overlay
      // marking it out of production would otherwise flip them silently.
      const got = matchDbMotor('H123-SK', undefined, undefined, 'CTI')!;
      expect(got.motor.designation).toBe('176H123-12A');
      expect(got.rivals.map((m) => m.designation)).toEqual(['232H123-14A']);
      expect(matchDbMotor('G115-WT', undefined, undefined, 'Cesaroni Technology Inc.')!.rivals).toEqual([]);
    });

    it('separators between letters do not make two designations', () => {
      // Loki writes “M900-LR” and “K527LR”; RockSim files write the other.
      expect(find('M900LR', 'Loki')?.designation).toBe('M900-LR');     // was RATT's 64 mm M900 hybrid, +18 % impulse
      expect(find('G80LW', 'Loki')?.designation).toBe('G80-LW');       // was Estes's G80
      expect(find('J525LW', 'Loki')?.designation).toBe('J525-LW');
      expect(find('J326LR', 'Loki')?.designation).toBe('J-326-LR');
      expect(find('K527-LR', 'Loki')?.designation).toBe('K527LR');
      expect(find('K2050-ST', 'Aerotech')?.designation).toBe('K2050ST');
      // …but a dash between two digits is kept: “G115-13A” is no G11513A.
      expect(find('G11513A')).toBeNull();
      // …and so is a slash: AeroTech's “G79W/L” is the single-use LMS motor,
      // “G79W-L” the RMS reload at its long delay (the nozzle database's row).
      expect(find('G79W-L', 'AeroTech')?.designation).toBe('G79W');
      expect(find('G79W/L', 'AeroTech')?.designation).toBe('G79W/L');
    });

    it('a maker that catalogues the common name keeps the reference', () => {
      // An exact designation from another maker used to win: bare “G69” filed
      // under Cesaroni resolved to SkyR's 29 mm hybrid, and “J270” under
      // Hypertek to Ellis's.
      expect(find('G69', 'Cesaroni')?.designation).toBe('117G69-14A');
      expect(find('J270', 'Hypertek')?.manufacturerAbbrev).toBe('Hypertek');
      expect(find('G80', 'A')?.designation).toBe('G80T');               // OpenRocket's “A” is AeroTech
      // A maker with that common name but no row the rest agrees with: nothing.
      expect(find('M3000LR', 'Loki')).toBeNull();                       // Loki's only M3000 is Loki White
      // The file's maker's ONLY row of that name, the rest unread: taken.
      expect(find('G80NBT', 'Aerotech')?.designation).toBe('G80T');
      expect(matchDbMotor('G80NBT', undefined, undefined, 'Aerotech')!.tier).toBe(4);
      // …and never by common name without the maker (then Estes's “G80” is a
      // designation the name begins with, tier 3, as before), nor where the
      // maker has two: AMW's K700 is Black Bear and Blue Baboon at one impulse.
      expect(matchDbMotor('G80NBT')!.tier).toBe(3);
      expect(find('K700XX', 'AMW')).toBeNull();
      // A maker with no such common name falls through to whoever has it.
      expect(find('K1075-SK', 'Cesaroni Technology Inc.')?.designation).toBe('2245K1075-P');
      expect(find('J240-RL', 'AeroTech')?.designation).toBe('806J240-16A');
    });

    it('pairs OpenRocket’s own names for the makers', () => {
      for (const [file, abbrev] of [['CSR', 'Cesaroni'], ['CS', 'Cesaroni'], ['HT', 'Hypertek'],
        ['AT', 'AeroTech'], ['A-RMS', 'AeroTech'], ['AT-RCS', 'AeroTech'], ['RCS-AT', 'AeroTech'],
        ['EM', 'Ellis'], ['AW', 'AMW'], ['LR', 'Loki'], ['RTW', 'RATT'], ['SRS', 'SkyR'],
        ['Kosdon by AeroTech', 'KBA']] as const) {
        expect(manufacturerMatches(file, abbrev), `${file} → ${abbrev}`).toBe(true);
      }
      // …and none of the short ones pairs with a maker it is not.
      expect(manufacturerMatches('CS', 'Contrail')).toBe(false);
      expect(manufacturerMatches('AT', 'Apogee')).toBe(false);
      // Four of the owner's files name Cesaroni's I170 under “CSR”, which
      // resolved to AeroTech's 54 mm I170G; eight Public Missiles 54 mm designs
      // name Hypertek's J150 under “HT”, which resolved to Cesaroni's 38 mm J150.
      expect(find('I170', 'CSR')?.designation).toBe('382I170-14A');
      expect(find('J150', 'HT')?.manufacturerAbbrev).toBe('Hypertek');
      expect(find('J250', 'HT')?.manufacturerAbbrev).toBe('Hypertek');
    });
  });
});

/**
 * THE SECOND REVIEW OF AUDIT 2026-09-23. Each case is a reviewer's measured
 * finding: a spelling the matcher lost, or never had.
 */
describe('findDbMotor — the second review of the audit', () => {
  const find = (d: string, mfr?: string) => findDbMotor(d, undefined, undefined, mfr);

  /**
   * RockSim's own EngineCode for a Cesaroni reload puts the total impulse
   * first. 38 such references in 30 of the owner's files (LOC MAGNUM 329.rkt,
   * Katana-38mm.rkt, Peregrine.rkt, Wildman/Demon98.ork …) matched nothing.
   */
  it('Dec21:S1e-7 reads RockSim’s impulse-first Cesaroni form and holds the row to the impulse it states', () => {
    expect(find('217-H135-WH-12A', 'CTI')?.designation).toBe('217H135-12A');
    expect(find('24-E22-SS-13A', 'CTI')?.designation).toBe('24E22-13A');
    expect(find('819-J354-WH-16A', 'Cesaroni Technology')?.designation).toBe('819J354-16A');
    expect(find('949-J150-MY-P')?.designation).toBe('949J150-P');
    // A row whose own designation carries the prefix first: not SkyR's 128 Ns
    // G69 hybrid, within 10 % of 117 Ns and exactly “G69”.
    expect(find('117-G69')?.designation).toBe('117G69-14A');
    expect(find('217H135-WH-12A', 'CTI')?.designation).toBe('217H135-12A');   // glued
    // The impulse picks between two rows of one common name.
    expect(find('176-H123-SK-12A', 'CTI')?.designation).toBe('176H123-12A');
    expect(find('232-H123-SK-14A', 'CTI')?.designation).toBe('232H123-14A');
    // …and one that disagrees with it matches nothing.
    expect(find('300-H135-WH-12A', 'CTI')).toBeNull();
    // Dec21:S1e-7: an overflowing value is not evidence for any impulse class.
    const sample = { ...labelMotor('217H135-12A', 'Cesaroni'), commonName: 'H135',
      propInfo: 'White', totImpulseNs: 216.7 };
    expect(matchDbMotor('217-H135-WH-12A', undefined, [sample], 'CTI')?.motor).toBe(sample);
    expect(matchDbMotor(`${'9'.repeat(309)}-H135-WH-12A`, undefined, [sample], 'CTI')).toBeNull();
    // Unchanged: White is not White Thunder, and AeroTech's H135W is not White.
    expect(find('26-E31-WH-15A', 'CTI')).toBeNull();
    expect(find('217-H135-WH-12A', 'AT')?.designation).toBe('217H135-12A');
  });

  /**
   * KBA and Kosdon each catalogue an I170. “A maker that catalogues the common
   * name keeps the reference” sent “I170S” under Kosdon to Kosdon's Dirty
   * Harry I170DH, 433 Ns against the 374 of KBA's I170S — the designation the
   * file wrote — and “I170DH” under KBA the other way.
   */
  it('another maker’s exact designation beats the file’s maker’s guess', () => {
    expect(find('I170S', 'Kosdon')?.manufacturerAbbrev).toBe('KBA');
    expect(find('I170S-P', 'KOSDON/AT')?.manufacturerAbbrev).toBe('KBA');
    expect(find('I170-S', 'KOS')?.manufacturerAbbrev).toBe('KBA');
    expect(find('I170DH', 'KBA')?.designation).toBe('I170DH');
    expect(find('I170DH-11', 'K-AT')?.designation).toBe('I170DH');
    expect(find('I170-11', 'KBA')?.designation).toBe('I170DH');     // the only I170 with an 11 s delay
    // One maker to a file, as to desktop OpenRocket: the open says nothing of it.
    expect(manufacturerMatches('Kosdon', 'KBA')).toBe(true);
    expect(manufacturerMatches('KBA', 'Kosdon')).toBe(true);
    expect(manufacturerMatches('Klima', 'KBA')).toBe(false);
    // A bare common name is both, and said to be.
    const both = matchDbMotor('I170', undefined, undefined, 'Kosdon by AeroTech')!;
    expect([both.motor, ...both.rivals].map((m) => m.designation).sort()).toEqual(['I170DH', 'I170S']);
    // Another maker's exact designation beats the file's maker's tier-4 guess
    // outside that family too: AeroTech's H135W, not Cesaroni's H135 White.
    expect(find('H135W', 'Cesaroni')?.manufacturerAbbrev).toBe('AeroTech');
    // The guess stands where nobody else's row IS the designation.
    expect(find('G80NBT', 'Aerotech')?.designation).toBe('G80T');
    expect(find('G69', 'Cesaroni')?.designation).toBe('117G69-14A');
    expect(find('G69-Classic', 'Cesaroni')).toBeNull();
  });

  /**
   * Only a designation could take a delay, so a common name followed by one
   * matched nothing unless the digit split the first audit removed made it a
   * prefix (“i150-1” of “i150-11a”) — and the removal lost those too.
   */
  it('takes a common name followed by a delay alone, after a designation followed by one', () => {
    expect(find('I150-1', 'Cesaroni Technology Inc.')?.designation).toBe('465I150-11A');
    expect(find('I150-1')?.designation).toBe('465I150-11A');     // was Ellis's 38 mm I150
    expect(find('H42-1', 'CTI')?.designation).toBe('186H42-10A');
    expect(find('D10-3', 'AeroTech')?.designation).toBe('D10W');
    expect(find('L1090-P', 'AeroTech')?.designation).toBe('L1090W');
    expect(find('G115 13A', 'CTI')?.designation).toBe('141G115-13A');
    // A designation and a delay first: Apogee's D10 is “D10”; AeroTech's is D10W.
    expect(find('D10-3')?.manufacturerAbbrev).toBe('Apogee');
    expect(find('B6-4', 'Quest')?.designation).toBe('B6');         // not the B6W
    // …and the maker before either: AeroTech's own G80 is the G80T.
    expect(find('G80-7', 'AeroTech')?.designation).toBe('G80T');
  });

  /**
   * A space between two digits is the common name and a delay, not the dash
   * of a designation that carries one: “A8 3” equalled Quest's out-of-production
   * “A8-3” exactly, and outranked Estes's A8 with nothing on screen.
   */
  it('a space before a delay is not a designation’s dash', () => {
    // Estes's A8 is the designation and the delay; Quest's A8-3 is a common
    // name and a delay, and ranks after it, as it did before the equality.
    expect(find('A8 3')?.manufacturerAbbrev).toBe('Estes');
    expect(find('B4 4')?.manufacturerAbbrev).toBe('Estes');
    // Two rows reached alike are said to be two.
    const l1090 = matchDbMotor('L1090 P')!;
    expect(l1090.motor.designation).toBe('L1090W');                  // was Cesaroni's 75 mm OOP 4815L1090-P
    expect(l1090.rivals.map((m) => m.designation)).toContain('4815L1090-P');
    // The space is a delay separator, so the current Quest B4 family wins.
    const currentQuestB4 = MOTOR_DB.filter(m => m.manufacturerAbbrev === 'Quest' && m.commonName === 'B4'
      && isAvailable(m) && m.delays?.split(',').includes('4'));
    expect(currentQuestB4).toHaveLength(1);
    expect(find('B4 4', 'Quest')).toBe(currentQuestB4[0]);
  });

  it('a catalogue designation with no digit still takes a delay', () => {
    expect(find('MICRO_MAXX_II-1', 'Quest')?.designation).toBe('MICRO_MAXX_II');
    expect(find('MICRO_MAXX_II1', 'Quest')?.designation).toBe('MICRO_MAXX_II');
    expect(find('MICRO_MAXX-1', 'Quest')?.designation).toBe('MICRO_MAXX');
    expect(find('MICRO_MAXX_II black powder')?.designation).toBe('MICRO_MAXX_II');
    expect(find('Micro Maxx II', 'Quest')?.designation).toBe('MICRO_MAXX_II');
    // A bare word still begins nothing.
    expect(find('MICRO', 'Quest')).toBeNull();
  });

  /**
   * RockSim's EngineVendors.dat and RASAero's engine codes, not only
   * OpenRocket's table: most of the corpus is RockSim files.
   */
  it('pairs the makers’ codes RockSim and RASAero write', () => {
    for (const [file, abbrev] of [['A-WL', 'AeroTech'], ['AT-SU', 'AeroTech'], ['AT-EJ', 'AeroTech'],
      ['A-J', 'AeroTech'], ['AT-MWL', 'AeroTech'], ['GM', 'Gorilla'], ['TRM', 'Kosdon'], ['KTRM', 'Kosdon'],
      ['KOS-TRM', 'Kosdon'], ['Kosdon-by-Aerot', 'KBA'], ['Kosdon-by-Aerot', 'Kosdon']] as const) {
      expect(manufacturerMatches(file, abbrev), `${file} → ${abbrev}`).toBe(true);
    }
    // RockSim files A-M under AeroTech and AM under AMW; both read “am”, so it
    // stays with AMW, whose name it begins.
    expect(manufacturerMatches('A-M', 'AeroTech')).toBe(false);
    // Six Public Missiles files name AeroTech's H70 under A-WL: it was RATT's hybrid.
    expect(find('H70', 'A-WL')?.designation).toBe('H70W');
    expect(find('G40', 'A-WL')?.designation).toBe('G40W');           // was Estes's G40
    expect(find('E15', 'A-WL')?.manufacturerAbbrev).toBe('AeroTech'); // was RV's E15
  });
});

/**
 * THE THIRD REVIEW OF AUDIT 2026-09-23: lookups the self-match sweep found
 * resolving to their own row at v0.138 (db35f1f) that the first two reviews
 * lost. Each is back on the row v0.138 gave it.
 */
describe('findDbMotor — the third review of the audit', () => {
  const find = (d: string, mfr?: string) => findDbMotor(d, undefined, undefined, mfr);

  /**
   * A name for Kosdon or KBA pairs with both (second review), and catalogue
   * order then gave a bare “I170” under Kosdon to KBA's I170S (374 Ns, no
   * propellant recorded) where v0.138 found Kosdon's own I170DH (433 Ns). The
   * maker the file names outright wins the tie; the other is named beside it.
   */
  it('a bare I170 is the named maker’s, with the other maker’s named beside it', () => {
    for (const mfr of ['Kosdon', 'KOS', 'KOSDON/AT', 'KOSDON/AEROTECH', 'Kosdon by AeroTech', 'Kosdon-by-Aerot', 'TRM']) {
      const m = matchDbMotor('I170', undefined, undefined, mfr)!;
      expect(m.motor.designation, mfr).toBe('I170DH');
      expect(m.rivals.map((r) => r.designation), mfr).toEqual(['I170S']);
    }
    for (const mfr of ['KBA', 'K-AT']) expect(find('I170', mfr)?.designation, mfr).toBe('I170S');
    // Still one maker to the open note.
    expect(manufacturerMatches('Kosdon by AeroTech', 'KBA')).toBe(true);
    expect(manufacturerMatches('Kosdon-by-Aerot', 'KBA')).toBe(true);
  });

  it('reads AeroTech’s G142 with its numeric propellant glued on', () => {
    expect(find('G1428222ALF')?.designation).toBe('G142');
    expect(find('G1428222ALF', 'AeroTech')?.designation).toBe('G142');
    // Only the whole of the row's own propellant: a number cut short is refused.
    expect(find('G1428222')).toBeNull();
    expect(find('G115-WT')?.designation).toBe('141G115-13A');
  });

  /**
   * RockSim writes AeroTech as “A-M”, which reads as AMW's “AM”, and AMW
   * catalogues an I285, K535, K560, K700, L1300, M1350 and M1850: “a maker that
   * catalogues the common name keeps the reference” shut AeroTech's row out
   * even where the reference spells out a propellant only it carries.
   */
  it('a propellant written out that the maker’s rows contradict lets another maker’s row in', () => {
    for (const [ref, des] of [['I285Redline', 'I285R'], ['K560WhiteLightning', 'K560W'],
      ['K700WhiteLightning', 'K700W'], ['L1300Redline', 'L1300R'], ['M1850WhiteLightning', 'M1850W'],
      ['K535WhiteLightning', 'HP-K535W'], ['M1350WhiteLightning', 'M1350W']] as const) {
      expect(find(ref, 'A-M')?.designation, ref).toBe(des);
    }
    // The maker's own propellant keeps its row.
    expect(find('I285-GG', 'A-M')?.designation).toBe('GG-38-390');
    // A complete exact impulse-prefix identity can override the maker; nobody's G69 is Classic.
    expect(find('217-H135-WH-12A', 'AT')?.designation).toBe('217H135-12A');
    expect(find('G69-Classic', 'Cesaroni')).toBeNull();
  });
});

/**
 * v0.081 filters (owner, 2026-08-30): impulse class first — "often users want
 * to just be able to see H motors" — plus a fits-my-rocket length cut and
 * propellant, the last folded behind "All filters".
 */
describe('impulse-class filtering', () => {
  const base = { manufacturers: new Set<string>(), classes: new Set<number>(), text: '' };

  it('reads the letter off the catalog class, ignoring case and padding', () => {
    expect(impulseLetter({ impulseClass: 'H' } as never)).toBe('H');
    expect(impulseLetter({ impulseClass: ' i ' } as never)).toBe('I');
    expect(impulseLetter({ impulseClass: '' } as never)).toBe('');
    expect(impulseLetter({} as never)).toBe('');
  });

  it('offers the classes that actually fit a 29 mm mount, with counts', () => {
    const cs = impulseClassesForMount(29, false);
    expect(cs.length).toBeGreaterThan(2);
    expect(cs.map((c) => c.letter)).toEqual([...cs.map((c) => c.letter)].sort());
    expect(cs.every((c) => c.count > 0)).toBe(true);
    // A 29 mm mount is squarely H/I territory.
    expect(cs.some((c) => c.letter === 'H' || c.letter === 'I')).toBe(true);
  });

  it('returns only the chosen class', () => {
    const got = filterMotors({ ...base, impulse: new Set(['H']), boreMm: 29, includeOOP: false });
    expect(got.length).toBeGreaterThan(0);
    expect(got.every((m) => impulseLetter(m) === 'H')).toBe(true);
  });

  it('an empty class set means all of them', () => {
    const all = filterMotors({ ...base, boreMm: 29, includeOOP: false });
    const empty = filterMotors({ ...base, impulse: new Set(), boreMm: 29, includeOOP: false });
    expect(empty.length).toBe(all.length);
  });
});

describe('the "only motors that fit" length cut', () => {
  const base = { manufacturers: new Set<string>(), classes: new Set<number>(), text: '' };

  it('drops motors longer than the stated room, keeping the rest', () => {
    const all = filterMotors({ ...base, boreMm: 29, includeOOP: false });
    const fits = filterMotors({ ...base, boreMm: 29, includeOOP: false, maxLengthM: 0.15 });
    expect(fits.length).toBeGreaterThan(0);
    expect(fits.length).toBeLessThan(all.length);
    // Catalog lengths are millimetres.
    expect(fits.every((m) => m.length <= 150 + 1e-6)).toBe(true);
  });

  it('null means no length filtering at all — the browser flags instead', () => {
    const all = filterMotors({ ...base, boreMm: 29, includeOOP: false });
    const nulled = filterMotors({ ...base, boreMm: 29, includeOOP: false, maxLengthM: null });
    expect(nulled.length).toBe(all.length);
  });

  it('keeps a motor exactly at the limit', () => {
    const one = filterMotors({ ...base, boreMm: 29, includeOOP: false })
      .reduce((a, b) => (a.length > b.length ? a : b));
    const got = filterMotors({ ...base, boreMm: 29, includeOOP: false, maxLengthM: one.length / 1000 });
    expect(got.some((m) => m.designation === one.designation)).toBe(true);
  });
});

describe('propellant filtering', () => {
  const base = { manufacturers: new Set<string>(), classes: new Set<number>(), text: '' };

  it('offers propellants commonest first', () => {
    const ps = propellantsForMount(29, false);
    expect(ps.length).toBeGreaterThan(1);
    for (let i = 1; i < ps.length; i++) expect(ps[i - 1]!.count).toBeGreaterThanOrEqual(ps[i]!.count);
  });

  it('returns only the chosen propellant', () => {
    const top = propellantsForMount(29, false)[0]!;
    const got = filterMotors({ ...base, propellants: new Set([top.name]), boreMm: 29, includeOOP: false });
    expect(got.length).toBe(top.count);
    expect(got.every((m) => (m.propInfo ?? '').trim() === top.name)).toBe(true);
  });
});

/**
 * Burn-time and impulse windows (owner, 2026-08-30b): "show me motors that
 * have a burn time from 0.0sec - 2.4sec". Typed bounds rather than sliders —
 * the impulse span for one mount runs three orders of magnitude, which no
 * two-ended slider handles usefully.
 */
describe('burn-time and impulse windows', () => {
  const base = { manufacturers: new Set<string>(), classes: new Set<number>(), text: '' };
  const all = () => filterMotors({ ...base, boreMm: 29, includeOOP: false });

  it("reports the span the mount's motors actually cover", () => {
    const r = rangesForMount(29, false)!;
    expect(r).not.toBeNull();
    expect(r.burnS[0]).toBeGreaterThan(0);
    expect(r.burnS[1]).toBeGreaterThan(r.burnS[0]);
    expect(r.impulseNs[1]).toBeGreaterThan(r.impulseNs[0]);
  });

  it('keeps only motors inside a burn-time window, inclusive', () => {
    const got = filterMotors({ ...base, boreMm: 29, includeOOP: false, burnS: { min: 0, max: 2.4 } });
    expect(got.length).toBeGreaterThan(0);
    expect(got.length).toBeLessThan(all().length);
    expect(got.every((m) => m.burnTimeS <= 2.4 + 1e-9)).toBe(true);
  });

  it('takes one bound on its own', () => {
    const lo = filterMotors({ ...base, boreMm: 29, includeOOP: false, burnS: { min: 3, max: null } });
    expect(lo.every((m) => m.burnTimeS >= 3 - 1e-9)).toBe(true);
    expect(lo.length).toBeGreaterThan(0);
    const hi = filterMotors({ ...base, boreMm: 29, includeOOP: false, impulseNs: { min: null, max: 200 } });
    expect(hi.every((m) => m.totImpulseNs <= 200 + 1e-9)).toBe(true);
  });

  it('two null bounds filter nothing', () => {
    const got = filterMotors({
      ...base, boreMm: 29, includeOOP: false,
      burnS: { min: null, max: null }, impulseNs: { min: null, max: null },
    });
    expect(got.length).toBe(all().length);
  });

  it('combines with the class filter rather than replacing it', () => {
    const got = filterMotors({
      ...base, boreMm: 29, includeOOP: false,
      impulse: new Set(['H']), burnS: { min: 0, max: 1.5 },
    });
    expect(got.every((m) => impulseLetter(m) === 'H' && m.burnTimeS <= 1.5 + 1e-9)).toBe(true);
  });
});

/**
 * WHAT LIGHTS OFF AN EJECTION CHARGE. Pinned against live catalogue rows so a
 * refresh that recapitalises or restyles the propellant field turns this red
 * rather than silently moving 58 motors onto electronic ignition.
 */
describe('isBlackPowder', () => {
  it('recognises the catalogue spelling', () => {
    expect(isBlackPowder({ propInfo: 'black powder' })).toBe(true);
  });

  it('survives a recapitalisation or stray whitespace upstream', () => {
    expect(isBlackPowder({ propInfo: 'Black Powder' })).toBe(true);
    expect(isBlackPowder({ propInfo: '  BLACK POWDER  ' })).toBe(true);
    expect(isBlackPowder({ propInfo: 'blackpowder' })).toBe(true);
  });

  it('is false for a composite trade name, whatever the motor size', () => {
    // The whole point of the change: an AeroTech E is well under the old
    // high-power line and still cannot be lit by an ejection charge.
    expect(isBlackPowder({ propInfo: 'Blue Thunder' })).toBe(false);
    expect(isBlackPowder({ propInfo: 'White Lightning' })).toBe(false);
    expect(isBlackPowder({ propInfo: 'composite' })).toBe(false);
  });

  it('is false, not throwing, when the catalogue records nothing', () => {
    // 223 of the 1,156 shipped rows are in this state.
    expect(isBlackPowder({})).toBe(false);
    expect(isBlackPowder({ propInfo: '' })).toBe(false);
    expect(isBlackPowder({ propInfo: '   ' })).toBe(false);
  });
});

/**
 * WHAT LIGHTS OFF AN EJECTION CHARGE. Pinned against live catalogue spellings
 * so a refresh that recapitalises or restyles the propellant field turns this
 * red rather than silently moving 58 motors onto electronic ignition.
 */
describe('isBlackPowder', () => {
  it('recognises the catalogue spelling', () => {
    expect(isBlackPowder({ propInfo: 'black powder' })).toBe(true);
  });

  it('survives a recapitalisation or stray whitespace upstream', () => {
    expect(isBlackPowder({ propInfo: 'Black Powder' })).toBe(true);
    expect(isBlackPowder({ propInfo: '  BLACK POWDER  ' })).toBe(true);
    expect(isBlackPowder({ propInfo: 'blackpowder' })).toBe(true);
  });

  it('is false for a composite trade name, whatever the motor size', () => {
    // The whole point of the change: an AeroTech E is well under the old
    // high-power line and still cannot be lit by an ejection charge.
    expect(isBlackPowder({ propInfo: 'Blue Thunder' })).toBe(false);
    expect(isBlackPowder({ propInfo: 'White Lightning' })).toBe(false);
    expect(isBlackPowder({ propInfo: 'composite' })).toBe(false);
  });

  it('is false, not throwing, when the catalogue records nothing', () => {
    // 223 of the 1,156 shipped rows are in this state.
    expect(isBlackPowder({})).toBe(false);
    expect(isBlackPowder({ propInfo: '' })).toBe(false);
    expect(isBlackPowder({ propInfo: '   ' })).toBe(false);
  });
});

describe('motorLabel', () => {
  const aeroTechRow = (designation: string, delayAdjustable?: boolean): MotorDbEntry => ({
    motorId: designation, designation, manufacturerAbbrev: 'AeroTech', commonName: designation,
    impulseClass: 'F', length: 100, diameter: 29, avgThrustN: 25, totImpulseNs: 50, burnTimeS: 2,
    totalWeightG: 80, propWeightG: 35, availability: 'regular', type: 'SU', delays: '4,7', delayAdjustable,
  });

  it('retains the adjustable suffix when it distinguishes different same-maker motors', () => {
    const base = aeroTechRow('G72DM', true);
    const suffixed = aeroTechRow('G72DM-14A', true);
    const catalogue = [base, suffixed];
    expect(flownMotorLabel(base, 8, catalogue)).toBe('G72DM');
    expect(flownMotorLabel(suffixed, 8, catalogue)).toBe('G72DM-14A');
  });

  it('qualifies a Loadable motor only when the same maker emits its purchase name', () => {
    const singleUse = aeroTechRow('F23FJ');
    const loadable = aeroTechRow('F23FJ/L');
    const catalogue = [singleUse, loadable];
    expect(motorLabel(singleUse, 7, {}, catalogue)).toBe('F23-7FJ');
    expect(motorLabel(loadable, 7, {}, catalogue)).toBe('F23-7FJ (Loadable)');
    expect(motorLabel(loadable, 7, {}, [loadable])).toBe('F23-7FJ');
  });

  it.each([undefined, null, NaN, -Infinity, '5', {}])('does not invent a plugged motor for an invalid delay %j', delay => {
    expect(motorLabel({ designation: 'H123' }, delay as number)).toBe('H123 (unknown delay)');
  });
  it('keeps colliding legacy prefixes without changing their delay spelling', () => {
    const one = { ...aeroTechRow('176H123-12A'), manufacturerAbbrev: 'Cesaroni', type: 'reload' };
    const two = { ...one, motorId: 'two', designation: '232H123-14A' };
    const other = { ...one, motorId: 'other', designation: '1013J453-16A' };
    const catalogue = [one, two, other];
    expect(catalogue.map(m => motorLabel(m, 9, {}, catalogue))).toEqual(['176H123-9', '232H123-9', 'J453-9']);
  });

  it.each([[0, false], [7, false], [Infinity, false], [9, true]] as const)(
    'distinguishes fixed and adjustable fixture identities at delay %s (auto %s)', (delay, autoDelay) => {
      const names = ['F23FJ', 'F23FJ/L', 'G77R/L', 'G77R', 'HP-I65W', 'I65W'];
      const rows = names.map(name => ({ ...aeroTechRow(name, false), type: name === 'G77R' ? 'reload' : 'SU' }));
      const labels = rows.map(m => motorLabel(m, delay, { autoDelay }, rows));
      expect(new Set(labels).size).toBe(names.length);
      for (const label of labels) expect(label).not.toMatch(/^(.+) \(\1\)$/);
    },
  );

  it('limits clashes to different ids of the same maker and leaves EX labels alone', () => {
    const entry = { ...aeroTechRow('176H123-12A'), manufacturerAbbrev: 'Cesaroni', type: 'reload' };
    const other = { ...entry, motorId: 'other', designation: '232H123-14A' };
    expect(motorLabel(entry, 9, {}, [entry, { ...other, manufacturerAbbrev: 'Other' }])).toBe('H123-9');
    expect(motorLabel(entry, 9, {}, [entry, { ...other, motorId: entry.motorId }])).toBe('H123-9');
    expect(motorLabel(entry, 9, {}, [entry, { ...entry, motorId: 'identical-raw' }])).toBe('H123-9');
    const ex = { ...entry, manufacturerAbbrev: 'EX', designation: 'HP-H45W' };
    expect(motorLabel(ex, 9, {}, [ex, { ...other, manufacturerAbbrev: 'EX', designation: 'H45W' }])).toBe('H45W-9');
  });

  it('indexes each catalogue snapshot only once', () => {
    const entry = { ...aeroTechRow('176H123-12A'), manufacturerAbbrev: 'Cesaroni', type: 'reload' };
    const other = { ...entry, motorId: 'other', designation: '232H123-14A' };
    let reads = 0;
    const catalogue = [entry, { ...other, get designation() { reads++; return other.designation; } }];
    expect(motorLabel(entry, 9, {}, catalogue)).toBe('176H123-9');
    const indexReads = reads;
    expect(indexReads).toBeGreaterThan(0);
    expect(motorLabel(entry, Infinity, {}, catalogue)).toBe('176H123-P');
    expect(reads).toBe(indexReads);
    expect(motorLabel(entry, 9, {}, [entry])).toBe('H123-9');
  });

  it.each([
    ['AeroTech', 'F67C', 9, false, 'F67-9C'],
    ['AeroTech', 'F67W', 9, false, 'F67-9W'],
    ['AeroTech', 'D10W', Infinity, false, 'D10W (Custom simulation, plugged)'],
    ['AeroTech', 'D10W', 5, true, 'D10W (auto delay)'],
    ['AeroTech', 'L2775ST-PS', Infinity, false, 'L2775ST-PS'],
    ['AeroTech', 'N1975W-PS', Infinity, false, 'N1975W-PS'],
    ['AeroTech', 'N2700W-PS', Infinity, false, 'N2700W-PS'],
    ['AeroTech', 'N3120X-PS', Infinity, false, 'N3120X-PS'],
    ['AeroTech', 'N4000W-PS', Infinity, false, 'N4000W-PS'],
    ['AeroTech', 'O5500X-PS', Infinity, false, 'O5500X-PS'],
    ['AeroTech', 'N1975W-PS', 9, false, 'N1975W-PS (Custom simulation, 9 s)'],
    ['AeroTech', 'N1975W-PS', Infinity, true, 'N1975W-PS'],
    ['Cesaroni', '1013J453-16A', 12, false, 'J453-12'],
    ['Cesaroni', '10133M795-P', Infinity, false, 'M795-P'],
    ['AeroTech', 'F115SN-12A', 8, false, 'F115SN-8'],
    ['AeroTech', 'E12-RCJ', 4, false, 'E12-RCJ (Custom simulation, 4 s)'],
    ['Quest', 'A8-3', 5, false, 'A8-5'],
    ['ZEVETA', 'ROS-40-5', 3, false, 'ROS-40-3'],
    ['Hypertek', '1685CC098L-L200', 9, false, '1685CC098L-L200-9'],
    ['Contrail', 'G100-PVC', 4, false, 'G100-PVC-4'],
    ['Loki', 'G66-LR', 4, false, 'G66-LR-4'],
    ['AMW', '1025J475-P', Infinity, false, '1025J475-P'],
    ['AMW', 'BB-54-2550', Infinity, false, 'BB-54-2550-P'],
    ['AMW', 'BB-38-390', Infinity, false, 'BB-38-390-P'],
    ['AMW', 'BB-38-640', Infinity, false, 'BB-38-640-P'],
    ['EX', 'F67', 9, false, 'F67-9'],
    ['Loki', 'HP-I140W', 2.5, false, 'I140W-2.5'],
  ])('%s %s at %s s (auto %s) becomes %s', (manufacturerAbbrev, designation, delay, autoDelay, expected) => {
    expect(motorLabel({ manufacturerAbbrev, designation }, delay, { autoDelay })).toBe(expected);
  });
});

describe('configurationMotorLabel (DLY-r8): an unnamed configuration keeps a setting the motor is not sold with', async () => {
  const { configurationMotorLabel, flownMotorLabel, motorLabel } = await import('./motorDb.js');
  const { delayConstraint, delayPolicy, isCustomAdjustableDelay, isSoldDelay } = await import('./motorDelayPolicy.js');
  const catalogue = getCatalogue();
  const named = (m: MotorDbEntry, d: number) => flownMotorLabel(m, d, catalogue) !== undefined;
  // Rows are chosen from the shipped catalogue at run time; no motor or delay is pinned.
  const fixed = catalogue.find(m => { const p = delayPolicy(m);
    return p.kind === 'fixed' && !p.plugged && p.soldDelays.length > 0 && !p.soldDelays.includes(0) && named(m, p.soldDelays[0]!); })!;
  const pluggedOnly = catalogue.find(m => { const p = delayPolicy(m);
    return p.kind === 'fixed' && p.plugged && p.soldDelays.length === 0 && named(m, 0); })!;
  const adjustable = catalogue.find(m => delayPolicy(m).kind === 'adjustable' && isCustomAdjustableDelay(delayConstraint(m), 1) && named(m, 1))!;

  it('finds the three kinds of motor in the shipped catalogue', () => {
    expect([fixed, pluggedOnly, adjustable].every(Boolean)).toBe(true);
  });
  it('a sold delay is the purchase name; an unsold delay and an unsold plug carry the Custom qualifier', () => {
    const sold = delayPolicy(fixed).soldDelays[0]!;
    expect(configurationMotorLabel(fixed, sold, catalogue)).toBe(flownMotorLabel(fixed, sold, catalogue));
    expect(configurationMotorLabel(fixed, 0, catalogue)).toBe(`${flownMotorLabel(fixed, 0, catalogue)} (Custom simulation, 0 s)`);
    expect(isSoldDelay(delayPolicy(fixed), Infinity)).toBe(false);
    expect(configurationMotorLabel(fixed, Infinity, catalogue)).toBe(`${flownMotorLabel(fixed, Infinity, catalogue)} (Custom simulation, plugged)`);
  });
  it('a plugged-only motor flown at 0 s keeps the 0 s; flown plugged it is the purchase name', () => {
    expect(configurationMotorLabel(pluggedOnly, 0, catalogue)).toBe(`${flownMotorLabel(pluggedOnly, 0, catalogue)} (Custom simulation, 0 s)`);
    expect(configurationMotorLabel(pluggedOnly, Infinity, catalogue)).toBe(flownMotorLabel(pluggedOnly, Infinity, catalogue));
  });
  it('an adjustable motor names its model at a setting it allows and qualifies a custom one', () => {
    const shipped = (delayConstraint(adjustable) as { shippedDelay: number }).shippedDelay;
    expect(configurationMotorLabel(adjustable, shipped, catalogue)).toBe(flownMotorLabel(adjustable, shipped, catalogue));
    expect(configurationMotorLabel(adjustable, 1, catalogue)).toBe(motorLabel(adjustable, 1, {}, catalogue));
    expect(configurationMotorLabel(adjustable, 1, catalogue)).toContain('Custom (simulation), 1 s');
  });
  it('an adjustable motor with no verified purchase name still qualifies a custom setting', () => {
    const reload = catalogue.find(m => delayPolicy(m).kind === 'adjustable' && isCustomAdjustableDelay(delayConstraint(m), 1)
      && !named(m, 1))!;
    expect(reload).toBeDefined();
    expect(configurationMotorLabel(reload, 1, catalogue)).toBe(motorLabel(reload, 1, {}, catalogue));
    expect(configurationMotorLabel(reload, 1, catalogue)).toContain('Custom (simulation), 1 s');
  });
  it.each([
    [0, '1/2A2 (Custom simulation, 0 s)'],
    [Infinity, '1/2A2 (Custom simulation, plugged)'],
    [2, '1/2A2-2'], [4, '1/2A2-4'], [6, '1/2A2-6'],
  ])('DLY-r10 uses the legacy model spelling for Apogee 1/2A2 at %s', (delay, label) => {
    const apogee = catalogue.find(m => m.manufacturerAbbrev === 'Apogee' && m.designation === '1/2A2')!;
    expect(flownMotorLabel(apogee, delay, catalogue)).toBeUndefined();
    expect(motorLabel(apogee, delay, {}, catalogue)).toBe(label);
    expect(configurationMotorLabel(apogee, delay, catalogue)).toBe(label);
  });
  it('DLY-r10 uses the bare H128W configuration name at 6 s and qualifies 3 s', () => {
    const rms = catalogue.find(m => m.manufacturerAbbrev === 'AeroTech' && m.designation === 'H128W')!;
    expect(flownMotorLabel(rms, 6, catalogue)).toBeUndefined();
    expect(delayConstraint(rms)).toMatchObject({ kind: 'adjustable', minimumDelay: 4, shippedDelay: 14 });
    expect(delayPolicy(rms).plugged).toBe(false);
    expect(configurationMotorLabel(rms, 6, catalogue)).toBe('H128W');
    expect(configurationMotorLabel(rms, 3, catalogue)).toBe('H128W — Custom (simulation), 3 s');
    expect(motorLabel(rms, 6, {}, catalogue)).toBe('H128W');
    expect(motorLabel(rms, Infinity, {}, catalogue)).toBe('H128W (Custom simulation, plugged)');
    expect(configurationMotorLabel(rms, Infinity, catalogue)).toBe('H128W (Custom simulation, plugged)');
    const soldPlug = { ...rms, delays: '4,6,8,10,P' };
    expect(motorLabel(soldPlug, Infinity, {}, catalogue)).toBe('H128W');
    expect(configurationMotorLabel(soldPlug, Infinity, catalogue)).toBe('H128W');
  });
  it('recognizes Quest D5-P as a distinct plugged-only motor and qualifies an unsold finite setting', () => {
    const motor = catalogue.find(m => m.manufacturerAbbrev === 'Quest' && m.designation === 'D5-P')!;
    expect(delayPolicy(motor)).toMatchObject({ kind: 'fixed', soldDelays: [], plugged: true });
    expect(motorLabel(motor, 5, {}, catalogue)).toBe('D5-P (Custom simulation, 5 s)');
    expect(configurationMotorLabel(motor, 5, catalogue)).toBe('D5-P (Custom simulation, 5 s)');
    expect(configurationMotorLabel(motor, Infinity, catalogue)).toBe('D5-P');
    expect(motorLabel(motor, Infinity, {}, catalogue)).toBe('D5-P');
  });
  it.each([[12, 'J453'], [18, 'J453 — Custom (simulation), 18 s']] as const)(
    'uses the stripped Cesaroni model at %s seconds', (delay, label) => {
      const motor = catalogue.find(m => m.manufacturerAbbrev === 'Cesaroni' && m.designation === '1013J453-16A')!;
      expect(motorLabel(motor, delay, {}, catalogue)).toBe(label);
      expect(configurationMotorLabel(motor, delay, catalogue)).toBe(label);
    });
  it('an unknown delay (auto, not yet resolved) is the purchase name', () => {
    expect(configurationMotorLabel(fixed, NaN, catalogue)).toBe(flownMotorLabel(fixed, NaN, catalogue));
  });
});

it('BX26-16 checks the actual casing within a shared diameter class', () => {
  const motor75 = { ...labelMotor('L100', 'Fixture', '75'), diameter: 75 };
  const motor76 = { ...labelMotor('L200', 'Fixture', '76'), diameter: 76 };
  const filter: MotorFilter = { manufacturers: new Set(), classes: new Set([75]),
    boreMm: 74, includeOOP: true, text: '' };
  expect(fitsMount(74, motor75)).toBe(true);
  expect(fitsMount(74, motor76)).toBe(false);
  expect(fitsMount(75, motor76)).toBe(true);
  expect(classesFittingMount(74, [motor76])).toEqual([]);
  expect(filterMotors(filter, [motor75, motor76])).toEqual([motor75]);
  expect(filterMotors({ ...filter, fileMotorIds: ['76'] }, [motor75, motor76])).toEqual([motor75, motor76]);
});
