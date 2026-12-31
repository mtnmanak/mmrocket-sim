/**
 * Regenerates src/data/nozzles.json — commercial motor NOZZLE geometry, keyed
 * to the bundled motor catalogue.
 *
 * Usage: node packages/app/scripts/build-nozzle-db.mjs [--source "<folder>"] [--loki "<folder>"] [--tmt "<folder>"] [--report] [--allow-exit-changes]
 *
 * WHY THIS EXISTS (2026-09-08). v0.119 added RASAero's pressure-thrust term,
 * F(h) = F_curve(t) + A_exit x (101,325 - P(h)). A_exit is the stage's nozzle
 * exit AREA, and until now the only way to supply it was for the user to type
 * a diameter nobody publishes in a form a simulator can read. Measured on
 * MESOS, that term is worth +75 % of apogee; the nozzle's base-drag half is
 * worth another +12 %. So the number matters, and a user guessing it is a
 * large error in a safety number. AeroTech publish the number — spread across
 * 324 assembly drawings and 33 store pages — so this script reads them.
 *
 * WHERE THE DATA COMES FROM. `docs/RCS Schematics`, AeroTech/RCS's complete
 * published document set (1,074 files), downloaded by the owner on
 * 2026-09-08. That folder is LOCAL-ONLY and gitignored, exactly like the rest
 * of `docs/`, so THIS SCRIPT CANNOT RUN IN CI. nozzles.json is a committed
 * artifact, the same arrangement as packages/engine/vendor/orkengine.mjs: the
 * build output is in the repo, the inputs are not.
 *
 * THE JOIN, in one line:
 *   assembly drawing -> nozzle part number -> exit diameter -> motors.json id
 *
 * THE RULE THE WHOLE THING RESTS ON, and it is AeroTech's own, printed on 14
 * of the 23 nozzle drawing files: "DASH NUMBERS INDICATE IN-HOUSE MACHINING OF
 * THROAT DIAMETER". A part like 01880-4 is a base 01880 whose THROAT has been
 * drilled out; the moulded EXIT is untouched. So one exit diameter serves
 * every dash number of a base part, and the throat is read per motor from its
 * own drawing.
 *
 * AND THE EXCEPTION, which is why the resolution order below is what it is.
 * The 98 mm 01800 family has a SECOND MOULD. `rcs_018003_nozzle_dwg.pdf` says
 * in its own note 2: "SAME AS RCS P/N 01800 KLMN NOZZLE EXCEPT AS NOTED FOR
 * THROAT, ENTRANCE, AND EXIT DIMENSIONS", and its title block reads "WITH
 * 1.750" EXIT". Base 01800 exits at 0.900 in; 01800-3, -3M, -4(M), -5(M),
 * -6(M) and 01800M-1 all exit at 1.750 in. Applying the dash rule blindly
 * would have given six 98 mm motors an exit 48 % too small in diameter — a
 * factor of 3.8 in AREA, which is the whole of the pressure-thrust term. That
 * is the reason every row records WHICH source gave its exit, and the reason
 * a part-specific source always outranks the base part's.
 *
 * PDF EXTRACTION IS PYTHON. `extract-nozzle-pdfs.py` beside this file reads the
 * drawings with PyMuPDF and emits raw JSON; this script does every judgement.
 * The repo has no JS PDF library and the house rule forbids adding an app
 * dependency, so the extractor is the one Python file in the pipeline and it
 * is deliberately dumb — it reports what is on the page and decides nothing.
 *
 * CONVENTIONS. Output is SI (metres) because the app is SI internally; each
 * row also keeps the source's own inch figure, because that is the number a
 * reader can check against the drawing. Rows are sorted deterministically so a
 * regeneration diffs cleanly. Provenance is mandatory on every row.
 *
 * RUN ONLY AS THE ENTRY POINT (AUDIT row 480, 2026-09-23). The work used to
 * run at module top level: importing this file ran the extractor over
 * `docs/RCS Schematics`, read motors.json, wrote nozzles.json, and exited
 * when that folder was missing, as it is on CI and on the laptop. So the
 * body that composes the tested helpers into rows could not be tested at
 * all. `main()` now does the reading and the writing, and runs only when
 * this file is the entry point. The composition is `buildNozzleDb` and its
 * three stages, exported, and build-nozzle-db.test.mjs drives them on
 * synthetic documents. A check that refuses the build throws
 * `BuildRefused`, which main() prints line by line before exiting 1, the
 * output the `process.exit(1)` at each check used to give.
 */
import { isMain } from '../../../scripts/is-main.mjs';
import { resolveSetting } from '../../../scripts/machine-profile.mjs';
import { referenceDir } from '../../../scripts/reference-docs.mjs';
import { atomicWriteFileSync } from './atomic-write.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { prefixWithoutSplit } from '../src/services/designationText.ts';
// The unit conversion, the store-page reader, the LIST OF MATERIAL row readers,
// and the measured merge live in nozzle-db-helpers.mjs, where nozzle-db.test.mjs
// pins them. What composes them into rows is below.
import {
  ASSEMBLY_FOLDER, basePartNo, equivalent, exitFromDescription, inToM, medusaOpening, mergeMeasured, nozzleRow,
  decimalMeasurement, readSpecPage, round6, throatFromDescription,
} from './nozzle-db-helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, '..', 'src', 'data', 'nozzles.json');
const MOTORS = join(here, '..', 'src', 'data', 'motors.json');
const EXTRACTOR = join(here, 'extract-nozzle-pdfs.py');
const RCS_DOWNLOAD_DATE = '2026-09-08';

// Keep build-time source dates alongside the rows without adding JSON fields.
const partSourceDates = new WeakMap();
const drawingSourceDates = new WeakMap();
const motorSourceDates = new WeakMap();

/**
 * A build that refuses to write, and why: one line per problem. main() prints
 * the lines to stderr and exits 1, as each check used to with
 * `process.exit(1)`; a test can catch it instead.
 */
export class BuildRefused extends Error {
  constructor(lines) {
    super(lines.join('\n'));
    this.name = 'BuildRefused';
    this.lines = lines;
  }
}

function isSourceDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}

function requireSourceDate(source, date) {
  if (!isSourceDate(date)) {
    throw new BuildRefused([`${source}: expected a real UTC calendar date (YYYY-MM-DD), got ${JSON.stringify(date) ?? 'no date'}.`]);
  }
  return date;
}

const documentDate = doc => doc.dateEvidence ?? { source: doc.file, date: doc.readOn };

// ------------------------------------------------------- reading a spec page

// readSpecPage: nozzle-db-helpers.mjs. The index by part number is built per run,
// in aerotechDrawingRows below, as is the one for the nozzle drawings.

/**
 * STORE PAGES READ LIVE, for a part whose page is not among the ones saved in
 * docs/RCS Schematics/Nozzles (2026-10-01).
 *
 * Part 01600's page states its exit, and the set never saved it, so this file
 * said 01600 had none "anywhere" and the in-production I40N-P loaded with a
 * blank field. Its summary is copied here verbatim, with the page and the day
 * it was read, and goes through `readSpecPage` exactly as a saved page does, so
 * the exit is the page's own labelled figure. The day it was read dates the
 * file when it is the newest source. A saved page for the same part replaces
 * this: the build refuses to keep both.
 *
 * 01600: read 2026-10-01 at the URL below (and again by WebFetch that day); its
 * drawing, linked from the page, dimensions the same 0.289 exit and 0.137
 * throat, and the I40N-P sheet's own aft-end callout reads 0.289 too. Its
 * dash numbers keep their own exits: DASH_NUMBERS_WITH_OWN_EXIT.
 */
const STORE_PAGES_READ_LIVE = [
  {
    productCode: '01600',
    title: '38mm Nozzle, 0.137" Throat',
    url: 'https://www.rocketmotorparts.com/details/p1577809_7762990.aspx',
    readOn: '2026-10-01',
    summary: 'Molded glass/phenolic nozzle for 38mm diameter motors. Especially good for endburners using the '
      + '01970L phenolic casing. Dimensions: 1.308" O.D. 0.137" diameter throat 0.289" diameter exit Click here for '
      + 'drawing',
  },
];

// --------------------------------------------------- reading a nozzle drawing

/**
 * The part a nozzle drawing is OF. Every RCS title block ends "<part> SCALE
 * n / m", which is exact for 19 of the 23; the four Quest Q-JET inserts print
 * no part in the block, so those fall back to the part number in the filename
 * and are marked as such.
 */
function drawingPart(d) {
  if (d.titlePartNo) {
    return { partNo: d.titlePartNo, fromFilename: false };
  }
  const f = /\((q-\w+|isp[\w-]+|0\d{4}[\w-]*)\)/i.exec(d.file)
    ?? /_(0\d{4})_/.exec(d.file) ?? /[-_](0\d{4})\b/.exec(d.file);
  return f ? { partNo: f[1].toUpperCase(), fromFilename: true } : { partNo: null, fromFilename: false };
}

// ------------------------------------------- reading an assembly LOM nozzle row

// NOT_A_NOZZLE, nozzleRow, throatFromDescription, exitFromDescription,
// medusaOpening and equivalent: nozzle-db-helpers.mjs.

// -------------------------------------------------------- resolving one part

// basePartNo: nozzle-db-helpers.mjs.

/**
 * BASE PARTS WHOSE OWN DRAWING GIVES A DASH NUMBER ITS OWN EXIT, so the dash
 * rule may not lend it the base part's (2026-10-01). Each value is that drawing's
 * own wording. 01600's exit has been published since STORE_PAGES_READ_LIVE, and
 * without this a sheet naming 01600-1 would take its 0.289 in where the drawing
 * says 0.375 in, an exit with 68 % more area. No sheet in the set names either today, so
 * this changes no row: it stops the build, rather than guessing, on the day one
 * does.
 */
const DASH_NUMBERS_WITH_OWN_EXIT = {
  '01600': 'rcs_01600_nozzle_dwg.pdf, "H & I 38MM SINGLE USE", linked from the 01600 store page and read 2026-10-01: '
    + 'revision A (6/26/01) "UPDATED TO ADD EXIT DIA FOR -1/-2 CONFIG.", and its LIST OF MATERIAL "01600-1 NOZZLE '
    + 'DRILLED .228" Dt, .375" EXIT DIA." and "01600-2 NOZZLE DRILLED .375" Dt, .562" EXIT DIA."',
};

/**
 * Exit and throat for one nozzle part number, with the source that gave each.
 *
 * ORDER OF EVIDENCE, strongest first. A source that names THIS part always
 * beats one that names only its base — that is what keeps the 01800 second
 * mould out of the base part's 0.900 in exit.
 *   1. a store page for this exact part            (spec-page)
 *   2. this part's own drawing title block         (drawing-title)
 *   3. a dash-table row for this exact part        (drawing-dash-table)
 *   4. agreement among stated assembly LOM exits  (assembly-description)
 *   5. the base part's store page + the dash rule  (base-spec-page)
 * A motor's sheet can give its own exit when the part only has dash-table or
 * assembly evidence.
 * Nothing below that: an unlabelled drawing callout is recorded as a
 * cross-check, never promoted to an answer, because the callouts are bare
 * leader-line numbers with no indication of which feature they dimension (the
 * 01800-3 sheet prints both the 1.750 exit and a 2.774 outside diameter).
 *
 * `docs` is the run's two indexes by part number, `specByPart` and
 * `drawingByPart`, which aerotechDrawingRows builds from the extractor output.
 */
function resolvePart(partNo, assemblies, { specByPart, drawingByPart }) {
  const descriptions = assemblies.map(({ row }) => row.desc);
  const key = partNo.toUpperCase();
  const base = basePartNo(key);
  const exact = specByPart.get(key);
  const baseSpec = specByPart.get(base);
  const drawing = drawingByPart.get(key);
  const baseDrawing = drawingByPart.get(base);

  // A STORE-PAGE TITLE NAMES A THROAT, so it may only be used for the part it
  // is a page FOR (2026-09-08, from review). `exact?.title ?? baseSpec?.title`
  // put "98mm Nozzle, 0.344\" Throat" on 01880-4 (throat 1.219), on 01800-3
  // (0.734, and a different mould entirely) and on 01000-4 (0.073) — a label
  // contradicting the numbers printed beside it, on rows this table exists so
  // that someone can pick a nozzle by part number. The base part's title is
  // still recorded, under a name that says what it is.
  const out = {
    partNo: key,
    basePartNo: base === key ? undefined : base,
    manufacturer: 'AeroTech',
    name: exact?.title ?? undefined,
    basePartName: exact ? undefined : baseSpec?.title ?? undefined,
  };

  // ---- exit
  let exitIn; let exitSource; let confidence;
  const isMedusa = /MEDUSA/i.test(descriptions.join(' ')) || Boolean((exact ?? baseSpec)?.multi);
  const statedExits = [...new Set(descriptions.map(exitFromDescription).filter((v) => v !== undefined))];
  if (statedExits.length > 1) out.exitVariesAcrossSheets = statedExits.sort((a, b) => a - b);
  if (exact?.exitIn !== undefined) {
    exitIn = exact.exitIn; exitSource = 'spec-page'; confidence = 'high';
  } else if (drawing?.titleExitIn !== undefined) {
    exitIn = drawing.titleExitIn; exitSource = 'drawing-title'; confidence = 'high';
  } else if (baseDrawing?.dashExitIn[key] !== undefined) {
    exitIn = baseDrawing.dashExitIn[key]; exitSource = 'drawing-dash-table'; confidence = 'high';
  } else {
    if (statedExits.length > 1) {
      exitSource = 'none'; confidence = 'none';
    } else if (statedExits.length === 1) {
      exitIn = statedExits[0]; exitSource = 'assembly-description'; confidence = 'high';
    } else if (isMedusa && (exact?.multi ?? baseSpec?.multi)) {
      // Handled per motor, since the opened-throat count is per dash number.
      exitSource = 'medusa'; confidence = 'per-motor';
    } else if (baseSpec?.exitIn !== undefined) {
      if (DASH_NUMBERS_WITH_OWN_EXIT[base]) {
        throw new BuildRefused([
          `${key}: ${base}'s own drawing gives its dash numbers their own exits, so its ${baseSpec.exitIn} in may not be carried to ${key}:`,
          `  ${DASH_NUMBERS_WITH_OWN_EXIT[base]}`,
          `Give ${key} the exit that drawing states, as a source of its own, rather than the base part's.`,
        ]);
      }
      exitIn = baseSpec.exitIn;
      exitSource = 'base-spec-page';
      // AeroTech's own printed rule is what licenses carrying the base exit
      // across a dash number. Where the base drawing does not print it, the
      // inference is still sound but unattested, so it is not called high.
      confidence = baseDrawing?.statesDashNumberRule ? 'high' : 'medium';
    } else {
      exitSource = 'none'; confidence = 'none';
    }
  }
  out.exitDiameterIn = exitIn;
  out.exitSource = exitSource;
  out.exitConfidence = confidence;

  // ---- throat
  //
  // The THROAT is the number a dash number changes, so — unlike the exit — the
  // base part's value is the WEAKEST evidence here, not a safe carry-across.
  // 01880's page says 1.000 in; 01880-4 is drilled to 1.219. Order is therefore
  // exact page, this part's own drawing title, what the assembly sheets that
  // fit this part actually say, the base drawing's dash-number table, and only
  // then the base part's own throat (right for the base part itself, and a
  // stated nominal for anything else).
  const statedThroats = new Map();
  for (const { asm, row } of assemblies) {
    const throat = throatFromDescription(row.desc);
    if (throat === undefined) continue;
    if (!statedThroats.has(throat)) statedThroats.set(throat, []);
    statedThroats.get(throat).push(asm);
  }
  const stated = [...statedThroats.keys()];
  if (exact?.throatIn !== undefined) {
    out.throatDiameterIn = exact.throatIn; out.throatSource = 'spec-page';
  } else if (drawing?.titleThroatIn !== undefined) {
    out.throatDiameterIn = drawing.titleThroatIn; out.throatSource = 'drawing-title';
  } else if (stated.length === 1) {
    out.throatDiameterIn = stated[0]; out.throatSource = 'assembly-description';
  } else if (baseDrawing?.dashThroatIn?.[key] !== undefined) {
    out.throatDiameterIn = baseDrawing.dashThroatIn[key]; out.throatSource = 'drawing-dash-table';
  } else if (baseSpec?.throatIn !== undefined) {
    out.throatDiameterIn = baseSpec.throatIn; out.throatSource = 'base-spec-page';
  }
  // Two assembly sheets naming the same part with different throats is a fact
  // about AeroTech's paperwork (01800-3 is drilled .500 on one sheet and
  // undrilled .734 on another), so it is recorded rather than averaged away.
  // It costs nothing operationally: each MOTOR takes the throat from its own
  // sheet, and the thrust term uses the exit, not the throat.
  if (stated.length > 1) out.throatVariesAcrossSheets = stated.sort((a, b) => a - b);

  if (exact?.multi ?? baseSpec?.multi) out.medusa = exact?.multi ?? baseSpec?.multi;

  // `drawing` is THIS part's own sheet; the base sheet only stands in for it
  // where the exit actually came from the base mould. It used to fall back
  // unconditionally, which sent a reader following 01800-3M's provenance to
  // `rcs_01800_nozzle_dwg.pdf` — the base sheet whose dash table says ".900
  // De", flatly contradicting that row's 1.750 in. Undefined is better than a
  // pointer at a document that disagrees.
  const baseDrawingApplies = exitSource === 'base-spec-page'
    || (exitIn !== undefined && baseSpec?.exitIn !== undefined && exitIn === baseSpec.exitIn);
  out.provenance = {
    specPage: exact?.file,
    baseSpecPage: exact ? undefined : baseSpec?.file,
    drawing: exitSource === 'drawing-dash-table' ? baseDrawing.file
      : drawing?.file ?? (baseDrawingApplies ? baseDrawing?.file : undefined),
    dashNumberRuleStatedOnDrawing: baseDrawing?.statesDashNumberRule ?? drawing?.statesDashNumberRule ?? false,
  };

  const exitDates = {
    'spec-page': exact ? [documentDate(exact)] : [],
    'drawing-title': drawing ? [documentDate(drawing)] : [],
    'drawing-dash-table': baseDrawing ? [documentDate(baseDrawing)] : [],
    'assembly-description': assemblies.filter(({ row }) => exitFromDescription(row.desc) === exitIn)
      .map(({ asm }) => nozzleDocumentDates(asm).sourceDate),
    'base-spec-page': baseSpec ? [documentDate(baseSpec)] : [],
    medusa: [exact?.multi ? exact : baseSpec].filter(Boolean).map(documentDate),
  };
  const throatDates = {
    'spec-page': exitDates['spec-page'],
    'drawing-title': exitDates['drawing-title'],
    'assembly-description': out.throatSource === 'assembly-description'
      ? statedThroats.get(out.throatDiameterIn).map(asm => nozzleDocumentDates(asm).sourceDate) : [],
    'drawing-dash-table': exitDates['drawing-dash-table'],
    'base-spec-page': baseSpec ? [documentDate(baseSpec)] : [],
  };
  partSourceDates.set(out, {
    exit: exitDates[exitSource] ?? [],
    exitConfidence: exitSource === 'base-spec-page' && baseDrawing?.statesDashNumberRule
      ? [documentDate(baseDrawing)] : [],
    throat: throatDates[out.throatSource] ?? [],
  });

  // A cross-check, not a source: does the drawing print the number the store
  // page claims? Only meaningful when the drawing is OF the mould the exit came
  // from — the base 01800 sheet dimensions the 0.900 in mould and says nothing
  // about the 1.750 in one, so comparing them would manufacture a false alarm.
  const sameMould = drawing ?? (exitSource === 'base-spec-page' ? baseDrawing : undefined);
  if (sameMould?.callouts && exitIn !== undefined) {
    out.exitOnDrawing = sameMould.callouts.some((c) => Math.abs(c - exitIn) <= 0.0015);
  }
  return out;
}

// ------------------------------------------------------ the motor catalogue

const displayDesignation = (d) => d.replace(/^HP-/i, '');
/** "RMS-98/20480" and the folder "RMS-98-20480 High Power" both reduce to "98-20480". */
const caseKey = (s) => (String(s ?? '').match(/\d+/g) ?? []).join('-');

/**
 * Catalogue designations a drawing filename might mean. AeroTech write the
 * same motor three ways across the two:
 *   "N4000W-PS"  -> N4000W-PS      (delay tag is part of the catalogue name)
 *   "G54W-L"     -> G54W           (delay tag is the reload's, not the motor's)
 *   "D13-10W"    -> D13W           (the delay sits INSIDE the small-motor name)
 *   "C3.4-PT"    -> C3.4T          (plugged; the P is not part of the name)
 *   "G33-5J"     -> G33J, then G33 (some are catalogued with no propellant letter)
 * Exported for its test (build-nozzle-db.test.mjs): with the D13-10W rule off,
 * 21 small single-use motors lost their row's catalogue match and every other
 * test stayed green (claim check of the v0.141 notes).
 */
export function designationCandidates(raw) {
  const out = [raw];
  let m = /^([A-Z]+[\d.]+)-(\d+)([A-Z/]+)$/.exec(raw);
  if (m) { out.push(m[1] + m[3]); out.push(m[1]); }
  m = /^([A-Z]+[\d.]+)-P([A-Z]+)$/.exec(raw);
  if (m) { out.push(m[1] + m[2]); out.push(m[1]); }
  m = /^(.*[A-Z])-(?:S|M|L|X|P|PS|\d+A)$/.exec(raw);
  if (m) out.push(m[1]);
  return [...new Set(out)];
}

/**
 * The catalogue row a drawing is of.
 *
 * The ranking MIRRORS the app's own `findDbMotor` (services/motorDb.ts) —
 * exact designation or display designation first, then a prefix either way or
 * a common-name hit — so a nozzle row is attached to the same motor the
 * importer would resolve. `nozzle-db.test.mjs` pins that: every row in the
 * shipped file is re-resolved through the app's real matcher and must come
 * back with the same motorId. Duplicating the rank here rather than importing
 * it is forced — motorDb.ts is TypeScript with a JSON import, which plain node
 * cannot load — so the test is the thing that stops the two drifting.
 *
 * The extra tie-break this has and findDbMotor does not is the CASE FAMILY,
 * taken from the drawing's own folder ("RMS-29-180 High Power") and compared
 * with the catalogue's `caseInfo` ("RMS-29/180"). 322 of the 323 matches agree
 * on it, which is the strongest evidence available that the join is right.
 *
 * `aerotech` is the catalogue's AeroTech motors. Exported for its test.
 */
export function findMotor(aerotech, designation, diameterMm, caseFolder, preferSingleUse = false) {
  const wantCase = caseKey(caseFolder);
  for (const cand of designationCandidates(designation)) {
    const want = cand.toLowerCase();
    const scored = [];
    for (const m of aerotech) {
      if (diameterMm && Math.abs(m.diameter - diameterMm) > 1.5) continue;
      const rawD = m.designation.toLowerCase();
      const dispD = displayDesignation(m.designation).toLowerCase();
      let rank = -1;
      if (rawD === want || dispD === want) rank = 0;
      else if (prefixWithoutSplit(want, rawD) || prefixWithoutSplit(want, dispD)
        || prefixWithoutSplit(dispD, want) || m.commonName.toLowerCase() === want) rank = 1;
      if (rank < 0) continue;
      // A DMS drawing is of a SINGLE-USE motor, and the catalogue says which
      // motors those are (`type: 'SU'`). That matters where the catalogue
      // carries BOTH forms of one motor: H550ST is the RMS-38/360 reload and
      // HP-H550ST is the same motor as a DMS single-use, and the 38mm/H550ST-14A
      // DMS sheet is unambiguously the second. Before this the right one was
      // picked only by a coincidence — `caseKey('38mm')` and `caseKey('38 DMS')`
      // both reduce to "38" — which would not have held for the 35 DMS motors
      // whose catalogue `caseInfo` is null. Deriving it from the motor's own
      // type is the real reason, and `dmsAreSingleUse` below asserts it.
      const typeMiss = preferSingleUse && m.type !== 'SU' ? 1 : 0;
      // Raw spelling breaks an otherwise equal name/type/case tie before availability.
      const rawMiss = rawD === want ? 0 : 1;
      scored.push({ m, rank, typeMiss, caseMiss: m.caseInfo && caseKey(m.caseInfo) === wantCase ? 0 : 1, rawMiss });
    }
    if (!scored.length) continue;
    scored.sort((a, b) => a.rank - b.rank || a.typeMiss - b.typeMiss || a.caseMiss - b.caseMiss
      || a.rawMiss - b.rawMiss
      || Number(b.m.availability !== 'OOP') - Number(a.m.availability !== 'OOP'));
    const top = scored[0];
    const tied = scored.filter((s) => s.rank === top.rank && s.typeMiss === top.typeMiss
      && s.caseMiss === top.caseMiss && s.rawMiss === top.rawMiss);
    if (tied.some(({ m }) => m.commonName.toLowerCase() !== top.m.commonName.toLowerCase())) return null;
    return { entry: top.m, via: cand, caseAgrees: top.caseMiss === 0, ambiguous: tied.length > 1 };
  }
  return null;
}

/**
 * SHEETS FILED UNDER A NAME THE CATALOGUE DOES NOT USE, joined by evidence
 * (board Tier 1 row 13, 2026-10-01).
 *
 * The H219T and J1265T rows were built from the start and reached no motor, so two
 * in-production motors loaded with a blank nozzle field: H219T's sheet is FILED
 * as H218T-14A.pdf (RCS's own library page labels it that way too), and
 * AeroTech write the motor thrustcurve.org calls J1265T as J1265ST-14A. Neither
 * name can reach the catalogue through `designationCandidates`.
 *
 * NO JOIN FROM A FILE NAME. Each entry quotes the documents it rests on, and the
 * build checks what it can: the sheet's own title block must read `titleBlock`
 * (extract-nozzle-pdfs.py reports it), the catalogue must hold exactly one
 * AeroTech `catalogDesignation` in the folder's casing size, and the file name
 * must still reach nothing by itself, so an entry the catalogue has caught up
 * with, or now contradicts, stops the build instead of lingering. A title block
 * is not proof on its own either: 29mm/I205W-14A.pdf is titled "I205NT-14A"
 * while its grains (8225W) and its 12.00 in case are the I205W's. So each entry
 * also rests on a second document. Keyed by family and file, as the extractor
 * names a sheet. N1975W-PS is a separate owner-ruled inference: the title names
 * N1925W-PS. A different motor number requires the dated ruling below and
 * a title matching the file's own designation, and lowers the confidence.
 */
export const SHEET_CATALOGUE_JOINS = [
  {
    docFamily: 'dms',
    file: '98mm/N1925W-PS.pdf',
    titleBlock: 'N1925W-PS',
    catalogDesignation: 'N1975W-PS',
    ruledInference: {
      by: 'Eric', date: '2026-10-02',
      reason: 'Owner-ruled inference: use N1975W-PS only. The sheet names N1925W-PS, not N1975W-PS. '
        + 'N1975W-PS is the only catalogued 98 mm White Lightning plugged DMS N motor; its certification test '
        + 'followed the drawing by seven weeks. The different designation, drawing number and inconsistent grain '
        + 'count prevent treating this as a sheet naming the catalogue motor.',
    },
    evidence: [
      'DMS Motor Designs/98mm/N1925W-PS.pdf: "N1925W-PS DMS™ MOTOR ASSEMBLY", NUMBER "14192P", first release '
        + '8/26/21; item 2: "01880 ENLARGED 98MM NOZZLE (1.000" DT UNDRILLED)".',
      '01880 store page: "3.619" O.D. 1.000" diameter throat 2.737" diameter exit".',
      'N1975W-PS Tripoli letter: "[DMS, single use]", tested 16 Oct 2021. The catalogue has no N1925 motor.',
      'Counterevidence (research 2026-10-01, section C): drawing 14192P differs from N1975W-PS part 13197P; '
        + '7 grains of 6.00 in conflict with a 36.938 in liner and 5 spacer O-rings, which fit 6 grains. '
        + 'Assuming round 1.250 in cores and 1.7264 g/cm³ propellant density inferred from M1340W-PS, '
        + '6 grains give 7,835 g (+2.1% vs 7,676 g); 7 give 9,140 g (+19.1%).',
    ],
  },
  {
    docFamily: 'dms',
    file: '38mm/H218T-14A.pdf',
    titleBlock: 'H219T-14A',
    catalogDesignation: 'H219T',
    evidence: [
      'DMS Motor Designs/38mm/H218T-14A.pdf, title block: "H219T-14A DMS™ MOTOR ASSEMBLY", NUMBER "082114"; '
        + 'the file name is the only place "H218T" appears.',
      'Data Sheets/DMS Disposable Motor System Data Sheet.pdf, page 1, 38mm DMS table, read by word coordinates: '
        + 'Motor "H219T", Part No. "082114", Length "6.12" in, Prop Wt. "109" g. The same drawing number as the '
        + 'title block, and the catalogue\'s H219T carries the same 109 g of propellant.',
    ],
  },
  {
    docFamily: 'dms',
    file: '54mm/J1265ST-14A.pdf',
    titleBlock: 'J1265ST-14A',
    catalogDesignation: 'J1265T',
    evidence: [
      'DMS Motor Designs/54mm/J1265ST-14A.pdf, title block: "J1265ST-14A DMS™ MOTOR ASSEMBLY", NUMBER "101214", '
        + 'first release 12/7/22.',
      'Cert Docs/TRA/54mm High Power Single-Use/J1265ST-14A DMS.pdf, Tripoli\'s letter of December 6, 2022 (image '
        + 'only, read rendered): "Manufacturer\'s Designation J1265ST-14A [single use, DMS]", "Propellant Super '
        + 'Thunder", "Overall Length 15.641″ 397.27 mm", "Loaded Mass 2.414 lb 1095.1 g", "Propellant Mass '
        + '1.1177 lb* 507 g*", "Burn time 0.85 ± 0.007 sec", "Max Impulse 392.36 ± 57.25 lbf 1745.3 ± 254.7 N", '
        + '"Average Impulse 283.51 ± 1.542 lbf 1261.1 ± 6.9 N".',
      'The catalogue\'s J1265T (2026-09-30): Super Thunder, 397 mm, 1,095 g loaded, 507 g propellant, 0.85 s, '
        + '1745.3 N peak, 1261.1 N average: the letter\'s motor, figure for figure.',
    ],
  },
];

/**
 * The catalogue motor a SHEET_CATALOGUE_JOINS entry names, or null, with every
 * way the entry fails to hold pushed onto `problems`. Mirrors findMotor's
 * result so the row is built the same way either side.
 */
function joinByEvidence(aerotech, join, asm, diameterMm, folder, isDms, problems) {
  const where = `${join.docFamily} ${join.file}`;
  const titles = asm.titleBlockDesignations ?? [];
  if (!titles.includes(join.titleBlock)) {
    problems.push(`${where}: the entry rests on a title block reading "${join.titleBlock}", the sheet's reads `
      + `${titles.map((t) => `"${t}"`).join(', ') || 'nothing'}`);
  }
  // A propellant spelling may differ (J1265ST / J1265T); a different motor
  // number needs an explicit ruling, not merely a matching transcription.
  const motorNumber = (name) => /^([A-Z]+[\d.]+)/.exec(name)?.[1];
  const ruling = join.ruledInference;
  if (titles.includes(join.titleBlock)
    && (motorNumber(join.titleBlock) !== motorNumber(join.catalogDesignation) || ruling)) {
    if (!ruling?.by || !/^\d{4}-\d{2}-\d{2}$/.test(ruling.date ?? '') || !ruling.reason
      || !join.evidence?.length || join.titleBlock !== asm.designationFromFile) {
      problems.push(`${where}: a different motor number requires a documented owner ruling and a title block `
        + 'equal to the file designation');
    }
  }
  const byName = findMotor(aerotech, asm.designationFromFile, diameterMm, folder, isDms);
  if (byName) {
    problems.push(`${where}: its file name reaches ${byName.entry.designation} by itself now — re-read the sheet, `
      + 'then delete or correct the entry');
  }
  const hits = aerotech.filter((m) => m.designation === join.catalogDesignation
    && (!diameterMm || Math.abs(m.diameter - diameterMm) <= 1.5));
  if (hits.length !== 1) {
    problems.push(`${where}: the catalogue has no AeroTech ${join.catalogDesignation} at ${diameterMm} mm `
      + `(found ${hits.length})`);
    return null;
  }
  const [m] = hits;
  return { entry: m, via: m.designation, caseAgrees: Boolean(m.caseInfo) && caseKey(m.caseInfo) === caseKey(folder), ambiguous: false };
}

/**
 * A NOZZLE NAMED ONLY IN AN INSTRUCTION SHEET (board Tier 1 row 13, 2026-10-01).
 *
 * L1365M-PS has no assembly drawing in "Motor Assembly Drawings"; its reload
 * kit's instruction sheet carries the motor's own parts list, on a page titled
 * "L1365M-PS Assembly Drawing and Instructions". This build never read the
 * Instructions folder, so an in-production motor loaded with a blank field.
 *
 * TRANSCRIBED, THEN CHECKED. That page holds two tables side by side, so the
 * extractor's row runs one line of each together ("1 01770 HP 75MM NOZZLE
 * (.685" DT UNDRILLED) 3 1 03287 SMOKE CHARGE ... 10"): parsed as a drawing
 * row, the description and item would be wrong. So the nozzle line is written
 * here, and `instructionSheetAssemblies` refuses the build unless one row the
 * extractor read on that page holds it word for word, quantity to item number,
 * and the page names the motor. From there it is an assembly like any other:
 * the part resolves to its own store page, so no exit is typed here.
 *
 * Only sheets named here are read (extract-nozzle-pdfs.py is handed each
 * `file`, relative to docs/RCS Schematics/Instructions). Reading all 213 takes
 * about 40 s, several print a GENERIC drawing ("MAY BE A GENERIC REPRESENTATION
 * OF THE ACTUAL MOTOR. NOZZLE SIZE ... MAY BE DIFFERENT", M1305M-PS's), and only
 * 7 carry a part-numbered list at all, so a sheet is added here deliberately.
 * `caseFolder` is the case the sheet names, which the motor it reaches must
 * also be in.
 */
export const INSTRUCTION_SHEET_NOZZLES = [
  {
    file: '75mm High-Power Reloadable Motor Instructions/75-5120M (L1365M-PS) Instructions.pdf',
    page: 2,
    designation: 'L1365M-PS',
    caseFolder: 'RMS-75/5120',
    row: { qty: '1', part: '01770', desc: 'HP 75MM NOZZLE (.685" DT UNDRILLED)', item: '3' },
    evidence: [
      'Page 2, "L1365M-PS Assembly Drawing and Instructions", LIST OF MATERIAL item 3: QTY "1", PART NUMBER '
        + '"01770", DESCRIPTION "HP 75MM NOZZLE (.685" DT UNDRILLED)". The page is drawn upside down; read on the '
        + 'rendered page and by word coordinates.',
      'Page 1: "L1365M-PS Rocket Motor Reload Kit For RMS-75/5120 Motor Hardware", "Total Impulse: 4780 N-sec", '
        + '"Burn Time: 3.5 seconds", "Propellant Wt.: 2648 grams", "Loaded Wt.: 4908 grams", "Delay Time: Plugged". '
        + 'The catalogue\'s L1365M (RMS-75/5120): 4780 N·s, 3.5 s, 2648 g, 4908 g, plugged.',
    ],
  },
];

/**
 * The INSTRUCTION_SHEET_NOZZLES entries as assemblies, once the extractor's
 * reading of each sheet (`raw.instructionSheets`) bears the transcription out.
 * Throws BuildRefused for one it does not.
 */
export function instructionSheetAssemblies(raw, entries) {
  const read = new Map((raw.instructionSheets ?? []).map((s) => [s.file, s]));
  const problems = [];
  const out = [];
  for (const e of entries) {
    const sheet = read.get(e.file);
    if (!sheet) {
      problems.push(`${e.file}: the extractor did not read it (python extract-nozzle-pdfs.py is given each entry's file)`);
      continue;
    }
    if (!sheet.found) { problems.push(`${e.file}: no such file under Instructions`); continue; }
    const page = (sheet.pages ?? []).find((pg) => pg.page === e.page);
    if (!page) { problems.push(`${e.file} page ${e.page}: no LIST OF MATERIAL on that page`); continue; }
    // Whole words: a row reading "11 01770 ..." must not pass for "1 01770 ...".
    const line = `${e.row.qty} ${e.row.part} ${e.row.desc} ${e.row.item}`;
    if (!page.rows.some((r) => ` ${r} `.includes(` ${line} `))) {
      problems.push(`${e.file} page ${e.page}: no row reads "${line}"`);
    }
    if (!page.rows.some((r) => r.includes(e.designation))) {
      problems.push(`${e.file} page ${e.page}: the page never names ${e.designation}`);
    }
    out.push({
      file: e.file,
      docFamily: 'instructions',
      caseFolder: e.caseFolder,
      atFamilyRoot: false,
      designationFromFile: e.designation,
      foundLomHeader: true,
      designationOnSheet: true,
      designationStemOnSheet: true,
      titleBlockDesignations: [],
      revisions: [],
      lomRows: [{ ...e.row }],
      lomLocation: `page ${e.page}, item ${e.row.item}`,
    });
  }
  if (problems.length > 0) {
    throw new BuildRefused([
      'An instruction-sheet nozzle row in INSTRUCTION_SHEET_NOZZLES does not hold:',
      ...problems.map((p) => `  ${p}`),
    ]);
  }
  return out;
}

// -------------------------------------------------------------- build it up

/**
 * The AeroTech half, one row per DRAWING: each assembly sheet's LIST OF
 * MATERIAL nozzle row, its part resolved against the store pages and the
 * nozzle drawings, and the sheet joined to `aerotech` (the catalogue's
 * AeroTech motors). Several sheets can describe one motor; oneRowPerMotor
 * below decides between them. `raw` is extract-nozzle-pdfs.py's output, with any
 * instruction sheets already added as assemblies (`instructionSheetAssemblies`);
 * `sheetJoins` are SHEET_CATALOGUE_JOINS and `storePages` STORE_PAGES_READ_LIVE.
 * Throws BuildRefused for a sheet whose casing size cannot be read, a join that
 * does not hold, an instruction-sheet line that reaches no catalogue motor in
 * the case its sheet names, or a live page a saved one covers or that states no
 * exit.
 */
/**
 * EXITS A SHEET SHOWS IN ITS DRAWING, NOT IN ITS TEXT (the owner's ruling, 2026-12-25).
 *
 * Until then a number that only the drawing carries was recorded and not used.
 * That left K76WN-P blank although its sheet dimensions the exit, and four 29 mm
 * motors blank although their sheets draw it at full scale. The owner asked for
 * all five to be published.
 *
 * Each entry was read by eye and checked a second way that does not depend on the
 * reading:
 * - K76WN-P: the sheet dimensions the exit, 0.625 in. The 01650 drawing gives the
 *   whole nozzle (0.313 in throat, 1.744 in long, 30 degree cone, 0.812 in exit);
 *   cut to the 1.395 in this sheet states, that cone ends at 0.6249 in.
 * - G72DM, G75M, G80T and G125T share the moulded case 01912. Their sheets are
 *   drawn 1 / 1. At 1,200 dpi the exit ring of the end view measures 0.4375 in on
 *   all four, and the throat ring agrees with the drill size each sheet states
 *   within 0.004 in. 0.438 in is also the exit of part 01500, AeroTech's separate
 *   nozzle of the same class.
 *
 * An entry fills only a row that has no exit. It is tied to the exact PDF it was read
 * from (path and SHA-256, verifySheetExits): a revised sheet stops the build until
 * somebody has read it again.
 */
const MOLDED_CASE_NOTE = 'The sheet states no exit for this moulded case, but it is drawn at full scale: the exit measures 0.438 in on it.';
export const SHEET_DRAWN_EXITS = [
  {
    motor: 'K76WN-P', file: '54mm/K76WN-P.pdf', sha256: 'c4c99bc039cafbca979a51eedb3283077207f2ed6d73802fcc1709148c50f191',
    partNo: '01650-M', exitIn: 0.625, confidence: 'high', readOn: '2026-12-25',
    note: 'The sheet cuts nozzle 01650 to 1.395 in and dimensions the exit after the cut, 0.625 in. The full nozzle would exit at 0.812 in. The cone in the 01650 drawing gives the same 0.625 in at that length.',
  },
  ...[
    ['G72DM-14A', 'cb4eb5654e0295aea2f468c7043d093625f64c7ecd79a6c215c23ee228674db9'],
    ['G75M-13A', '8fe85a8b1faa4836ea9769842682cf6489427ea12773a34a836802f521cb63b8'],
    ['G80T-14A', '898b561288dcf5e37d721f85091158c9cc3aa4585988eec38d998ed5e4347688'],
    ['G125T-14A', '89cd823ef1022d61d4f9c89303646e2e44d41c0dd402835ea83a3bf190104021'],
  ].map(([motor, sha256]) => ({
    motor, file: `29mm/${motor}.pdf`, sha256, partNo: '01912', exitIn: 0.438, confidence: 'medium', readOn: '2026-12-25', note: MOLDED_CASE_NOTE,
  })),
];

/** The bytes of every sheet in SHEET_DRAWN_EXITS, as LOKI_SHEET_HASHES does for Loki's. */
export function verifySheetExits(source, entries = SHEET_DRAWN_EXITS) {
  for (const { motor, file, sha256 } of entries) {
    let bytes;
    try { bytes = readFileSync(join(source, ASSEMBLY_FOLDER.dms, file)); } catch {
      throw new BuildRefused([`The sheet an exit was read from is missing: ${file} (${motor}). RCS root: ${resolve(source)}. Check --source or RCS_SCHEMATICS, then restore the sheet or review SHEET_DRAWN_EXITS.`]);
    }
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
      throw new BuildRefused([`The sheet an exit was read from has changed: ${file} (${motor}). Read the exit again, then update the entry and its hash together.`]);
    }
  }
}

export function aerotechDrawingRows(raw, aerotech, { sheetJoins = [], storePages = [], sheetExits = [] } = {}) {
  const drawnExits = new Map(sheetExits.map(e => [e.motor, e]));
  const usedDrawnExits = new Set();
  const drawnExitProblems = sheetExits.filter((e, i) => sheetExits.findIndex(o => o.motor === e.motor) !== i)
    .map(e => `${e.motor}: named more than once`);
  const specByPart = new Map();
  const specValues = ({ odIn, throatIn, exitIn, multi, weightG }) => JSON.stringify({ odIn, throatIn, exitIn, multi, weightG });
  for (const page of raw.specPages) {
    if (page.readOn != null) requireSourceDate(`${page.file} capture date`, page.readOn);
    if (!page.productCode) continue;
    const code = page.productCode.toUpperCase();
    const reading = { ...readSpecPage(page), readOn: page.readOn };
    const previous = specByPart.get(code);
    if (previous) {
      if (specValues(previous) !== specValues(reading)) {
        throw new BuildRefused([`${code}: ${previous.file} and ${page.file} give different specs. Review the captures and keep the correct one.`]);
      }
      continue;
    }
    specByPart.set(code, reading);
  }
  // Pages read live go through the same reader, and never over a saved page.
  const pageProblems = [];
  for (const page of storePages) {
    if (page.readOn != null) requireSourceDate(`${page.url} readOn`, page.readOn);
    const code = page.productCode.toUpperCase();
    const saved = specByPart.get(code);
    if (saved) { pageProblems.push(`${code}: the saved page ${saved.file} now covers it — delete the live reading`); continue; }
    const read = readSpecPage({ ...page, file: `${page.url} (store page, read ${page.readOn})` });
    if (read.exitIn === undefined) { pageProblems.push(`${code}: the page states no exit`); continue; }
    specByPart.set(code, { ...read, readOn: page.readOn });
  }
  if (pageProblems.length > 0) {
    throw new BuildRefused(['A store page in STORE_PAGES_READ_LIVE does not hold:', ...pageProblems.map((p) => `  ${p}`)]);
  }

  const drawingByPart = new Map();
  for (const d of raw.nozzleDrawings) {
    const { partNo, fromFilename } = drawingPart(d);
    if (!partNo) continue;
    // The 01800-3 title block states 1.750" EXIT / .734" THROAT.
    const rec = {
      file: d.file,
      dateEvidence: nozzleDocumentDates(d).sourceDate,
      partNo,
      partFromFilename: fromFilename,
      statesDashNumberRule: d.statesDashNumberRule,
      titleExitIn: decimalMeasurement(d.titleExitIn),
      titleThroatIn: decimalMeasurement(d.titleThroatIn),
      callouts: d.callouts,
      // "01550-1 NOZZLE DRILLED .313"" — the drawing's own dash-number table.
      dashThroatIn: Object.fromEntries(d.dashRows.map(([p, v]) => [p.toUpperCase(), decimalMeasurement(v)])
        .filter(([, diameter]) => diameter !== undefined)),
      dashExitIn: Object.fromEntries(d.dashRows.map(([p, , v]) => [p.toUpperCase(), decimalMeasurement(v)])
        .filter(([, diameter]) => diameter !== undefined)),
    };
    const previous = drawingByPart.get(partNo);
    if (!previous) drawingByPart.set(partNo, rec);
    else if (['titleExitIn', 'titleThroatIn', 'dashThroatIn', 'dashExitIn', 'statesDashNumberRule']
      .some(field => !isDeepStrictEqual(previous[field], rec[field]))) {
      throw new BuildRefused([`${partNo}: ${previous.file} and ${rec.file} give different drawing geometry or dash rules. Review both drawings.`]);
    }
  }
  const docs = { specByPart, drawingByPart };

  /** Every distinct nozzle part number, with the assembly rows that name it. */
  const assembliesByPart = new Map();
  const perDrawing = [];
  const unresolved = [];

  // What SHEET_CATALOGUE_JOINS and INSTRUCTION_SHEET_NOZZLES fail on, reported
  // together after the loop.
  const joinProblems = [];
  const instructionProblems = [];
  const joins = new Map();
  for (const j of sheetJoins) {
    if (j.ruledInference?.date) requireSourceDate(`${j.docFamily} ${j.file} ruled inference`, j.ruledInference.date);
    if (joins.has(documentKey(j.docFamily, j.file))) joinProblems.push(`${j.docFamily} ${j.file}: named by two entries`);
    joins.set(documentKey(j.docFamily, j.file), j);
  }
  const joined = new Set();

  for (const asm of raw.assemblies) {
    const folder = asm.caseFolder;
    // A DMS folder gives the diameter in mm. A reload kit or transcribed
    // instruction gives its case family, which can also break catalogue ties.
    const isDms = asm.docFamily === 'dms';
    const sizeInMm = /^(\d+)\s*mm\b/i.exec(folder)?.[1];
    const caseDiameter = isDms ? undefined : /^RMS(?:\s*&\s*LMS|-RC)?[-\s](\d{2,3})[-/ ]/i.exec(folder)?.[1];
    const diameterFromFolder = Number(sizeInMm ?? caseDiameter) || null;
    if (asm.atFamilyRoot || diameterFromFolder === null) {
      throw new BuildRefused([`${asm.file}: casing size is missing. Put it in a folder named for the casing size directly under the document family.`]);
    }
    const { row, why } = nozzleRow(asm);
    if (!row) {
      unresolved.push({ file: asm.file, why });
      if (asm.docFamily === 'instructions') instructionProblems.push(`${asm.file}: the transcribed line is not a nozzle row (${why})`);
      continue;
    }
    // A PART NUMBER WITH A REVISION IN IT BLEEDS INTO THE DESCRIPTION.
    // The DMS sheets write the part cell as "01912 REV. 'C'", and the
    // extractor's row regex takes the first token as the part and everything
    // after it as the description — so the description came out as
    // "REV. 'C' 'G' MOLDED CASE (NOZZLE DRILLED .234\")" when the sheet's own
    // DESCRIPTION cell is only the part from 'G' onwards. The part number is
    // still right and no number moved, but `lomDescription` is offered as
    // verbatim and was not (2026-09-13, found by reading the drawings back).
    // Stripped here rather than in the extractor, which stays deliberately dumb.
    row.desc = row.desc.replace(/^REV\.\s*'[A-Z]'\s*/i, '');
    const part = row.part.toUpperCase();
    const entry = { asm, folder, row, part, isDms, diameterFromFolder };
    if (!assembliesByPart.has(part)) assembliesByPart.set(part, []);
    assembliesByPart.get(part).push(entry);
    perDrawing.push(entry);
  }

  const parts = new Map();
  for (const [part, assemblies] of assembliesByPart) {
    parts.set(part, Object.assign(resolvePart(part, assemblies, docs), { usedByDrawings: assemblies.length }));
  }
  // Nozzles AeroTech publish that no drawing in this set puts on a motor — the
  // Quest Q-JET inserts, the Enerjet spares, the 54 mm hybrid nozzle, the small
  // 24 mm 01100. They belong in the parts table anyway: someone building an
  // experimental motor picks a nozzle by part number, and a part left out of the
  // table looks like a part with no data.
  for (const [part, page] of specByPart) {
    if (parts.has(part)) continue;
    // 01919-1 is on the Single-Throat Nozzles shelf but is an ABS ADAPTER that
    // bonds a 1 in nozzle into a fibreglass case — it has no throat, no exit and
    // no business in a nozzle table.
    if (page.throatIn === undefined && page.exitIn === undefined && !page.multi) continue;
    const p = resolvePart(part, [], docs);
    parts.set(part, Object.assign(p, { usedByDrawings: 0, weightG: page.weightG, odIn: page.odIn }));
  }

  // ------------------------------------------------------------ the motor rows

  const rows = [];
  const unmatched = [];
  /** Sheets whose stated throat contradicts the mould their part number names. */
  const contradicted = [];
  for (const { asm, folder, row, part, isDms, diameterFromFolder } of perDrawing) {
    const p = parts.get(part);
    const join = joins.get(documentKey(asm.docFamily, asm.file));
    if (join) joined.add(join);
    const found = join
      ? joinByEvidence(aerotech, join, asm, diameterFromFolder, folder, isDms, joinProblems)
      : findMotor(aerotech, asm.designationFromFile, diameterFromFolder, folder, isDms);
    if (!isDms && found?.entry.type === 'SU') {
      const isLms = /^RMS\s*&\s*LMS\b/i.test(folder)
        && /\bLMS Assembly\.pdf$/i.test(asm.file)
        && asm.lmsTitleDesignations?.includes(asm.designationFromFile);
      if (!isLms) {
        throw new BuildRefused([`${asm.file}: reload drawing matched single-use motor ${found.entry.designation}. Check the drawing and catalogue entry before rebuilding.`]);
      }
    }
    // A transcribed line exists only to reach its motor, in the case its own sheet names.
    if (asm.docFamily === 'instructions' && !found) {
      instructionProblems.push(`${asm.file}: ${asm.designationFromFile} reaches no catalogue motor`);
    } else if (asm.docFamily === 'instructions' && !found.caseAgrees) {
      instructionProblems.push(`${asm.file}: ${asm.designationFromFile} reaches ${found.entry.designation}, whose case `
        + `${found.entry.caseInfo ?? '(none stated)'} is not the sheet's ${folder}`);
    }

    // Throat: this motor's own drawing wins over the part's nominal.
    const statedThroat = throatFromDescription(row.desc);
    const throatIn = statedThroat ?? p.throatDiameterIn;
    const partDates = partSourceDates.get(p);
    let throatDates = statedThroat === undefined ? partDates.throat : [];
    let exitDates = partDates.exit;
    let exitConfidenceDates = partDates.exitConfidence;
    const noteDates = [];
    let exitIn = p.exitDiameterIn;
    let exitSource = p.exitSource;
    let exitConfidence = p.exitConfidence;
    const usesOwnSheetExit = exitSource === 'assembly-description' || exitSource === 'drawing-dash-table'
      || (exitSource === 'none' && p.exitVariesAcrossSheets);
    if (usesOwnSheetExit) {
      const statedExit = exitFromDescription(row.desc);
      exitIn = statedExit ?? (exitSource === 'drawing-dash-table' ? exitIn : undefined);
      exitSource = statedExit !== undefined ? 'assembly-description'
        : exitIn !== undefined ? 'drawing-dash-table' : 'none';
      exitConfidence = exitIn === undefined ? 'none' : 'high';
      if (statedExit !== undefined) exitDates = [];
    }
    const unstatedExitNote = exitIn === undefined && usesOwnSheetExit
      ? (p.exitVariesAcrossSheets
        ? 'Other drawings for this part disagree about its exit diameter, and this drawing gives no exit diameter.'
        : 'Another drawing for this part gives an exit diameter, but this drawing gives none.')
      : null;
    let contradictedNote;
    let medusa;

    if (p.medusa && p.exitSource === 'medusa') {
      const open = medusaOpening(row.desc);
      const g = p.medusa;
      if (open) {
        const n = open.outerCount ?? 0;
        const centerExit = g.centerExitIn;
        // Four decimals of an inch is 2.5 microns — well inside the +/- .005 in
        // the drawings' own title blocks call for, and it keeps a derived number
        // from printing 16 digits of false precision.
        exitIn = Math.round(equivalent(centerExit, ...Array(n).fill(g.outerExitIn)) * 1e4) / 1e4;
        exitSource = 'medusa-open-throats';
        exitConfidence = open.outerCountAssumed ? 'medium' : 'high';
        medusa = {
          openOuterThroats: n,
          outerCountAssumed: Boolean(open.outerCountAssumed),
          centerExitIn: centerExit,
          outerExitIn: g.outerExitIn,
          centerThroatIn: open.centerThroatIn ?? g.centerThroatIn,
          outerThroatIn: open.outerThroatIn,
        };
        // The store page also dates the centre throat when the sheet uses the moulded value.
        throatDates = open.centerThroatIn === undefined && g.centerThroatIn !== undefined ? partDates.exit : [];
      } else {
        // SAY WHY, like every other exit-less row (2026-09-14, from review). This branch
        // dropped the exit silently, so a Medusa whose description no pattern could read
        // shipped with `exitSource: 'none'` and NO explanation — in a file whose stated rule is
        // that every absence names its reason (`NO_EXIT_NOTES` covers 01680/01912/01600,
        // `cutNote` covers K76WN-P). I65W-PS was the one row in the whole file with an
        // unexplained blank; the `DRILL TO` fix above means nothing reaches here today, which
        // is exactly when a fallback is worth writing down rather than after it bites.
        exitSource = 'none'; exitConfidence = 'none';
        contradictedNote = `The nozzle is a Medusa, but this sheet's description `
          + `(${JSON.stringify(row.desc)}) does not state which throats are opened in any form `
          + `this build understands, so the equivalent exit area cannot be derived. `
          + `Reported rather than guessed: assuming centre-only would publish a number the sheet does not support.`;
      }
    }

    // A Medusa's throat is the equivalent of the throats it opens, not one hole.
    const throatEquivIn = medusa
      ? equivalent(medusa.centerThroatIn ?? 0, ...Array(medusa.openOuterThroats).fill(medusa.outerThroatIn ?? 0))
      : throatIn;

    /**
     * A SHEET THAT DRILLS A THROAT NARROWER THAN THE PART'S OWN MOULD, which
     * means the sheet is not describing that mould at all. (2026-09-08, from
     * review.)
     *
     * A dash number DRILLS — AeroTech's own printed rule — and drilling only ever
     * makes a throat bigger. So when a motor's LIST OF MATERIAL says ".500\"
     * DRILLED" against a part whose own drawing title block reads "NET MOLDED
     * .734\" THROAT", the two cannot both be about the same piece of hardware,
     * and the exit that came off that title block is not this motor's exit.
     *
     * L400W-PS is the case and, before this, the only one: its sheet calls out
     * 01800-3 ".500\" DRILLED" while `rcs_018003_nozzle_dwg.pdf` is the 1.750 in
     * / .734 in net-moulded second mould (revision "FUTURE B REDESIGNED FOR NET
     * MOLDED EXIT/THROAT 03/11/03"). The file shipped 1.750 in at confidence
     * "high" on a motor whose exit AREA is then 3.78x too large — about 23 N of
     * phantom thrust at a 20 kPa deficit on a 400 N motor, all of it on the up
     * side of apogee. `throatVariesAcrossSheets: [0.5, 0.734]` on the part had
     * already recorded the contradiction and nothing acted on it.
     *
     * WHAT IT FALLS BACK TO, and why that is the reading rather than a guess: the
     * base 01800 sheet prints the dash table "01800-1 NOZZLE DRILLED .413 Dt x
     * .900 De / 01800-2 NOZZLE DRILLED .594 Dt x .900 De", so a ".500 DRILLED"
     * 98 mm nozzle sits squarely between two documented dash numbers of the BASE
     * mould, whose exit is 0.900 in. Independent physical check: at 0.900 in the
     * expansion ratio is 3.24, inside this line's 1.96-7.55 band, where 1.750 in
     * gives 12.25 — 62 % above anything else AeroTech make. And the propellant
     * arithmetic agrees: ~2.4 kg of White Lightning over ~12.8 s through .500 in
     * is 1,500 kg/s/m2 of throat, which is N1000W's 1,540 (the other long-burn W
     * in this family); through .734 in it would be 697, half of any of them.
     *
     * Graded LOW even so, and labelled: the number is inferred from the base
     * mould's dash table rather than printed against this motor.
     */
    if (
      exitIn !== undefined
      && (exitSource === 'drawing-title' || exitSource === 'spec-page')
      && p.throatDiameterIn !== undefined
      && throatIn !== undefined
      && throatIn < p.throatDiameterIn - 0.002
    ) {
      const basePart = parts.get(p.basePartNo ?? '');
      const baseExit = basePart?.exitDiameterIn;
      exitDates = baseExit === undefined ? [] : partSourceDates.get(basePart).exit;
      exitConfidenceDates = [];
      if (baseExit !== undefined) noteDates.push(...partDates.throat);
      contradicted.push(`${asm.designationFromFile} (${part}): sheet drills ${throatIn} in, part moulds `
        + `${p.throatDiameterIn} in — exit ${exitIn} in dropped${baseExit !== undefined ? `, base ${baseExit} in used` : ''}`);
      exitIn = baseExit;
      exitSource = baseExit === undefined ? 'none' : 'base-spec-page';
      exitConfidence = baseExit === undefined ? 'none' : 'low';
      contradictedNote = baseExit === undefined
        ? undefined
        : `This sheet drills the throat to ${throatIn} in, narrower than the ${p.throatDiameterIn} in `
          + `${part}'s own drawing moulds — a dash number only ever enlarges a throat, so this motor is not `
          + `using that mould. The base ${p.basePartNo ?? part} exit is used instead.`;
    }

    /**
     * A NOZZLE THE SHEET SAYS WAS CUT SHORTER HAS NO KNOWN EXIT. (2026-09-13,
     * with the DMS drawings.)
     *
     * K76WN-P's row reads "54MM HYBRID NOZZLE .313" DT CUT TO 1.395" LONG". A
     * converging-diverging nozzle widens continuously from the throat to the exit
     * plane, so cutting the bell SHORTER moves the exit plane back up the cone
     * and the exit is SMALLER than the mould's — by an amount only the drawing's
     * own half-angle could give, and that is not on this sheet.
     *
     * Carrying the base 0.812 in across would therefore publish a number that is
     * too BIG, which is the direction that adds thrust the motor does not make
     * and overstates apogee. The dash-number rule does not cover this: a dash
     * number drills the throat and leaves the moulded exit alone, whereas this
     * says the moulded part itself was shortened. So the exit is dropped and the
     * reason is recorded. The throat still stands — it is stated outright.
     *
     * Deliberately narrow: it fires only on CUT/SHORTENED/TRIMMED language about
     * the nozzle's LENGTH. "CUT" appears nowhere else in the 375 sheets' nozzle
     * rows.
     */
    // `[^.]*` was wrong and silently matched nothing: the descriptions are full
    // of decimal inches ("CUT TO 1.395" LONG"), so a dot-excluding gap can never
    // reach the word LONG. Bounded any-character instead.
    const cutShorter = /\b(?:CUT|SHORTENED|TRIMMED)\b[\s\S]{0,30}?\bLONG\b|\bCUT\s+(?:DOWN|BACK)\b/i.exec(row.desc);
    let cutNote;
    if (exitIn !== undefined && cutShorter) {
      cutNote = `This sheet says the nozzle was ${cutShorter[0]} — the moulded ${part.replace(/-.*$/, '')} `
        + `exit of ${exitIn} in is the FULL bell's, and a bell cut shorter exits narrower than that by an `
        + 'amount the sheet does not give. Published as unknown rather than as a number that would be too '
        + 'large, since an overstated exit adds thrust the motor does not make.';
      noteDates.push(...exitDates);
      exitIn = undefined;
      exitSource = 'none';
      exitConfidence = 'none';
    }

    /**
     * A THROAT WIDER THAN THE MOULDED EXIT means the divergent section is gone.
     *
     * G69N-P: nozzle 01400, whose moulded geometry is a .104 in throat opening
     * to a .250 in exit — SPADED .313 in. A .313 in bore through a .250 in exit
     * removes the bell entirely, so the exit plane IS the bore. The motor makes
     * the case: 72 N average over 1.88 s on Warp 9, a propellant that only burns
     * that slowly at the low chamber pressure a huge throat gives.
     *
     * The alternative reading — exit unchanged at .250 in — is geometrically
     * impossible, so this is not a choice between two stories. It is still only
     * "medium": the number is inferred from the bore rather than printed.
     */
    const drawnExit = drawnExits.get(asm.designationFromFile);
    let drawnNote;
    if (drawnExit) {
      usedDrawnExits.add(asm.designationFromFile);
      if (documentKey(asm.docFamily, asm.file) !== documentKey('dms', drawnExit.file)) drawnExitProblems.push(`${asm.designationFromFile}: the entry was read from ${drawnExit.file}, but this sheet is ${asm.docFamily} ${asm.file}`);
      else if (!found) drawnExitProblems.push(`${asm.designationFromFile}: the sheet matches no catalogue motor, so nothing could fly this exit`);
      else if (drawnExit.partNo !== part) drawnExitProblems.push(`${asm.designationFromFile}: the entry was read for part ${drawnExit.partNo}, but the sheet names ${part}`);
      else if (exitIn !== undefined) drawnExitProblems.push(`${asm.designationFromFile}: the documents' text already gives an exit of ${exitIn} in`);
      else if (!Number.isFinite(drawnExit.exitIn) || !(drawnExit.exitIn > (throatEquivIn ?? 0))) drawnExitProblems.push(`${asm.designationFromFile}: the drawn exit of ${drawnExit.exitIn} in is not wider than the throat`);
      else {
        exitIn = drawnExit.exitIn;
        exitSource = 'assembly-drawing';
        exitConfidence = drawnExit.confidence;
        exitDates = [{ source: `${asm.file} drawing`, date: drawnExit.readOn }];
        exitConfidenceDates = [];
        cutNote = undefined;
        drawnNote = drawnExit.note;
      }
    }

    const mouldedExitIn = exitIn;
    if (exitIn !== undefined && throatEquivIn !== undefined && throatEquivIn > exitIn + 1e-6) {
      exitIn = throatEquivIn;
      exitSource = 'throat-bored-through';
      exitConfidence = 'medium';
      exitConfidenceDates = [];
    }

    const rec = {
      ...(found ? { motorId: found.entry.motorId } : {}),
      manufacturer: 'AeroTech',
      designation: asm.designationFromFile,
      ...(found ? { catalogDesignation: found.entry.designation, commonName: found.entry.commonName } : {}),
      // What a reader should understand the drawing to be OF. For a reloadable
      // motor that is the reload case; for a DMS motor there is no case to name,
      // so it says what the sheet actually is.
      caseFamily: isDms ? `${folder} DMS (single-use)` : folder,
      docFamily: isDms ? 'dms' : asm.docFamily === 'instructions' ? 'instructions' : 'reloadable',
      ...(found ? { casingDiameterMm: found.entry.diameter } : {}),
      nozzlePartNo: part,
      ...(exitIn !== undefined ? { exitDiameterM: round6(inToM(exitIn)), exitDiameterIn: exitIn } : {}),
      // ROUNDED FIRST, then converted (2026-09-08, from review). Taking the
      // metres from the full-precision Medusa equivalent while publishing the
      // inches to four decimals put the two units 1e-6 m apart on eight rows —
      // physically nothing (0.0001 in is 2.5 microns, well inside the drawings'
      // own +/- .005) but enough that the units cross-check could not be exact,
      // and an exact check is the only one that catches a real unit drift.
      ...(throatEquivIn !== undefined
        ? {
          throatDiameterM: round6(inToM(Math.round(throatEquivIn * 1e4) / 1e4)),
          throatDiameterIn: Math.round(throatEquivIn * 1e4) / 1e4,
        }
        : {}),
      exitSource,
      exitConfidence: join?.ruledInference && exitIn !== undefined ? 'medium' : exitConfidence,
      // Why a row is only "medium", in the file rather than in a commit message.
      // The dash-number rule is AeroTech's, printed on 14 of the 23 nozzle
      // drawing files; where their own sheet for this family does not print it, the
      // carry-across rests on the wider convention plus the fact that when the
      // 98 mm family DOES change an exit, the description says so outright
      // ("/1.75" EXIT"). Sound, but inferred — so it is labelled, not hidden.
      // ONE FIELD, EVERY REASON THAT APPLIES (2026-09-13, from review).
      //
      // These five were five separate conditional spreads of the SAME key, so a
      // row that tripped two rules kept only the last one's explanation and lost
      // the other without a word — in the field whose entire job is to say why a
      // number is not simply read off a drawing. No row trips two today, which is
      // exactly why nobody would have noticed the first one that did.
      ...(() => {
        const notes = [
          join?.ruledInference
            ? `${join.ruledInference.reason} Ruled by ${join.ruledInference.by} on ${join.ruledInference.date}.` : null,
          exitSource === 'base-spec-page' && exitConfidence === 'medium'
            ? 'Exit carried from the base part under the dash-number rule, which this family\'s own drawing does not print.' : null,
          medusa?.outerCountAssumed
            ? 'The sheet gives a drilled throat with no count, so only the centre throat is taken as open — the moulded state. If outer throats were also opened the exit area is larger.' : null,
          exitSource === 'throat-bored-through'
            ? `The sheet opens the throat to ${throatEquivIn} in, wider than this nozzle's ${mouldedExitIn} in moulded exit, so the divergent section is bored away and the exit plane is the bore itself.` : null,
          unstatedExitNote,
          contradictedNote ?? null,
          cutNote ?? null,
          drawnNote ?? null,
          exitIn === undefined ? NO_EXIT_NOTES[part] : null,
        ].filter(Boolean);
        return notes.length ? { confidenceNote: notes.join(' ') } : {};
      })(),
      ...(medusa ? { medusa } : {}),
      provenance: {
        assemblyDrawing: asm.file,
        lomDescription: row.desc,
        // Where on an instruction sheet the transcribed line is (INSTRUCTION_SHEET_NOZZLES).
        ...(asm.lomLocation ? { lomLocation: asm.lomLocation } : {}),
        // The drawing's own title block agrees with the filename's designation
        // (the sheet often omits the delay tag, so the stem is what is checked).
        designationOnSheet: asm.designationOnSheet ? 'exact' : asm.designationStemOnSheet ? 'stem' : 'no',
        // The document that actually gave THIS row's exit — not the part's
        // best document. The N1000W's 1.750 in comes off its own assembly sheet,
        // and pointing at the base part's store page (which says 0.900 in) would
        // send a reader to a number that contradicts the row.
        ...(exitSource === 'medusa-open-throats'
          ? { medusaGeometry: exitDates[0]?.source }
          : { exitFrom: unstatedExitNote ? undefined : exitSource === 'assembly-description' || exitSource === 'assembly-drawing' ? asm.file
            : exitSource === 'drawing-title' || exitSource === 'drawing-dash-table' ? p.provenance.drawing
              : exitSource === 'base-spec-page' ? exitDates[0]?.source
              : p.provenance.specPage ?? p.provenance.baseSpecPage ?? p.provenance.drawing ?? asm.file }),
        matchedVia: found?.via,
        caseAgrees: found ? found.caseAgrees : undefined,
        // Why a sheet whose name reaches no motor has one: the documents its entry quotes.
        ...(join ? { joinEvidence: join.evidence } : {}),
        ...(join?.ruledInference ? { ruledInference: join.ruledInference } : {}),
      },
    };
    if (join?.ruledInference) noteDates.push({ source: `${asm.file} ruled inference`, date: join.ruledInference.date });
    drawingSourceDates.set(rec, {
      throat: throatDates,
      exit: exitIn === undefined ? [] : [...exitDates, ...exitConfidenceDates],
      notes: noteDates,
    });
    rows.push(rec);
    if (!found) unmatched.push({ file: asm.file, designation: asm.designationFromFile });
  }

  // An entry that joined nothing is stale: the sheet was renamed, removed, or
  // stopped naming a nozzle. Each says which.
  const present = new Set(raw.assemblies.map((a) => documentKey(a.docFamily, a.file)));
  for (const j of joins.values()) {
    if (joined.has(j)) continue;
    joinProblems.push(present.has(documentKey(j.docFamily, j.file))
      ? `${j.docFamily} ${j.file}: the sheet names no nozzle, so the entry joins nothing`
      : `${j.docFamily} ${j.file}: no such sheet in this document set — delete the entry, or correct its file`);
  }
  for (const m of drawnExits.keys()) if (!usedDrawnExits.has(m)) drawnExitProblems.push(`${m}: named in SHEET_DRAWN_EXITS but has no sheet`);
  if (drawnExitProblems.length > 0) {
    throw new BuildRefused(['An exit in SHEET_DRAWN_EXITS does not hold:', ...drawnExitProblems.map((p) => `  ${p}`)]);
  }
  if (joinProblems.length > 0 || instructionProblems.length > 0) {
    throw new BuildRefused([
      ...(joinProblems.length > 0
        ? ['A sheet join in SHEET_CATALOGUE_JOINS does not hold:', ...joinProblems.map((p) => `  ${p}`)] : []),
      ...(instructionProblems.length > 0
        ? ['An instruction-sheet nozzle row in INSTRUCTION_SHEET_NOZZLES does not hold:', ...instructionProblems.map((p) => `  ${p}`)]
        : []),
    ]);
  }
  return { parts, perDrawing, rows, unresolved, unmatched, contradicted };
}

/**
 * ONE ROW PER MOTOR — and the reason that is not just deduplication.
 *
 * Several drawings describe one catalogue motor: three delay lengths of the
 * same reload (H165R-S/-M/-L), or two nozzle OPTIONS for the same motor. The
 * delay variants always agree. The options do not, and they are real:
 *
 *   K1100T   01670-3 single throat, exit 1.250 in  |  01700-12 Medusa, exit 1.046 in
 *   K550W    01670   single throat, exit 1.250 in  |  01700-10 Medusa, exit 0.820 in
 *   I300T    01550-1                 exit 0.688 in |  01500-7               exit 0.438 in
 *   I115W / I117FJ / I215R / I229T / I599N   "New Small Nozzle" | "Original Medusa Nozzle"
 *   M650W    01780-1 "New Single-Throat"     | 01750-2 "Older Medusa"
 *
 * On K1100T and K550W the two options have the SAME total throat area to three
 * decimals (0.615 in and 0.455 in equivalent), which is what a genuine
 * alternative looks like — same motor performance, different nozzle hardware.
 * So the file must not pretend to know which one is in the user's motor. The
 * primary is chosen by AeroTech's own labels where they exist ("New" beats
 * "Original"/"Older"), then by how many sheets show it; every other exit is
 * kept in `alternatives`, and `exitAmbiguous` marks the row so a consumer can
 * ask instead of assuming. Between 1.250 in and 1.046 in there is 43 % of the
 * exit AREA, which is 43 % of the pressure-thrust term.
 *
 * A throat that differs while the exit agrees (G76: 0.156 in on one sheet,
 * 0.172 in on two) is recorded in `throatVariants`. The selected throat sets
 * the burnout fade for the nozzle terms. The exit area is the same.
 */
const NEWER = /\bnew\b/i;
const OLDER = /\b(original|older|old)\b/i;
const label = (file) => {
  const name = posix.basename(file);
  return NEWER.test(name) ? 0 : OLDER.test(name) ? 2 : 1;
};

/**
 * THE SHEET'S OWN DATED REVISION BLOCK OUTRANKS ITS FILENAME. (2026-09-08,
 * from review.)
 *
 * The pick below used to start at `label()`, which reads the FILENAME — and a
 * filename says "New Single-Throat Nozzle" only where whoever saved the PDF
 * chose to write it. Every RCS sheet carries a REVISIONS block that dates its
 * own content, and on two motors that block flatly contradicts the majority:
 *
 *   K1100T-L  "FUTURE C PER EO 'C', NEW HIGH POWER NOZZLE 8/19/04"  01670-3, exit 1.250 in
 *   K1100T-M/-S/-X  stop at "FUTURE B RMS-PLUS DELAY SYSTEM 1/11/02"  01700-12 Medusa, 1.0458 in
 *   K550W-L   "FUTURE C PER EO 'C', NEW H/P NOZZLE 8/19/04"          01670,   exit 1.250 in
 *   K550W-M/-S      stop at "FUTURE B ... 1/14/02"                   01700-10 Medusa, 0.8197 in
 *
 * Majority-of-sheets voted 3-1 and 2-1 for the part AeroTech's own engineering
 * order says was REPLACED, understating the exit AREA by 1.43x on K1100T and
 * 2.33x on K550W. M650W is the control: there the filename heuristic happened
 * to agree, and the 2021 revision "SUBSTITUTE 75MM SMALL THROAT NOZZLE FOR
 * 75MM MEDUSA NOZZLE" says the same thing independently.
 *
 * Only revisions that MENTION THE NOZZLE count — a delay-system or seal-disk
 * revision dates the sheet, not the part this file is about. 32 of the 324
 * sheets carry one. Where no sheet in a group has one, the filename label and
 * then the majority decide exactly as before.
 */
function nozzleDocumentDates(doc) {
  let revisionDate = '';
  let invalidRevision;
  for (const revision of doc.revisions ?? []) {
    if (!revision.mentionsNozzle) continue;
    const date = revision.isoDate;
    if (isSourceDate(date)) {
      if (date > revisionDate) revisionDate = date;
    } else {
      invalidRevision ??= { source: `${doc.file} revision ${revision.letter ?? ''}`.trimEnd(), date };
    }
  }
  // Rank on valid revision dates. Carry malformed nozzle revisions through to
  // the final date check, where only evidence behind published motor rows counts.
  return {
    revisionDate, invalidRevision,
    sourceDate: invalidRevision ?? { source: doc.file, date: revisionDate || RCS_DOWNLOAD_DATE },
  };
}

const documentKey = (family, file) => `${family ?? 'reloadable'}\u0000${file}`;

/**
 * The drawing rows collapsed to ONE ROW PER MOTOR (above), sorted by
 * designation and case. `assemblies` is the extractor's, for the sheets'
 * dated revision blocks.
 */
export function oneRowPerMotor(rows, assemblies) {
  const datesByFile = new Map(assemblies.map(a => [documentKey(a.docFamily, a.file), nozzleDocumentDates(a)]));
  const documentDates = row => datesByFile.get(documentKey(row.docFamily, row.provenance.assemblyDrawing));
  const revDate = row => documentDates(row)?.revisionDate ?? '';
  const sheetDate = row => documentDates(row)?.sourceDate
    ?? { source: row.provenance.assemblyDrawing, date: RCS_DOWNLOAD_DATE };
  const rowDates = row => {
    const { throat = [], exit = [], notes = [] } = drawingSourceDates.get(row) ?? {};
    return [sheetDate(row), ...throat, ...exit, ...notes];
  };
  const rowLabel = (row) => label(row.provenance.assemblyDrawing);

  const grouped = new Map();
  const familiesByPath = new Map();
  for (const r of rows) {
    const key = r.motorId ?? `raw:${r.caseFamily}/${r.designation}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(r);
  }
  for (const { file, docFamily = 'reloadable' } of assemblies) {
    if (!familiesByPath.has(file)) familiesByPath.set(file, new Set());
    familiesByPath.get(file).add(docFamily);
  }
  const motorRows = [];
  for (const group of grouped.values()) {
    const mixedFamilies = new Set(group.map(row => row.docFamily ?? 'reloadable')).size > 1;
    const drawingRef = (row) => {
      const file = row.provenance.assemblyDrawing;
      return mixedFamilies || familiesByPath.get(file)?.size > 1 ? `${row.docFamily ?? 'reloadable'}/${file}` : file;
    };
    const drawings = group.map(drawingRef).sort();
    // A SHEET WITH NO EXIT IS NOT A SECOND NOZZLE. (2026-09-08, from review.)
    // `undefined` counted as a distinct member of this Set, so a group holding
    // one sheet that states an exit and one that does not read as two published
    // OPTIONS: the row would be marked `exitAmbiguous` and its note would offer
    // the reader "<part> undefined in" as the alternative. Only sheets that
    // actually state an exit can disagree about one. No group in the current
    // document set mixes the two — J615ST-20A, the one exitless motor, is
    // exitless on every sheet — so this changes no number today; it stops a
    // future aerospike or blank sheet from making a nonsense row.
    const exits = [...new Set(group.map((r) => r.exitDiameterM).filter((v) => v !== undefined))];
    const tally = (row) => group.filter((r) => r.exitDiameterM === row.exitDiameterM).length;
    const ranked = [...group].sort((a, b) => {
      // ...and it can never be the PRIMARY while a sibling states one. The row's
      // whole job is to carry an exit diameter (2026-09-08, from review).
      const ea = a.exitDiameterM === undefined ? 1 : 0;
      const eb = b.exitDiameterM === undefined ? 1 : 0;
      if (ea !== eb) return ea - eb;
      const ra = revDate(a);
      const rb = revDate(b);
      if (ra !== rb) return rb.localeCompare(ra, 'en'); // newest dated nozzle revision first
      const la = rowLabel(a);
      const lb = rowLabel(b);
      if (la !== lb) return la - lb;
      const na = tally(a);
      const nb = tally(b);
      if (na !== nb) return nb - na;
      return a.provenance.assemblyDrawing.localeCompare(b.provenance.assemblyDrawing, 'en')
        || (a.docFamily ?? 'reloadable').localeCompare(b.docFamily ?? 'reloadable', 'en');
    });
    const [pick] = ranked;
    // Source should lead with the selected drawing when the first citation
    // describes a different exit or part.
    const firstDrawingRow = group.find(row => drawingRef(row) === drawings[0]);
    if (firstDrawingRow.exitDiameterM !== pick.exitDiameterM || firstDrawingRow.nozzlePartNo !== pick.nozzlePartNo) {
      drawings.unshift(...drawings.splice(drawings.indexOf(drawingRef(pick)), 1));
    }

    const { assemblyDrawing, medusaGeometry, ...prov } = pick.provenance;
    if (pick.exitSource === 'medusa-open-throats') {
      prov.exitFrom = `${medusaGeometry} (geometry) + ${drawingRef(pick)} (throats opened)`;
    } else if (prov.exitFrom === assemblyDrawing) {
      prov.exitFrom = drawingRef(pick);
    }
    const out = { ...pick, provenance: { ...prov, assemblyDrawings: drawings } };
    // Dates follow the selected figures, their alternatives and published notes.
    const dates = rowDates(pick);
    // Every sibling with the same exit availability can win on its revision,
    // including sheets that will be omitted from the deduplicated alternatives.
    for (const row of group) {
      if (row === pick || (row.exitDiameterM === undefined) !== (pick.exitDiameterM === undefined)) continue;
      const invalidRevision = documentDates(row)?.invalidRevision;
      if (invalidRevision) dates.push(invalidRevision);
    }
    const publishedThroats = [pick.throatDiameterIn];

    // 0.002 in is below the +/- .005 the drawings themselves specify, so two
    // numbers closer than that are the same throat written two ways (0.615 on a
    // single-throat sheet against the Medusa equivalent 0.6153), not a variant.
    const throats = [...new Set(group.map((r) => r.throatDiameterIn).filter((v) => v !== undefined))]
      .sort((a, b) => a - b);
    const throatToleranceIn = 0.002;
    const distinct = [];
    for (const throat of throats) {
      if (distinct.length === 0 || throat - distinct.at(-1) > throatToleranceIn) distinct.push(throat);
    }
    if (distinct.length > 1) out.throatVariants = distinct;

    if (exits.length > 1) {
      out.exitAmbiguous = true;
      // NEVER "high" WHEN TWO PUBLISHED SHEETS DISAGREE. (2026-09-08, from
      // review.) `exitAmbiguous` said so, but `exitConfidence` — the field a
      // consumer filters on — still read "high", so a caller that trusted the
      // grade would pick one of two numbers up as settled. Between the K1100T's
      // two options there is 43 % of the exit area and therefore 43 % of the
      // pressure-thrust term; on I300T-L the two differ by 2.47x in area. A
      // dated revision on the winning sheet is real evidence and is recorded in
      // `exitPickedBy`, but it still describes AeroTech's CURRENT hardware, not
      // necessarily the reload kit in the user's hand.
      const contender = ranked.find((r) => r.exitDiameterM !== undefined && r.exitDiameterM !== pick.exitDiameterM);
      let selectionNote;
      if (revDate(pick) !== revDate(contender)) {
        out.exitPickedBy = 'dated-revision';
        selectionNote = `The one used here is the one that sheet's own dated revision block calls current (${revDate(pick)}); `;
      } else if (rowLabel(pick) !== rowLabel(contender)) {
        out.exitPickedBy = 'sheet-label';
        selectionNote = rowLabel(pick) === 0
          ? "The one used here is the one AeroTech's own sheet name calls the newer; "
          : "AeroTech's sheet name marks the competing option as older; ";
      } else if (tally(pick) !== tally(contender)) {
        out.exitPickedBy = 'majority-of-sheets';
        selectionNote = 'The one used here is the one more sheets show; ';
      } else {
        out.exitPickedBy = 'alphabetical';
        selectionNote = 'The leading options are equally supported. The provisional default is first alphabetically by drawing path and document family; ';
      }
      if (out.exitConfidence === 'high') out.exitConfidence = 'medium';
      // ONE LIST, DESCRIBED ONCE. (2026-09-08, from review.) The prose note and
      // `alternatives` were built from two separate dedupes of the same rows —
      // a Map, which keeps the LAST row for a repeated part number, against a
      // findIndex filter, which keeps the FIRST. Where one part number appeared
      // twice in a group with different exits (a Medusa part whose exit is
      // resolved per motor is the way that happens), the sentence a user reads
      // and the list a consumer reads would name the same part with two
      // different numbers. The note is now written FROM the list it describes,
      // so they cannot disagree.
      //
      // Preserve the order of distinct options while using the highest-ranked
      // sheet for each option's citation and throat.
      const sameOption = (a, b) => a.nozzlePartNo === b.nozzlePartNo && a.exitDiameterM === b.exitDiameterM;
      out.alternatives = group
        .filter((r) => r.exitDiameterM !== undefined && r.exitDiameterM !== pick.exitDiameterM)
        .filter((r, i, xs) => xs.findIndex(y => sameOption(r, y)) === i)
        .map((option) => {
          const r = ranked.find(candidate => sameOption(candidate, option));
          dates.push(...rowDates(r));
          publishedThroats.push(r.throatDiameterIn);
          return {
            nozzlePartNo: r.nozzlePartNo,
            exitDiameterM: r.exitDiameterM,
            exitDiameterIn: r.exitDiameterIn,
            throatDiameterM: r.throatDiameterM,
            assemblyDrawing: drawingRef(r),
            lomDescription: r.provenance.lomDescription,
            // Preserve a centre-only reading when the count was assumed.
            ...(r.medusa && (r.medusa.openOuterThroats > 0 || r.medusa.outerCountAssumed) ? { medusa: r.medusa } : {}),
          };
        });
      const others = out.alternatives.map((a) => `${a.nozzlePartNo} ${a.exitDiameterIn} in`
        + (a.medusa?.outerCountAssumed ? ' (assumed to have only its centre throat open)' : ''));
      // APPEND, NEVER ASSIGN (2026-09-14, from review) — a LATENT fix, and the record of what
      // it is and is not matters, because the review that prompted it got the mechanism wrong.
      //
      // This was `out.confidenceNote = ...`, which would silently destroy whatever the "one
      // field, every reason that applies" block above had built — the identical defect that
      // block was written to fix, in the same field, one commit later.
      //
      // THE REVIEW CLAIMED IT WAS LIVE ON EIGHT SHIPPED ROWS (I115W-M, I117FJ-M, I215R-M,
      // I229T-M, I300T-14A, I599N-P, K1100T-L, M650W-P), reasoning that each carries
      // `exitSource: 'base-spec-page'` at `medium` and so had the dash-number sentence
      // generated and then overwritten. IT DID NOT. Those rows read `medium` only BECAUSE of
      // the downgrade three lines above; at row-build time they were `high`, so the sentence —
      // whose condition is `base-spec-page && medium` — was never generated for them at all.
      // Proved by making this change and regenerating: the notes on all eight are byte-identical
      // and only I65W-PS moved. The 24-vs-0 split the review measured is real and has a
      // different cause: the dash sentence marks a family whose own drawing does not print the
      // rule, which is what `high` vs `medium` encodes at ROW level, and the ambiguity downgrade
      // is about something else entirely. Those eight are correctly without it.
      //
      // So this changes no published note today. It is still right: `cutNote` and
      // `contradictedNote` are set per row and CAN coexist with ambiguity, and either would
      // have been destroyed here without a word. A field that accumulates reasons must be
      // written in one place and appended to everywhere else — the row that trips two rules is
      // always the one nobody tested.
      const count = out.alternatives.length === 1 ? 'two' : out.alternatives.length === 2 ? 'three' : String(out.alternatives.length + 1);
      const ambiguityNote = `AeroTech publish ${count} nozzles for this motor (${pick.nozzlePartNo} `
        + `${pick.exitDiameterIn} in against ${others.join(', ')}). `
        + selectionNote
        + 'check which nozzle is in your reload kit before trusting the exit area.';
      out.confidenceNote = out.confidenceNote
        ? `${out.confidenceNote} ${ambiguityNote}`
        : ambiguityNote;
    }
    if (out.throatVariants) {
      if (!out.alternatives && out.throatDiameterIn !== undefined) {
        const note = `The drawings give throats of ${distinct.join(', ')} in for the same exit. The simulation uses ${out.throatDiameterIn} in to time the burnout fade.`;
        out.confidenceNote = [out.confidenceNote, note].filter(Boolean).join(' ');
      }
      const uncovered = new Set(distinct.filter(t => !publishedThroats.some(other => Math.abs(t - other) <= throatToleranceIn)));
      for (const row of group) {
        if (uncovered.has(row.throatDiameterIn)) dates.push(sheetDate(row), ...(drawingSourceDates.get(row)?.throat ?? []));
      }
    }
    motorSourceDates.set(out, dates);
    motorRows.push(out);
  }
  motorRows.sort((a, b) => a.designation.localeCompare(b.designation, 'en') || a.caseFamily.localeCompare(b.caseFamily, 'en'));
  return motorRows;
}

/**
 * Why a part has no exit diameter. Stated per part, because "no number" and
 * "no number is meaningful" are different answers and a consumer has to be able
 * to tell them apart.
 */
/**
 * WHAT THE DMS DRAWINGS THEMSELVES SAY, where it differs from what this file
 * publishes. Recorded 2026-09-13, when all 41 new DMS rows were read back from
 * their own PDFs by someone other than the code that wrote them, and every
 * published exit was then attacked by a second reader. NO EXIT WAS REFUTED.
 * (41 of the 49 DMS rows carried an exit at that pass and the other eight
 * published none, so there was nothing to check on those. The figure has moved
 * since - counts.dmsRowsWithExit has it - because v0.133 read the I65W-PS exit
 * off part 01700-1 a day later, and on 2026-10-01 part 01600's store page gave
 * the I40N-P and J33N-P theirs; none of those exits was part of the pass.)
 * What that pass turned up anyway is kept below (the count is no longer written out here -
 * it was "These four" after the list had been cut to three, in the very commit that added a
 * build-time check because the list "is no longer trusted prose"), because a finding nobody
 * writes down is a finding that has to be made twice.
 *
 * NONE OF THEM CHANGES A ROW, and the reason is a standing rule of this file:
 * a leader-line CALLOUT on a drawing is an unlabelled number, so it is only
 * ever a cross-check, never the answer. The LIST OF MATERIAL text is the
 * answer. That rule is why `exitOnDrawing` exists on parts and why the Tripoli
 * letters are compared and not used.
 *
 * TWO WERE ACTED ON LATER. I40N-P: on 2026-10-01 part 01600's own store page
 * turned out to state the same 0.289 in its sheet's callout shows
 * (STORE_PAGES_READ_LIVE), so the callout became corroboration, as K62N-P's is.
 * K76WN-P: its sheet dimensions the exit, and the owner ruled on 2026-12-25 that
 * such exits are published (SHEET_DRAWN_EXITS). That question had waited here,
 * in a comment, since September; a question for the owner belongs on the board.
 */
/** How many DMS exits that 2026-09-13 pass read back: a fixed fact about one day. */
const DMS_EXITS_READ_BACK_2026_09_13 = 41;

const DMS_SHEET_OBSERVATIONS = [
  {
    motors: ['I40N-P'],
    field: 'exitSource',
    published: 'spec-page',
    onSheet: 0.289,
    partNo: '01600',
    note: 'The 0.289 in exit is published since 2026-10-01: part 01600\'s store page states "0.289" diameter '
      + 'exit". The sheet carries the same figure as one of two leadered aft-end diameters, 0.289 in beside '
      + 'the 0.156 in throat, recorded here on 2026-09-13 as a candidate exit and not taken because it is a '
      + 'callout. It agrees with the page, and the row\'s provenance names only the page.',
  },
  {
    motors: ['K62N-P'],
    field: 'exitSource',
    published: 'spec-page',
    onSheet: 0.5,
    note: 'The 0.5 in exit is right, and the sheet states it DIRECTLY (a leadered 0.500 in callout beside '
      + 'the 0.250 in throat) as well as the part page. The row\'s provenance understates what backs it. '
      + 'No number changes.',
  },
];

/**
 * AND THE OBSERVATIONS ARE CHECKED AGAINST THE ROWS THEY DESCRIBE.
 *
 * The first version of this list carried a fourth entry claiming H195NT-14A and
 * I205W-14A publish a 0.313 in throat against their sheets' 0.291 - "the two
 * sources disagree by 7.6 %". THEY DO NOT. Both rows publish 0.291, which is
 * exactly what the sheets say and what part 01550's own spec page says; 0.313
 * is part 01550-1's DRILLED dash number, a different part.
 *
 * IT GOT THERE BECAUSE I HAND-TYPED THE VERIFICATION INPUT instead of feeding
 * the exported rows, mistyped those two throats, and the readers correctly
 * reported a disagreement against my typo. I then wrote that disagreement into
 * this file AND into a user-facing release note - the exact fault v0.130 had
 * been cut one release earlier to correct.
 *
 * So the list is no longer trusted prose. Every entry's `published` value is
 * compared with what the file actually publishes for those motors, and a
 * mismatch FAILS THE BUILD. An observation that cannot survive that check is
 * not an observation, it is a story.
 */


const NO_EXIT_NOTES = {
  // J615ST-20A only. An aerospike expands against the ambient stream instead of
  // a moulded bell, so it has no exit plane for A_exit x (p0 - p) to act on —
  // altitude compensation is what the geometry is FOR. Leaving this blank is
  // the correct answer, not a gap to be filled.
  '01680': 'Aerospike with an annular ring — no conventional exit plane, so the pressure-thrust term does not apply as it does to a bell nozzle. Deliberately blank.',
  // The one that arrived with the DMS single-use drawings, 2026-09-13: a real
  // absence with a stated reason, not a gap waiting to be filled. 01600 was a
  // second until 2026-10-01, when its own store page turned out to state its
  // exit (STORE_PAGES_READ_LIVE): that absence was a page this set never saved.
  '01912': 'Not a nozzle part at all: the 29 mm DMS moulded case has its nozzle MOULDED INTO THE CASE, and the sheet gives only the throat it is drilled to. There is no nozzle drawing or store page to take an exit from, because there is no separate part. The exits of the motors that use it are read off their own full-scale sheets (SHEET_DRAWN_EXITS).',
};

/**
 * Which motors a no-exit part affects, COUNTED rather than written down.
 *
 * The first draft of the 01912 and 01600 notes ended "Affects G125T, G72DM, G75M and
 * G80T" and "Affects I40N-P and J33N-P" — hand-written lists over data this
 * build already holds, which is the pattern the coverage block was rewritten to
 * remove ("a hand-written coverage claim is exactly how 'every 98 mm motor'
 * reached a release note"). One of them also quoted the part as
 * `REV. C G MOLDED CASE`, a string this same commit strips as a column bleed.
 */

// ------------------------------------------------------------------ gaps

/**
 * Manufacturers with no nozzle data here, and why. Stated in the file itself so
 * a consumer can tell "we have not got it" from "it does not exist", and so
 * measured numbers have a documented place to land.
 *
 * LOKI: this paragraph used to say nothing published had been found and that
 * the owner would measure the line. Both halves turned out to be published by
 * Loki, and since 2026-09-13 the LOKI section below reads them. What is left for
 * a caliper was the two 54/4000 one-time-use nozzles (L2050LW, M1378LR), whose
 * commercial-throat cell reads "Single Use", and the L1040LR's single-use nozzle;
 * the owner measured all three on 2026-12-10. They are in MEASURED_NOZZLES below,
 * never by hand in nozzles.json
 * (a hand edit is wiped by the next run of this script). Testers' own RASAero
 * files are NOT a source, and they show why a user-typed number is not data:
 * four type 0.9 in for the 54 mm K627LR, and the same corpus types 0, 0.91 and
 * 1.3 in for the SAME motor (`38mm Min Diameter.CDX1`, `38mm_thought
 * experiment.CDX1`). None of that is imported.
 *
 * CESARONI: the 2026-10-01 re-check found four historical Tripoli throats,
 * recorded separately below for comparison. No exit was found.
 */
const MEASURED_NOZZLES = [
  // Ruled, measured additions go here, e.g.
  // { manufacturer: 'Loki', partNo: '54/4000 single-use', exitDiameterIn: 1.0,
  //   throatDiameterIn: 0.5, measuredBy: 'owner, calipers', measuredOn: '2026-09-??',
  //   appliesTo: [{ motorId: '5f4294d2000231000000043e', designation: 'L2050LW' }] },
  //
  // Normally the motor has no published row. To replace one, add
  // replacesPublished: { exitSource: 'loki-case-table', reason: 'The caliper
  // reading is from the single-use nozzle in this kit; the table describes
  // the standard nozzle.' } to the measurement for L1040LR (54/2800,
  // motorId '5f4294d2000231000000043d'). Its low-confidence 1.25 in published
  // exit stays in the measured row's provenance. The opt-in requires that
  // the published row still exists and has the stated exitSource.
  // Each entry reaches `measured` for the record and `motors` for the app.
  // `appliesTo` names each motor by its motors.json id and designation.
  // Measured by the owner on the hardware, 2026-12-10 (docs/testing/issues-2026-12-10b.md).
  {
    manufacturer: 'Loki', partNo: '54/2800 single-use (L1040LR)', exitDiameterIn: 1.324, throatDiameterIn: 0.495,
    measuredBy: 'the owner', measuredOn: '2026-12-10',
    appliesTo: [{ motorId: '5f4294d2000231000000043d', designation: 'L1040LR' }],
    replacesPublished: {
      exitSource: 'loki-case-table',
      reason: 'Loki\'s reload list says the L1040 kit uses a single-use nozzle with a 2-turn internal retaining ring; '
        + 'the measured exit is that nozzle\'s, while the 1.25 in case-table figure describes the standard #42 nozzle.',
    },
  },
  {
    manufacturer: 'Loki', partNo: '54/4000 single-use (L2050LW)', exitDiameterIn: 1.593, throatDiameterIn: 0.825,
    measuredBy: 'the owner', measuredOn: '2026-12-10',
    appliesTo: [{ motorId: '5f4294d2000231000000043e', designation: 'L2050LW' }],
  },
  {
    manufacturer: 'Loki', partNo: '54/4000 single-use (M1378LR)', exitDiameterIn: 1.562, throatDiameterIn: 0.658,
    measuredBy: 'the owner', measuredOn: '2026-12-10',
    appliesTo: [{ motorId: '5f4294d2000231000000044c', designation: 'M1378LR' }],
  },
];

/**
 * Owner ruling, 2026-10-02: comparison only, never motor rows or measured
 * exits. Transcribed from docs/research/cesaroni-nozzle-recheck-2026-10-01.md
 * section 2. Tripoli measured THROATS in 2001, not today's exit geometry.
 * The unmatched G69 has no printed unit: do not silently call it inches.
 */
const TRIPOLI_CESARONI = [
  {
    designation: '512I285-A', motorId: '5f4294d200023100000000c6', catalogDesignation: '512I285-15A',
    certFile: 'https://web.archive.org/web/20061128/http://www.pro38.com/pdfs/512I285-15A.pdf',
    testDate: '2001-09-08', certifiedUntil: '2005-11-01', certThroatIn: 0.344,
    evidence: 'Tripoli letter dated October 1, 2001, text layer: "Nozzle Throat Diameter" 0.344″. '
      + '510.1 Ns and 272.4 g match catalogue motorId; the current Pro38 page gives "Test Date 09/08/2001".',
  },
  {
    designation: '384I205-A', motorId: '5f4294d200023100000000b7', catalogDesignation: 'I205',
    certFile: 'https://web.archive.org/web/20030803/http://www.pro38.com/curves/384I205.jpg',
    testDate: '2001-09-08', certifiedUntil: '2005-11-01', certThroatIn: 0.297,
    evidence: 'Image only, read by eye in the 2026-10-01 research: "Nozzle Throat Diameter" 0.297″. '
      + 'The letterhead and date are cropped; 380.9 Ns and 206.1 g match the OOP catalogue I205.',
  },
  {
    designation: '244H153-A', motorId: '5f4294d20002310000000088', catalogDesignation: 'H153',
    certFile: 'https://web.archive.org/web/20061128/http://www.pro38.com/pdfs/244H153-13A.pdf',
    testDate: '2001-09-08', certifiedUntil: '2005-11-01', certThroatIn: 0.234,
    evidence: 'Tripoli letter dated October 1, 2001, text layer checked against a render: '
      + '"Nozzle Throat Diameter" 0.234″. 258 Ns and 143.9 g match the OOP catalogue H153.',
  },
  {
    designation: '133G69-A', unmatched: true,
    certFile: 'https://web.archive.org/web/20210608/http://www.pro38.com/pdfs/133G69-12A.pdf',
    testDate: '2001-09-08', certifiedUntil: '2005-11-01', certThroatValue: 0.152, certThroatUnit: 'not printed',
    evidence: 'Tripoli letter dated October 1, 2001, text layer checked against a render: '
      + '"Nozzle Throat Diameter" 0.152 (no unit printed). Classic, 128.8 Ns and 84 gm; no catalogue row. '
      + 'The catalogue G69 (117G69-14A) is Skidmark, 121.1 Ns and 61.5 g: a different motor, never a match.',
  },
];

/* ------------------------------------------------------------------- LOKI
 *
 * LOKI RESEARCH, added 2026-09-13. Until now this file's `gaps.Loki` said there
 * was no published Loki geometry and that the owner would have to measure his
 * own nozzles. That was wrong twice over, and both halves are published by Loki
 * themselves:
 *
 *  1. `https://lokiresearch.com/page/Tech_Info` prints NOZZLE EXIT DIAMETERS as
 *     a band table per casing diameter, and the numbering convention that makes
 *     it usable — "Every nozzle is engraved with a number indicating the throat
 *     size in 64ths of an inch. For example, a #24 nozzle has a 24/64" = 0.375"
 *     throat diameter." The owner had read that page and we both concluded the
 *     exits were not on it; they are, at the FOOT of the page, below the O-ring
 *     table (Eric, 2026-09-13: "we thought they didn't publish the exit
 *     diameters, but the exit diameters are on the bottom of the page").
 *
 *  2. Every reload kit's INSTRUCTION SHEET names the nozzle that motor takes,
 *     in a table headed "Important! The correct nozzle must be used or motor
 *     failure may occur!". The owner put all 21 in `docs/Loki Data`.
 *
 * So the join is Loki's own: nozzle number -> that casing's exit band -> motorId.
 *
 * THE BANDS ARE WHY THIS WORKS AT ALL. Loki mould ONE exit per casing size per
 * band and drill the throat to suit the motor — the same arrangement AeroTech's
 * dash numbers describe, and the reason the old gap note could say "five or six
 * measurements would cover the line, because Loki change only the throat". So
 * an exit follows from a nozzle number, and a nozzle number is published for
 * every motor whose CASE is in Loki's table, sheet on disk or not.
 *
 * THREE SOURCES FOR THE NUMBER, in precedence order:
 *   - `loki-sheet` (high): the motor's own instruction sheet names it.
 *   - `loki-reload-list` (high): Loki's Reload Kits list names it for the motor.
 *   - `loki-case-table` (medium): Loki's "Commercial Nozzle throat" column for
 *     that case. Published data, but joined through thrustcurve.org's
 *     `caseInfo` string rather than read off a sheet with the motor's own name
 *     on it, so it is one inference wide and says so.
 *
 * The build checks every sheet against the commercial case column where both
 * exist (`lokiSheetVsTable`), and against any number on the reload list for
 * the same motor. The reload list can supersede the case column. When the list
 * identifies a single-use nozzle, the standard exit band carries low confidence.
 *
 * WHAT IS DELIBERATELY NOT USED. The same Tech Info table carries a "Suggested
 * EX Nozzle throat" column beside the commercial one, and it is a different
 * number: 38/480 suggests #22 where the commercial motor takes #19, 76/8000
 * suggests #60 against #56. It is a starting point for people making their own
 * propellant ("based on the use of typical packable EX propellant
 * formulations"). Taking that column instead would widen the 38/480 throat by
 * 34 % in area and move motors into the wrong exit band. Written down because
 * the two columns sit side by side and the wrong one is the easier to grab.
 *
 * AND THIS PARAGRAPH DID NOT PREVENT IT. The first transcription took the EX
 * number on all five rows where Loki's commercial cell is EMPTY, because it was
 * read from a flattened text dump in which an empty cell simply is not there.
 * See `LOKI_CASE_NOZZLE` below, which now carries both columns so the mistake
 * has nowhere to hide. A warning in a comment is not a mechanism.
 */

/**
 * Loki's published exit diameters, keyed by casing diameter in mm. Verbatim
 * from the Tech Info page, read 2026-09-13. A band runs `from` its nozzle
 * number `to` the next, inclusive; `Infinity` is their "and up".
 *
 * There is NO 98 mm or 114 mm band. Their 98 mm and 114 mm hardware sits under
 * "Historical Information Only — Not In Production", so the two 98 mm motors
 * thrustcurve.org still lists are a stated gap rather than an oversight.
 */
const LOKI_EXIT_BANDS = {
  38: [{ from: 10, to: 15, exitIn: 0.470 }, { from: 16, to: 18, exitIn: 0.630 },
    { from: 19, to: 24, exitIn: 0.780 }, { from: 25, to: Infinity, exitIn: 0.900 }],
  54: [{ from: 19, to: 23, exitIn: 0.850 }, { from: 24, to: 28, exitIn: 1.000 },
    { from: 29, to: Infinity, exitIn: 1.250 }],
  76: [{ from: 28, to: 39, exitIn: 1.255 }, { from: 40, to: 51, exitIn: 1.500 },
    { from: 52, to: Infinity, exitIn: 1.818 }],
};

/**
 * Loki's per-case nozzle columns, verbatim, keyed by the case designation
 * thrustcurve.org writes in `caseInfo`. Read cell by cell from the Tech Info
 * page's HTML (columns 7 and 8 of its one big table), 2026-09-13.
 *
 * BOTH COLUMNS ARE HERE, AND ONLY ONE IS USED. That is the whole point of the
 * shape.
 *
 * The first version of this constant was a flat `case -> number` map built from
 * a FLATTENED text dump of the page, and on every row where Loki's Commercial
 * cell is empty the flattening silently slid the Suggested EX number into its
 * place. FIVE of twenty keys were wrong that way — 76/4800 (#48), 98/5000
 * (#44), 98/7500 (#52), 98/10000 (#60) and 98/16000 (#80) are all EX numbers
 * sitting where a commercial one was claimed — and the comment above them said
 * "verbatim ... Commercial Nozzle throat column". No catalogued motor uses any
 * of those five cases, so nothing user-facing was ever wrong; a thrustcurve.org
 * refresh adding one 76/4800 motor would have published an EX throat as
 * commercial, in a field that buys thrust.
 *
 * Found 2026-09-13 by an adversarial re-check of this file's own claims, and it
 * is worth noticing WHAT it caught: the section header forty lines above warns
 * in capitals that the EX column is a different number and that "the wrong one
 * is the easier to grab". I wrote that warning and then grabbed the wrong one
 * five times. A warning is not a mechanism. THIS is the mechanism: a null
 * commercial cell is spelled out, the EX number sits beside it labelled, and
 * `lokiCommercialThroat()` is the only reader.
 *
 * `suggestedEx` is recorded rather than dropped precisely so nobody later
 * "fills in the gap" from the page and reintroduces the same error.
 */
const LOKI_CASE_NOZZLE = {
  // 29 mm has no commercial column at all — Loki list no 29 mm hardware.
  '38/120': { commercial: 10, suggestedEx: 11 },
  '38/240': { commercial: 16, suggestedEx: 16 },
  '38/480': { commercial: 19, suggestedEx: 22 },
  '38/740': { commercial: 22, suggestedEx: 28 },
  '38/1200': { commercial: 28, suggestedEx: 28 },
  '54/950': { commercial: 19, suggestedEx: 24 },
  '54/1200': { commercial: 24, suggestedEx: 29 },
  '54/1600': { commercial: 26, suggestedEx: 33 },
  '54/2000': { commercial: 29, suggestedEx: 36 },
  // The cell reads "#42 Single Use" — the number is stated, the qualifier is
  // Loki's own note that the 2800 case's nozzle is not reloadable.
  '54/2800': { commercial: 42, suggestedEx: 44 },
  // "Single Use" and nothing else: no number. L2050LW and M1378LR live here,
  // which is why they are a gap the owner is closing with calipers.
  '54/4000': { commercial: null, suggestedEx: null },
  '76/2400': { commercial: 28, suggestedEx: 32 },
  '76/3600': { commercial: 40, suggestedEx: 40 },
  '76/4800': { commercial: null, suggestedEx: 48 },
  '76/6000': { commercial: 52, suggestedEx: 52 },
  '76/8000': { commercial: 56, suggestedEx: 60 },
  '76/13000': { commercial: null, suggestedEx: 80 },
  // Everything below is under Loki's "Historical Information Only — Not In
  // Production" banner. 98/12500 is the one that matters and the one that has a
  // commercial number: the N3800-LW's own instruction sheet says #64 too, which
  // is a real corroboration across two documents. It still yields no EXIT,
  // because the exit-band table stops at 76 mm.
  '98/5000': { commercial: null, suggestedEx: 44 },
  '98/7500': { commercial: null, suggestedEx: 52 },
  '98/10000': { commercial: null, suggestedEx: 60 },
  '98/12500': { commercial: 64, suggestedEx: 76 },
  '98/16000': { commercial: null, suggestedEx: 80 },
  '114/6000': { commercial: null, suggestedEx: 48 },
  '114/9000': { commercial: null, suggestedEx: 60 },
  '114/12000': { commercial: null, suggestedEx: 64 },
  '114/22000': { commercial: null, suggestedEx: 90 },
};

/**
 * The COMMERCIAL throat for a case, or undefined. The only reader of the table
 * above, so the EX column cannot reach a shipped row by accident.
 */
const lokiCommercialThroat = (caseInfo) => {
  const cell = LOKI_CASE_NOZZLE[caseInfo];
  return cell && cell.commercial !== null ? cell.commercial : undefined;
};

/**
 * The 21 instruction sheets in `docs/Loki Data`, read 2026-09-13:
 * `[commonName, nozzle number, the throat the sheet PRINTS]`.
 *
 * The printed throat is kept so a reading can be checked against the paper; the
 * throat this file publishes is the exact n/64 that the number MEANS, because
 * that is Loki's definition and not a three-decimal rounding of it. The two are
 * checked against each other below.
 *
 * HOW THESE WERE READ, and why "the text of the PDF" is not the answer. Six of
 * the 76 mm sheets carry their table as an IMAGE with no text layer at all, and
 * on `76mm_L930_M1882_instructions.pdf` the text layer's READING ORDER pairs
 * each motor with the OTHER one's nozzle — L930 with #52, M1882 with #40.
 * Reading order is not layout. Every row here came from the WORD COORDINATES on
 * the page, or from the rendered image where there is no text, and each was
 * then checked against Loki's per-case column above and against the case length
 * the sheet prints beside it. `76mm Blue 8000 case.pdf` heads itself M-3464 and
 * labels its own table row M-3400; the headline is the motor, the row label is
 * Loki's typo, and the impulse (9395 N-sec) and case (40.875") settle it.
 */
const LOKI_SHEETS = [
  { file: '38mm Red.pdf', rows: [['G66', 10, 0.156], ['H90', 16, 0.250], ['I210', 19, 0.297], ['J320', 22, 0.344]] },
  { file: '38mm Spitfire.pdf', rows: [['G69', 10, 0.156], ['H100', 16, 0.250], ['I316', 19, 0.297], ['J396', 22, 0.344]] },
  { file: '38mm White.pdf', rows: [['G80', 10, 0.156], ['H144', 16, 0.250], ['I405', 19, 0.297], ['J528', 22, 0.344]] },
  { file: '38mm blue.pdf', rows: [['H160', 16, 0.250], ['I430', 19, 0.297], ['J712', 22, 0.344]] },
  { file: '38mm cocktail.pdf', rows: [['G70', 10, 0.156], ['H125', 16, 0.250], ['I377', 19, 0.297]] },
  { file: '38mm Blue 1200 case.pdf', rows: [['K1127', 28, 0.437]] },
  { file: '38mm Red Blue Cocktail 1200 case.pdf', rows: [['J1026', 28, 0.437]] },
  { file: '38mm Spitfire 1200 case.pdf', rows: [['J650', 28, 0.437]] },
  { file: '54mm White 1200.pdf', rows: [['J175', 24, 0.375], ['J525', 24, 0.375], ['J820', 24, 0.375]] },
  { file: '54mm Spitfire.pdf', rows: [['J350', 24, 0.375], ['K690', 29, 0.453], ['K830', 42, 0.656]] },
  { file: '54mm White 2000 case.pdf', rows: [['K250', 29, 0.453], ['K960', 29, 0.453]] },
  { file: '54mm_K350_L1400_instructions.pdf', rows: [['K350', 42, 0.656], ['L1400', 42, 0.656]] },
  { file: '76mm Red.pdf', rows: [['L480', 40, 0.625], ['M900', 52, 0.813]] },
  { file: '76mm Spitfire.pdf', rows: [['L780', 40, 0.625], ['M1200', 52, 0.813]] },
  { file: '76mm White.pdf', rows: [['L930', 40, 0.625], ['M1882', 52, 0.813]] },
  { file: '76mm Blue.pdf', rows: [['L1482', 40, 0.625], ['M2550', 52, 0.813]] },
  { file: '76mm_L930_M1882_instructions.pdf', rows: [['L930', 40, 0.625], ['M1882', 52, 0.813]] },
  { file: '76mm White M3k.pdf', rows: [['M3000', 56, 0.875]] },
  { file: '76mm Blue 8000 case.pdf', rows: [['M3464', 56, 0.875]] },
  { file: '76mm M1969 Spitfire.pdf', rows: [['M1969', 56, 0.875]] },
  { file: '98mm_N3800_instructions.pdf', rows: [['N3800', 64, 1.0]] },
];

/**
 * Loki's Reload Kits list, https://www.lokiresearch.com/secure/store.asp?groupid=831200410431019
 * ("Updated on 11/17/2026", read 2026-12-07). These entries state a nozzle
 * number or identify a single-use nozzle for a kit whose case has a default.
 */
const LOKI_RELOAD_LIST = [
  { commonName: 'I110', nozzleNo: 16, quote: '**Requires #16 Nozzle.' },
  { commonName: 'J474', nozzleNo: 28, quote: '**Requires a #28 nozzle.' },
  { commonName: 'I426', nozzleNo: 22, quote: '**Requires a #22 Nozzle,' },
  { commonName: 'K627', nozzleNo: 25, quote: 'Requires a #25 nozzle.' },
  {
    commonName: 'L1040', singleUseNozzle: true, nozzleDetail: 'with a 2-turn internal retaining ring',
    quote: 'L-1040 Loki Red BATES with extended tracking smoke and single use nozzle. Requires 54mm extended bulkhead and 2-turn internal retaining ring.',
  },
];

const LOKI_RELOAD_LIST_SOURCE = 'lokiresearch.com Reload Kits list (updated 11/17/2026)';
const LOKI_RELOAD_LIST_READ_ON = '2026-12-07';
const LOKI_TECH_INFO = 'lokiresearch.com Tech Info (published nozzle exit diameter table)';
const LOKI_TECH_INFO_READ_ON = '2026-09-13';
const LOKI_SHEETS_READ_ON = '2026-09-13';

// Source bytes for the existing sheet readings, measured 2026-11-08.
// A replacement requires reviewing the sheet and its transcription together.
const LOKI_SHEET_HASHES = {
  "38mm Red.pdf": "4e41f22ff4b4ce33c380c0d096bf0e278a6e14ae714e0ddce5e0afb9fc01d74d",
  "38mm Spitfire.pdf": "6e4391623681f5f6aa0d33477c9751cbe3f0fc94dec7bd2dd31203858453318e",
  "38mm White.pdf": "a04d64149876b6ca2086916f5e8f12737ad65289f587d130ea8984a2fbacceab",
  "38mm blue.pdf": "21a28af05f36d7c01f196e2649de0735071af57dba0115cb20b18175f498448f",
  "38mm cocktail.pdf": "3d658c258c575176ad94dcf644b00f2cef3bad8822fd84c55204900168f07f95",
  "38mm Blue 1200 case.pdf": "2819b9ad746e9a0a70fefe5860d40912754f4c1dcd6d92890248707825412ff2",
  "38mm Red Blue Cocktail 1200 case.pdf": "bfa0287c1dff989c228e9e1ed2cadc859f84181ab1cbbbae8c024e82c0ada0e3",
  "38mm Spitfire 1200 case.pdf": "ce241c1cd7321b7e4a1386f72a456c20f4bbe807f6feccd9690747bafeea8cd6",
  "54mm White 1200.pdf": "b7df5bf326676300433ba644d4d06c35092223fe408246ed19b17a685e04d643",
  "54mm Spitfire.pdf": "19bba4afd5e4d07b87efea63faf3c4cb967ee3aa49139c7caedf15fbc1b3131b",
  "54mm White 2000 case.pdf": "45bbfde69fd051795dbfbd5133ee5c584d9b4bc3ef7e90ed639efbbf6358b69a",
  "54mm_K350_L1400_instructions.pdf": "9e655ca1927343a1bff6339f27b5dbb8fe0e740790d0c4da0cb0257578fa7edb",
  "76mm Red.pdf": "cc3025f76e12f66e1230cceb553c75b96045c2bc9f63da1b827032408c67fe79",
  "76mm Spitfire.pdf": "95f5ae5f94baf0304e3a0eb77db61cd50284f09f80c91e41c54b294f7e03d17d",
  "76mm White.pdf": "73e5279c65815e3b0b3ebda178a6596b26e72f7627a3728284e938303291fff8",
  "76mm Blue.pdf": "36d4928e0e43a4685a1d82fcfb00ec32ef5f84d33924c40a022fd1b6178e8e73",
  "76mm_L930_M1882_instructions.pdf": "399294298b89430822d4b2ca6393f01def7c68de3e59e3c36772badc1cc71aa8",
  "76mm White M3k.pdf": "e06857876708af170e7caf8858311bb69089997436b9431883241ca333970fd0",
  "76mm Blue 8000 case.pdf": "917441fe49a31dc488224ad64b5045956fff0067a97f3214e594e411aebdd373",
  "76mm M1969 Spitfire.pdf": "e5dd92364551ee3e464ff39ec8f883ede9c5ad366f465294110a90e13cf61549",
  "98mm_N3800_instructions.pdf": "27e95a2fa93ab87048c92104823abf40d534fdf2344954de04f2bb775ab2feef"
};

export function verifyLokiSources(source, sheets = LOKI_SHEETS, hashes = LOKI_SHEET_HASHES) {
  for (const { file } of sheets) {
    let bytes;
    try { bytes = readFileSync(join(source, file)); } catch {
      throw new BuildRefused([`Loki transcription source missing: ${file} in ${resolve(source)}. Check --loki or LOKI_DATA, then restore or review the sheet.`]);
    }
    if (!Object.hasOwn(hashes, file) || createHash('sha256').update(bytes).digest('hex') !== hashes[file]) {
      throw new BuildRefused([`Loki transcription source changed or unrecorded: ${file}. Review the sheet, transcription and hash together.`]);
    }
  }
}

/**
 * LOKI WILL MACHINE A 76 MM EXIT WIDER THAN THE ONE IN THE TABLE, and say so on
 * the same page (2026-09-13, Eric's ruling (b) on `issues-2026-09-13b.md`):
 *
 *   "76mm nozzle exits up to 2.0" are available upon request for an additional
 *    machining fee, however this removes more graphite material, thus weakening
 *    the part and making it more vulnerable to cracking."
 *
 * So the 76 mm figure this file publishes is the STANDARD one, and a flyer who
 * asked for a custom exit has a different nozzle in the case. 2.0 in against
 * 1.818 in is **21 % more AREA**, and on `Mach 3.rkt` the whole pressure-thrust
 * term was worth +5.54 % of apogee — so the difference is not decoration.
 *
 * WHY IT IS DATA AND NOT UI COPY. It is a fact Loki publish, with a citation,
 * about specific hardware. Spelling "Loki AND 76 mm" into a React component
 * would put a manufacturer's data in the one place nothing checks it; here it
 * rides with the row, the panel renders whatever it finds, and the day another
 * casing or another maker offers the same thing it is one line in this file.
 *
 * ONLY 76 mm: Loki's note names no other size, and 38/54 mm flyers seeing a
 * caution about an option they cannot buy is exactly the noise Eric's ruling
 * on the absence-line was about. His reasoning for showing it at all: "since
 * these are custom built nozzles, the user will definitely know they are using
 * a non-standard exit diameter and will know to update that field. The average
 * user may not even know what the exit diameter is or why it should be changed."
 */
const LOKI_CUSTOM_EXIT_CASING_MM = 76;
const LOKI_CUSTOM_EXIT_MAX_IN = 2.0;

/** The exit Loki mould for this nozzle number in this casing, or undefined. */
const lokiBand = (casingMm, nozzleNo) => (LOKI_EXIT_BANDS[casingMm] ?? [])
  .find((b) => nozzleNo >= b.from && nozzleNo <= b.to);

/** Which band a number landed in, spelled out for the provenance line. */
function lokiBandLabel(casingMm, nozzleNo) {
  const b = lokiBand(casingMm, nozzleNo);
  if (!b) return undefined;
  const range = b.to === Infinity ? `#${b.from} and up` : `#${b.from} thru #${b.to}`;
  return `${casingMm} mm, ${range} = ${b.exitIn.toFixed(3)} in`;
}

/**
 * The Loki rows, from Loki's own tables: each motor in `loki` (the
 * catalogue's Loki motors) takes the nozzle named by its instruction sheet,
 * the reload list, or the case column, in that order, and the exit from its
 * band. Throws BuildRefused on an invalid join or conflicting sheet readings.
 */
export function lokiMotorRows(loki, sheets = LOKI_SHEETS, reloadList = LOKI_RELOAD_LIST) {
  // `commonName` is the join key: it is what Loki's sheets print once the hyphen
  // is dropped ("J-525" -> "J525"), and it is unique across all 60 Loki rows in
  // the bundled catalogue. The designation is not usable — the catalogue appends
  // the propellant ("J525-LW", "HP-G69-SF") and the sheets never do.
  const lokiByCommon = new Map();
  for (const m of loki) {
    if (lokiByCommon.has(m.commonName)) {
      throw new Error(`Loki commonName ${m.commonName} is not unique in the catalogue — the join key has to change.`);
    }
    lokiByCommon.set(m.commonName, m);
  }

  // Sheet readings per motor. A motor printed on two sheets — L930 and M1882 are,
  // on the 2005 instruction sheet and again on the 2013 reload-kit sheet — keeps
  // both files as provenance and has to agree with itself.
  const lokiFromSheet = new Map();
  const lokiSheetProblems = [];
  for (const { file, rows: sheetRows } of sheets) {
    for (const [common, nozzleNo, printedThroatIn] of sheetRows) {
      // The number IS the throat in 64ths — Loki's own definition — so the
      // printed decimal is a rounding of it, and a disagreement wider than that
      // rounding means one of the two was misread.
      if (Math.abs(nozzleNo / 64 - printedThroatIn) > 0.001) {
        lokiSheetProblems.push(`${file} ${common}: #${nozzleNo} is ${(nozzleNo / 64).toFixed(4)} in, sheet prints ${printedThroatIn}`);
      }
      const prev = lokiFromSheet.get(common);
      if (prev && prev.nozzleNo !== nozzleNo) {
        lokiSheetProblems.push(`${common}: ${prev.files.join(', ')} say #${prev.nozzleNo}, ${file} says #${nozzleNo}`);
      }
      if (prev) prev.files.push(file);
      else lokiFromSheet.set(common, { nozzleNo, printedThroatIn, files: [file] });
    }
  }
  for (const common of lokiFromSheet.keys()) {
    if (!lokiByCommon.has(common)) {
      lokiSheetProblems.push(`${common}: read off a sheet, but the catalogue has no Loki motor by that name`);
    }
  }

  // THE CROSS-CHECK, run rather than asserted: every sheet reading against Loki's
  // own per-case commercial throat column, wherever both exist.
  const lokiSheetVsTable = [...lokiFromSheet]
    .map(([common, read]) => {
      const m = lokiByCommon.get(common);
      const stated = m?.caseInfo ? lokiCommercialThroat(m.caseInfo) : undefined;
      return stated === undefined ? null : {
        commonName: common,
        caseInfo: m.caseInfo,
        sheetNozzleNo: read.nozzleNo,
        caseTableNozzleNo: stated,
        agrees: stated === read.nozzleNo,
        sheets: read.files,
      };
    })
    .filter((x) => x !== null)
    .sort((a, b) => a.commonName.localeCompare(b.commonName, 'en'));

  const lokiFromReloadList = new Map();
  const reloadListProblems = [];
  for (const entry of reloadList) {
    const { commonName, nozzleNo } = entry;
    if (lokiFromReloadList.has(commonName)) {
      reloadListProblems.push(`${commonName}: on the reload list twice`);
    }
    const validNumber = Number.isInteger(nozzleNo) && nozzleNo > 0;
    if (nozzleNo !== undefined && !validNumber) {
      reloadListProblems.push(`${commonName}: nozzle number ${JSON.stringify(nozzleNo)} is not a positive whole number`);
    }
    if (nozzleNo === undefined && entry.singleUseNozzle !== true) {
      reloadListProblems.push(`${commonName}: the entry names no nozzle number and no single-use nozzle`);
    }
    if (nozzleNo !== undefined && entry.singleUseNozzle === true) {
      reloadListProblems.push(`${commonName}: the entry names both a nozzle number and a single-use nozzle`);
    }
    if (!lokiByCommon.has(commonName)) {
      reloadListProblems.push(`${commonName}: named on the reload list, but the catalogue has no Loki motor by that name`);
    }
    const sheet = lokiFromSheet.get(commonName);
    if (sheet && nozzleNo !== undefined && sheet.nozzleNo !== nozzleNo) {
      reloadListProblems.push(`${commonName}: sheet #${sheet.nozzleNo}, reload list #${nozzleNo}`);
    }
    lokiFromReloadList.set(commonName, entry);
  }
  if (reloadListProblems.length > 0) {
    throw new BuildRefused(['Loki reload list readings do not hold together:', ...reloadListProblems.map((p) => `  ${p}`)]);
  }

  // How many reload-list motors (with no sheet) Loki moved off their case-table nozzle:
  // quoted in the case-table note, so it is counted, never typed.
  const overturnedByReloadList = loki.filter((m) => {
    const listedNo = lokiFromReloadList.get(m.commonName)?.nozzleNo;
    const tableNo = m.caseInfo ? lokiCommercialThroat(m.caseInfo) : undefined;
    return !lokiFromSheet.has(m.commonName) && listedNo !== undefined && tableNo !== undefined && listedNo !== tableNo;
  }).length;
  const countWords = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  const overturnedText = `${countWords[overturnedByReloadList] ?? overturnedByReloadList} other motor${overturnedByReloadList === 1 ? '' : 's'}`;
  const lokiRows = [];
  for (const m of loki) {
    const read = lokiFromSheet.get(m.commonName);
    const listed = lokiFromReloadList.get(m.commonName);
    const fromTable = m.caseInfo ? lokiCommercialThroat(m.caseInfo) : undefined;
    const nozzleNo = read?.nozzleNo ?? listed?.nozzleNo ?? fromTable;
    // No nozzle number from any of the three sources: no
    // row, and the motor is named in `uncovered` instead — the same treatment as
    // an AeroTech motor whose reload kit has no assembly drawing.
    if (nozzleNo === undefined) continue;

    const throatIn = Math.round((nozzleNo / 64) * 1e4) / 1e4;
    const exitIn = lokiBand(m.diameter, nozzleNo)?.exitIn;
    const fromSheet = read !== undefined;
    const fromReloadList = !fromSheet && listed?.nozzleNo !== undefined;
    const hasMotorSpecificNozzle = fromSheet || fromReloadList;
    let confidenceNote;
    if (exitIn === undefined) {
      confidenceNote = `Loki publish no exit-diameter band for ${m.diameter} mm — their ${m.diameter} mm `
        + 'hardware is listed as "Historical Information Only — Not In Production" and the exit table '
        + `stops at 76 mm. The throat is known (#${nozzleNo}); the exit is not.`;
    } else if (listed?.singleUseNozzle) {
      confidenceNote = `Loki's reload list says this kit uses a single-use nozzle${listed.nozzleDetail ? ` ${listed.nozzleDetail}` : ''}. `
        + `The ${exitIn} in exit is from Loki's exit-diameter table for their standard nozzles and may not describe that one; Loki publish no exit for it.`;
    } else if (!hasMotorSpecificNozzle) {
      confidenceNote = `Loki's case table gives nozzle #${nozzleNo} for the ${m.caseInfo} case. `
        + 'The figure is unconfirmed for this motor. '
        + (overturnedByReloadList > 0
          ? `Loki's Reload Kits list gives different nozzle numbers for ${overturnedText} that had used the case table. `
          : '')
        + 'Check the nozzle in your kit.';
    }

    const row = {
      motorId: m.motorId,
      manufacturer: 'Loki',
      designation: m.designation,
      catalogDesignation: m.designation,
      commonName: m.commonName,
      caseFamily: m.caseInfo ?? 'no case stated',
      casingDiameterMm: m.diameter,
      // Loki publish no nozzle part numbers; the ENGRAVED NUMBER is the part's
      // identity, and checking it is what the instruction sheet tells a flyer to
      // do before every flight. So that is what this field carries.
      nozzlePartNo: `#${nozzleNo}`,
      ...(exitIn !== undefined ? { exitDiameterM: round6(inToM(exitIn)), exitDiameterIn: exitIn } : {}),
      throatDiameterM: round6(inToM(throatIn)),
      throatDiameterIn: throatIn,
      exitSource: exitIn === undefined ? 'none' : fromSheet ? 'loki-sheet' : fromReloadList ? 'loki-reload-list' : 'loki-case-table',
      exitConfidence: exitIn === undefined ? 'none' : listed?.singleUseNozzle ? 'low' : hasMotorSpecificNozzle ? 'high' : 'medium',
      ...(confidenceNote ? { confidenceNote } : {}),
      // Loki's own published note about custom exits, on the rows it applies to.
      // Only where an exit was actually published: a row with no figure has
      // nothing for the note to qualify. The note states facts only: it ships
      // in the API's GET /nozzles and the curated catalogue, read by apps with no
      // exit field (the Motor Dashboard, 7 December 2026), so what to DO about it
      // is the app's own copy beside its exit field (NozzleField.tsx).
      ...(exitIn !== undefined && m.diameter === LOKI_CUSTOM_EXIT_CASING_MM
        ? {
          customExitNote: `Loki will machine a 76 mm exit out to ${LOKI_CUSTOM_EXIT_MAX_IN.toFixed(1)} in on request `
            + `(their own note, for a machining fee). Their standard exit for this motor is ${exitIn} in; `
            + `${LOKI_CUSTOM_EXIT_MAX_IN.toFixed(1)} in is `
            + `${Math.round(((LOKI_CUSTOM_EXIT_MAX_IN / exitIn) ** 2 - 1) * 100)} % more exit area.`,
        }
        : {}),
      provenance: {
        lomDescription: fromSheet
          ? `Nozzle Size #${nozzleNo} ${read.printedThroatIn.toFixed(3)}" (instruction sheet table)`
          : fromReloadList
            ? `${LOKI_RELOAD_LIST_SOURCE}: "${listed.quote}"`
            : `Commercial Nozzle throat #${nozzleNo} for the ${m.caseInfo} case (Tech Info table)`,
        matchedVia: m.commonName,
        ...(exitIn !== undefined
          ? { exitFrom: `${LOKI_TECH_INFO}: ${lokiBandLabel(m.diameter, nozzleNo)}` }
          : {}),
        assemblyDrawings: [
          ...(read?.files.map((f) => `Loki instruction sheet "${f}" (docs/Loki Data)`) ?? []),
          ...(fromReloadList ? [LOKI_RELOAD_LIST_SOURCE] : []),
          LOKI_TECH_INFO,
          // A single-use entry names no nozzle or exit: the figure is the Tech Info
          // table's, which the UI shows first; the list is why it is low confidence.
          ...(!fromReloadList && listed?.singleUseNozzle ? [LOKI_RELOAD_LIST_SOURCE] : []),
        ],
      },
    };
    const reloadListContributes = fromReloadList || listed?.singleUseNozzle
      || (exitIn !== undefined && !hasMotorSpecificNozzle && overturnedByReloadList > 0);
    const dates = [{ source: 'Loki Tech Info', date: LOKI_TECH_INFO_READ_ON }];
    if (fromSheet) dates.push({ source: `Loki instruction sheets (${read.files.join(', ')})`, date: LOKI_SHEETS_READ_ON });
    if (reloadListContributes) dates.push({ source: 'Loki Reload Kits list', date: LOKI_RELOAD_LIST_READ_ON });
    motorSourceDates.set(row, dates);
    lokiRows.push(row);
  }

  // A misread sheet is a wrong exit AREA on a live motor, so it stops the build
  // rather than shipping. The two checks it covers — the engraved number against
  // the throat the same cell prints, and a motor that appears on two sheets
  // against itself — are the only two places the transcription above can be
  // checked without the paper.
  if (lokiSheetProblems.length > 0) {
    throw new BuildRefused([
      'Loki sheet readings do not hold together:',
      ...lokiSheetProblems.map((p) => `  ${p}`),
    ]);
  }
  const lokiDisagree = lokiSheetVsTable.filter((x) => !x.agrees);
  if (lokiDisagree.length > 0) {
    throw new BuildRefused([
      'A Loki instruction sheet disagrees with Loki\'s own commercial-throat column:',
      ...lokiDisagree.map((d) => `  ${d.commonName} (${d.caseInfo}): sheet #${d.sheetNozzleNo}, table #${d.caseTableNozzleNo}`),
    ]);
  }
  return { lokiRows, lokiFromSheet, lokiSheetVsTable };
}

const TMT_FOLDER = 'Tripoli Motor Testing 1999-2000';
const TMT_READ_ON = '2026-12-31';
export const TMT_HASHES = {
  'TMT99AECerts2NAR.xls': '865de41a212e530c3de3465e1524104f6200aaea9bdc7cdcb3c7b88b8e3021f3',
  'CT_20Jun2000.xls': 'a403bf4217fe0461da04c01481d0e5c2a5b25a554d68e11308010b9c762b8138',
  'RW_2000.xls': 'f991454b4290fb096cd106e3560c9edfd5b1c9395854cff191c8ef274eafbf83',
};

// These tests postdate Excel's fictitious 1900-02-29.
const tmtTestDate = serial => new Date(Date.UTC(1899, 11, 30 + serial)).toISOString().slice(0, 10);

// 2JET/3JET name nitrous injection ports in AeroTech's forward closure, with
// one nozzle each. The sheets list several nozzles as "1(.229) | 2(.160)".
// RATT H70H is excluded: 177.4 N s and 108 g on the sheet, versus 207.5 N s
// and 145 g in the catalogue. I65W and H125W match by name and size despite
// the impulse differences and I65W's propellant mass difference.
// The four 2001 TRIPOLI_CESARONI throats remain comparison only by the owner's
// 2026-10-02 ruling. The three Cesaroni motors below are different retired
// records with stated exits. These sheets fill gaps only for retired motors.
const tmtSheets = [
  { file: 'TMT99AECerts2NAR.xls', sheet: 'Certified AeroTech 11-99', manufacturer: 'AeroTech', year: 1999, rows: [
    // Spreadsheet row, sheet designation, catalogue ID and designation,
    // casing mm, throat in, exit in, impulse N s, propellant g, test date serial.
    [4, 'H55W-SML', '5f4294d20002310000000076', 'H55W', 29, 0.169, 0.330, 162.3, 99.7, 36078],
    [14, 'I65W-Plug', '5f4294d2000231000000009d', 'I65W', 54, 0.265, 0.500, 665.2, 410.0, 35714,
      'The sheet lists 665.2 N·s and 410 g of propellant. The catalogue has 630.5 N·s and 369.7 g.'],
    [15, 'I132W-ML', '5f4294d200023100000000a7', 'I132W', 38, 0.375, 0.563, 610.7, 376.4, 35904],
    [26, 'J145H-2J', '5f4294d200023100000000e7', 'J145H_2JET_STD', 54, 0.300, 0.800, 825.7, 409.5, 36456],
    [28, 'J350W-SML', '5f4294d2000231000000010e', 'J350W-OLD', 38, 0.292, 0.689, 697.4, 381.1, 35995],
    [35, 'K485HW-3J', '5f4294d20002310000000142', 'K485H-3JET', 54, 0.562, 1.125, 1686.8, 923.4, 36415],
  ] },
  { file: 'TMT99AECerts2NAR.xls', sheet: 'In Process 11-99', manufacturer: 'AeroTech', year: 1999, rows: [
    [11, 'H45W-10/15', '5f4294d20002310000000073', 'H45W', 38, 0.228, 0.369, 289.3, 197.4, 35946],
    [12, 'H70W-6/10/14', '5f4294d20002310000000079', 'H70W', 29, 0.202, 0.444, 214.8, 126, 35994],
    [15, 'H125W-SML', '5f4294d20002310000000082', 'H125W', 29, 0.265, 0.45, 321.8, 185.7, 35714,
      'The sheet lists 321.8 N·s. The catalogue has 299.4 N·s.'],
  ] },
  { file: 'CT_20Jun2000.xls', sheet: 'Data To Cert List', manufacturer: 'Cesaroni', year: 2000, rows: [
    [7, '540I240-15A', '5f4294d200023100000000c0', 'I240', 38, 0.323, 0.743, 555.8, 279.0, 36694],
    [8, '670J300-15A', '5f4294d20002310000000105', 'J300', 38, 0.368, 0.750, 693.8, 345.4, 36695],
    [9, '800J360-15A', '5f4294d20002310000000112', 'J360', 38, 0.397, 0.750, 825.7, 413.1, 36695],
  ] },
  { file: 'RW_2000.xls', sheet: 'Data To Cert List', manufacturer: 'RATT', year: 2000, rows: [
    [5, 'I80H', '5f4294d2000231000000009f', 'I80', 29, 0.265, 0.55, 367.9, 221.8, 36680],
    [6, 'I90LH', '5f4294d200023100000000a1', 'I90L', 29, 0.265, 0.55, 485.2, 289.3, 36680],
    [7, 'K240H', '5f4294d20002310000000130', 'K240H', 64, 0.46, 1.0, 1844.7, 1291.956, 36680],
  ] },
];

export const TMT_READINGS = tmtSheets.flatMap(({ file, sheet, manufacturer, year, rows }) => rows.map(
  ([row, sheetDesignation, motorId, designation, casingDiameterMm, throatIn, exitIn, impulseNs, propellantG, serial, discrepancy]) =>
    ({ file, sheet, manufacturer, year, row, sheetDesignation, motorId, designation, casingDiameterMm, throatIn, exitIn,
      impulseNs, propellantG, testDate: tmtTestDate(serial), discrepancy }),
));

export function verifyTmtSources(source, readings = TMT_READINGS, hashes = TMT_HASHES) {
  for (const file of new Set(readings.map(row => row.file))) {
    const path = join(source, file);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      throw new BuildRefused([`Tripoli transcription source missing: ${path}. Check --tmt or restore the workbook.`]);
    }
    if (createHash('sha256').update(readFileSync(path)).digest('hex') !== hashes[file]) {
      throw new BuildRefused([`Tripoli transcription source changed or unrecorded: ${file}. Review the workbook, transcription and hash together.`]);
    }
  }
}

function tmtMotorRows(readings, byMotorId, existingRows) {
  const existingIds = new Set(existingRows.map(row => row.motorId));
  const seen = new Set();
  return readings.map(reading => {
    const { motorId, designation, manufacturer, casingDiameterMm, throatIn, exitIn, year, discrepancy } = reading;
    const refuse = reason => { throw new BuildRefused([`${reading.file}, ${reading.sheet}, row ${reading.row} (${manufacturer} ${designation}): ${reason}.`]); };
    const motor = byMotorId.get(motorId);
    if (!motor) refuse(`unknown motorId ${motorId}`);
    if (motor.manufacturerAbbrev !== manufacturer) refuse(`catalogue manufacturer is ${motor.manufacturerAbbrev}`);
    if (motor.designation !== designation) refuse(`catalogue designation is ${motor.designation}`);
    if (motor.availability !== 'OOP') refuse('catalogue motor is not out of production');
    if (existingIds.has(motorId)) refuse('motor already has a nozzle row');
    if (seen.has(motorId)) refuse('duplicate Tripoli transcription');
    if (motor.diameter !== casingDiameterMm) refuse(`catalogue casing is ${motor.diameter} mm, workbook casing is ${casingDiameterMm} mm`);
    const throatDiameterM = round6(inToM(throatIn));
    const exitDiameterM = round6(inToM(exitIn));
    if (![throatIn, exitIn].every(Number.isFinite) || throatDiameterM <= 0 || exitIn < throatIn
      || exitDiameterM * 1000 > casingDiameterMm) refuse('unusable nozzle dimensions');
    seen.add(motorId);
    const exitFrom = `Tripoli Motor Testing's ${year} certification data, kept by Sue McMurray`;
    const row = {
      motorId, manufacturer, designation, catalogDesignation: designation, commonName: motor.commonName,
      caseFamily: motor.caseInfo ?? 'no case stated', casingDiameterMm,
      exitDiameterM, exitDiameterIn: exitIn, throatDiameterM, throatDiameterIn: throatIn,
      exitSource: 'tripoli-sheet',
      exitConfidence: 'medium',
      // The source line and `source` credit Tripoli and Sue McMurray; this says what kind of figure it is.
      confidenceNote: `This figure comes from a certification test sheet, not from the maker.${discrepancy ? ` ${discrepancy}` : ''}`,
      provenance: { exitFrom },
    };
    motorSourceDates.set(row, [{ source: exitFrom, date: TMT_READ_ON }]);
    return row;
  });
}

/**
 * THE COMPOSITION: the extractor's output and the motor catalogue in,
 * nozzles.json's document out, with what the run report prints beside it.
 * Nothing here reads or writes a file. Tests can supply source tables for
 * a small synthetic set.
 * Throws BuildRefused where the build would otherwise write a file it cannot
 * vouch for.
 */
export function buildNozzleDb({
  raw, motorsDb,
  lokiSheets = LOKI_SHEETS, lokiReloadList = LOKI_RELOAD_LIST, observations = DMS_SHEET_OBSERVATIONS, measured = MEASURED_NOZZLES,
  sheetJoins = SHEET_CATALOGUE_JOINS, instructionRows = INSTRUCTION_SHEET_NOZZLES, storePages = STORE_PAGES_READ_LIVE,
  sheetExits = SHEET_DRAWN_EXITS,
  tmtReadings = [],
}) {
  requireSourceDate('AeroTech RCS download', RCS_DOWNLOAD_DATE);
  requireSourceDate('Loki Tech Info', LOKI_TECH_INFO_READ_ON);
  requireSourceDate('Loki instruction sheets', LOKI_SHEETS_READ_ON);
  requireSourceDate('Loki Reload Kits list', LOKI_RELOAD_LIST_READ_ON);
  const AEROTECH = motorsDb.motors.filter((m) => m.manufacturerAbbrev === 'AeroTech');
  const byMotorId = new Map(motorsDb.motors.map((m) => [m.motorId, m]));
  // The checked instruction-sheet lines join the drawings as assemblies of their
  // own family. Every count of DRAWINGS below still reads `raw`, the extractor's.
  const instructionAssemblies = instructionSheetAssemblies(raw, instructionRows);
  const read = { ...raw, assemblies: [...raw.assemblies, ...instructionAssemblies] };
  const { parts, perDrawing, rows, unresolved, unmatched, contradicted } = aerotechDrawingRows(read, AEROTECH, { sheetJoins, storePages, sheetExits });
  /**
   * EVERY DMS ROW IS OF A SINGLE-USE MOTOR, asserted rather than assumed.
   *
   * "DMS Motor Designs" is AeroTech's single-use line, so a row built from one of
   * those sheets that lands on a RELOADABLE catalogue motor is a mis-join — and
   * the catalogue has both forms of several motors (H550ST the RMS-38/360 reload
   * against HP-H550ST the DMS), so this is a live way to get it wrong rather than
   * a theoretical one. All 40 matched DMS rows satisfy it today.
   *
   * This is also the reason the app's own `findDbMotor` legitimately disagrees on
   * one of them: it has no notion of which document family a row came from, so
   * given "H550ST-14A" it returns the reload. `nozzle-db.test.mjs` documents that
   * narrowly instead of failing on it — see its join section.
   */
  const dmsMisjoined = rows
    .filter((m) => m.docFamily === 'dms' && m.motorId)
    .filter((m) => byMotorId.get(m.motorId)?.type !== 'SU')
    .map((m) => `${m.designation} -> ${m.catalogDesignation} (type ${byMotorId.get(m.motorId)?.type})`);
  if (dmsMisjoined.length > 0) {
    throw new BuildRefused([
      'A DMS single-use drawing matched a motor the catalogue does not call single-use:',
      ...dmsMisjoined.map((d) => `  ${d}`),
    ]);
  }

  // Check the source rows before grouping, including sheets that would only
  // appear as alternatives.
  const LOKI = motorsDb.motors.filter((m) => m.manufacturerAbbrev === 'Loki');
  const { lokiRows, lokiFromSheet, lokiSheetVsTable } = lokiMotorRows(LOKI, lokiSheets, lokiReloadList);
  const publishedRows = [...oneRowPerMotor(rows, read.assemblies), ...lokiRows];

  // These observations describe the published documents. Check the published rows
  // before a source-matched measurement can replace one of them.
  const observationProblems = [];
  for (const ob of observations) {
    for (const des of ob.motors) {
      const row = publishedRows.find((m) => m.designation === des);
      if (!row) { observationProblems.push(`${des}: named in DMS_SHEET_OBSERVATIONS but has no row`); continue; }
      const actual = ob.field === 'exit' ? (row.exitDiameterIn ?? null)
        : ob.field === 'throat' ? (row.throatDiameterIn ?? null)
          : ob.field === 'exitSource' ? row.exitSource : undefined;
      if (actual === undefined) { observationProblems.push(`${des}: unknown observation field "${ob.field}"`); continue; }
      if (actual !== ob.published) {
        observationProblems.push(`${des}: the observation says this file publishes ${JSON.stringify(ob.published)} `
          + `for ${ob.field}, but it publishes ${JSON.stringify(actual)}`);
      }
      // CHECK THE OTHER HALF TOO (2026-09-14, from review). Only `published` was compared, and
      // every one of these observations is a claim about TWO numbers: what the drawing says
      // (`onSheet`) and what we publish (`published`). The entry that had to be withdrawn was
      // wrong in its `published` half, so the check written in response covers exactly the
      // failure that had already happened and nothing else — and for K76WN-P and I40N-P the
      // assertion reduces to `null === null`, which passes even if the observation were attached
      // to a completely different part. `onSheet` is the half a mistyped verification input
      // corrupts, which is precisely how the withdrawn entry got here.
      if (ob.onSheet !== undefined) {
        if (typeof ob.onSheet !== 'number' || !Number.isFinite(ob.onSheet) || ob.onSheet <= 0) {
          observationProblems.push(`${des}: onSheet is ${JSON.stringify(ob.onSheet)}, which is not a dimension`);
        } else if (ob.published !== null && Math.abs(ob.onSheet - ob.published) < 1e-9) {
          // If the two agree there is no observation to make: these entries exist only to
          // record a difference between the drawing and the file.
          observationProblems.push(`${des}: onSheet and published are the same number `
            + `(${ob.onSheet}), so there is nothing for this observation to observe`);
        }
      }
      // An observation must name the part it is about, so it cannot silently survive the row
      // being re-keyed to a different nozzle.
      if (ob.partNo !== undefined && row.nozzlePartNo !== ob.partNo) {
        observationProblems.push(`${des}: the observation is about part ${ob.partNo}, but this row's `
          + `nozzle is ${JSON.stringify(row.nozzlePartNo)}`);
      }
    }
  }
  if (observationProblems.length > 0) {
    throw new BuildRefused([
      'DMS_SHEET_OBSERVATIONS does not describe the rows this build produced:',
      ...observationProblems.map((o) => `  ${o}`),
    ]);
  }

  /**
   * MEASURED NOZZLES, MERGED — and until 2026-09-13 they were not.
   *
   * `MEASURED_NOZZLES` was written on 2026-09-08 as the documented landing place
   * for a nozzle nobody publishes, and `gaps.Loki` told the owner to put his
   * caliper readings there. It was emitted as `measured` in the JSON and NEVER
   * MERGED INTO `motors`, so a row put there would have reached the file and not
   * the app: `nozzleDb.ts` reads `motors` and nothing else. The escape hatch was
   * a hole. Found 2026-09-13, the day before Eric measures the two 54/4000
   * one-time-use nozzles (L2050LW, M1378LR) that are the last closeable Loki gap.
   *
   * The merge and its rules (replacement of a published row requires opt-in;
   * provenance is mandatory; it binds by catalogue id, its maker and name checked,
   * since 2026-10-01) are `mergeMeasured` in nozzle-db-helpers.mjs, where
   * nozzle-db.test.mjs runs it on a synthetic entry — so the path is exercised
   * before the first real measurement lands rather than on the day it does.
   * (Today no measured entry collides with anything.)
   */
  const { rows: measuredRows, problems: measuredProblems } = mergeMeasured(measured, motorsDb.motors, publishedRows);
  if (measuredProblems.length > 0) {
    throw new BuildRefused([
      'MEASURED_NOZZLES cannot be merged:',
      ...measuredProblems.map((p) => `  ${p}`),
    ]);
  }
  const measuredIds = new Set(measuredRows.map((m) => m.motorId));
  const existingRows = [...publishedRows.filter((m) => !measuredIds.has(m.motorId)), ...measuredRows];
  const tmtRows = tmtMotorRows(tmtReadings, byMotorId, existingRows);
  const motorRows = [...existingRows, ...tmtRows];
  motorRows.sort((a, b) => a.manufacturer.localeCompare(b.manufacturer, 'en')
    || a.designation.localeCompare(b.designation, 'en')
    || a.caseFamily.localeCompare(b.caseFamily, 'en'));

  // List the motors each no-exit part affects from the final rows.
  const affectedByPart = new Map();
  for (const m of motorRows) {
    if (!m.nozzlePartNo) continue;
    if (!affectedByPart.has(m.nozzlePartNo)) affectedByPart.set(m.nozzlePartNo, []);
    affectedByPart.get(m.nozzlePartNo).push(m.designation);
  }
  for (const list of affectedByPart.values()) list.sort();
  const noExitAffects = (partNo) => affectedByPart.get(partNo) ?? [];

  const partRows = [...parts.values()]
    .map((p) => {
      const affects = noExitAffects(p.partNo);
      return {
        ...p,
        ...(p.exitDiameterIn !== undefined ? { exitDiameterM: round6(inToM(p.exitDiameterIn)) } : {}),
        ...(p.throatDiameterIn !== undefined ? { throatDiameterM: round6(inToM(p.throatDiameterIn)) } : {}),
        ...(NO_EXIT_NOTES[p.partNo]
          ? { note: NO_EXIT_NOTES[p.partNo] + (affects.length ? ` Affects ${affects.join(', ')}.` : '') }
          : {}),
      };
    })
    .sort((a, b) => a.partNo.localeCompare(b.partNo, 'en'));

  /**
   * AN INDEPENDENT CHECK, and what it does and does not settle.
   *
   * TWELVE of the 312 certification letters in the set are Tripoli forms that
   * print "Nozzle Throat Diameter (in)" and "Nozzle Exit Cone Diameter (in)" —
   * measured by the certifying body, not stated by the maker. Every one is a
   * 1997-2001 test on a 98 mm motor. THREE of the twelve are Kosdon-by-AeroTech
   * motors with no row in this database at all, so the comparison that actually
   * happens is over NINE.
   *
   * THE THROATS AGREE EXACTLY wherever the motor still uses the same part
   * (M1939W .844, N2000W 1.000, K458W .413, L952W .594, L1500T .734, M2400T
   * .844), which is real corroboration that the LIST OF MATERIAL descriptions
   * are being read correctly.
   *
   * THE EXITS DO NOT, and the reason is on the drawing: `rcs_018003_nozzle_dwg`
   * carries "FUTURE B REDESIGNED FOR NET MOLDED EXIT/THROAT 03/11/03". Before
   * that the 98 mm exits ran about 0.7 in wider than the throat (.734 -> 1.40,
   * .844 -> 1.58, 1.000 -> 1.750); after it the "M" mould is a flat 1.750 in and
   * the base mould a flat 0.900 in. The Tripoli numbers describe hardware that
   * stopped being made two decades ago and whose certifications expired in
   * 2001-2006. So they are recorded, compared and reported — never used. If a
   * future comparison starts DISAGREEING ON THROATS, the extraction has broken.
   */
  const certCheck = (raw.certNozzles ?? []).map((c) => {
    const stem = c.designation.replace(/\s*\(.*\)$/, '');
    // The fallback strips the letter's plugged-delay suffix ("-P", "-PS") so a
    // letter can still find a sheet that writes the motor without it. It was
    // written /-P S?$/ — a literal "-P", a SPACE, then an optional S — which
    // matches nothing any letter is called, so the fallback silently degraded to
    // a plain startsWith on the full stem (2026-09-08, from review). All twelve
    // letters in the current set resolve on the EXACT branch above (the three
    // that do not are Kosdon-by-AeroTech motors with no row here at all), so
    // fixing the pattern moves no number in the file today; it makes the
    // fallback work the first time a letter and a sheet disagree about the
    // suffix, which is the case it was written for.
    const row = motorRows.find((r) => r.exitSource !== 'tripoli-sheet' && r.designation === stem)
      ?? motorRows.find((r) => r.exitSource !== 'tripoli-sheet' && r.designation.startsWith(stem.replace(/-PS?$/, '')));
    return {
      designation: c.designation,
      certFile: c.file,
      testDate: c.testDate,
      certifiedUntil: c.certifiedUntil,
      certThroatIn: c.throatIn,
      certExitIn: c.exitIn,
      dbNozzlePartNo: row?.nozzlePartNo,
      dbThroatIn: row?.throatDiameterIn,
      dbExitIn: row?.exitDiameterIn,
      throatAgrees: row?.throatDiameterIn !== undefined
        ? Math.abs(row.throatDiameterIn - c.throatIn) <= 0.006 : undefined,
      exitAgrees: row?.exitDiameterIn !== undefined
        ? Math.abs(row.exitDiameterIn - c.exitIn) <= 0.006 : undefined,
    };
  }).sort((a, b) => a.designation.localeCompare(b.designation, 'en'));

  // The catalogue date follows the evidence behind motor blocks that survive
  // selection and measurement replacement.
  const sourceDate = (() => {
    const measurementDates = new Map(measured.flatMap(reading => {
      const source = `${reading.manufacturer} ${reading.partNo} measuredOn`;
      const date = requireSourceDate(source, reading.measuredOn);
      return reading.appliesTo.map(({ motorId }) => [motorId, { source, date }]);
    }));
    let newest = '';
    for (const row of motorRows) {
      if (!row.motorId) continue;
      const sources = row.exitSource === 'measured' ? [measurementDates.get(row.motorId)] : motorSourceDates.get(row);
      const name = `${row.manufacturer} ${row.designation}`;
      if (!sources?.length) throw new BuildRefused([`${name}: no dated nozzle source.`]);
      for (const reading of sources) {
        const date = requireSourceDate(reading?.source ?? name, reading?.date);
        if (date > newest) newest = date;
      }
    }
    if (!newest) throw new BuildRefused(['No dated nozzle sources found.']);
    return newest;
  })();

  /**
   * COVERAGE, COUNTED PER CASING DIAMETER — because a diameter is what people
   * make claims about. (2026-09-08, from review.)
   *
   * v0.120's release note said this database covers "every 98 mm motor". It does
   * not. AeroTech have 32 in-production 98 mm motors in the bundled catalogue and
   * 28 of them have a row here. The four without one are M1305M, M1340W,
   * N1975W-PS and O5500X-PS, and what they have in common is which FOLDER their
   * paperwork sits in: this pipeline reads `Motor Assembly Drawings`, AeroTech
   * file the DMS single-use motors under `DMS Motor Designs` (51 PDFs, 29 mm to
   * 152 mm) and M1305M has only an instruction sheet.
   *
   * The two 98 mm DMS sheets opened on 2026-09-08 are in the SAME format this
   * script already parses, nozzle line and part number included — M1340W-PS
   * reads "NOZZLE ( KLMN 98MM) .734" I.D. /1.75" EXIT", part 01800-3M — so the
   * gap is reachable by pointing the extractor at that folder too. Not done here:
   * reading a new document family adds rows to a shipped data file, which is a
   * decision about what the app tells people, not a defect fix. Recorded so the
   * decision can be taken deliberately.
   *
   * The claim was written by hand from a spot check, and nothing in the repo
   * could disagree with it. This block is COMPUTED from the same motors.json
   * every other count comes from and it NAMES what is missing, so the next
   * person quoting a coverage figure reads one off instead of counting, and a
   * catalogue refresh moves the figure with it.
   */
  /**
   * PER MANUFACTURER since 2026-09-13, because there are now two of them and one
   * table keyed by casing diameter alone would have added AeroTech's 38 mm motors
   * to Loki's and reported a coverage figure for neither.
   *
   * `withExitDiameter` is counted apart from `withNozzleRow` (2026-09-13). A row
   * is not a number: J615ST-20A has a row and no exit because an aerospike has no
   * exit plane, and Loki's N3800 has a row with a known #64 throat and no exit
   * because Loki's exit table stops at 76 mm. Quoting "has a row" as coverage of
   * the thing the app actually needs would overstate both.
   */
  const coverageFor = (motors) => {
    const have = new Map(motorRows.filter((m) => m.motorId).map((m) => [m.motorId, m]));
    const by = new Map();
    for (const m of motors) {
      // In production only: coverage of motors nobody can buy is not the claim
      // anyone means, and `uncovered` below lists the retired ones regardless.
      if (m.availability === 'OOP') continue;
      if (!by.has(m.diameter)) {
        by.set(m.diameter, { inProduction: 0, withNozzleRow: 0, withExitDiameter: 0, missing: [] });
      }
      const e = by.get(m.diameter);
      e.inProduction++;
      const row = have.get(m.motorId);
      if (row) {
        e.withNozzleRow++;
        if (row.exitDiameterM !== undefined) e.withExitDiameter++;
      } else e.missing.push(m.designation);
    }
    return Object.fromEntries([...by.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([mm, e]) => [String(mm), { ...e, missing: e.missing.sort() }]));
  };

  /**
   * THE SAME MISSING MOTORS, BY THE CATALOGUE'S OWN `type` ("SU", "reload",
   * "hybrid") and then by casing diameter (board Tier 1 row 13, 2026-10-01).
   * `gaps.AeroTechSingleUse` and the user guide said what AeroTech had left was
   * "the older single-use line, which has neither a reload kit nor a DMS sheet",
   * written by hand, and of the 40 it described that day, 8 were reload kits and
   * 4 were DMS motors. The note below is written from this, and
   * scripts/build-user-guide.mjs holds the guide's sentence to it.
   */
  const missingByTypeFor = (motors) => {
    const have = new Set(motorRows.filter((m) => m.motorId).map((m) => m.motorId));
    const by = new Map();
    for (const m of motors) {
      if (m.availability === 'OOP' || have.has(m.motorId)) continue;
      const type = m.type || 'unknown';
      if (!by.has(type)) by.set(type, new Map());
      const sizes = by.get(type);
      if (!sizes.has(m.diameter)) sizes.set(m.diameter, []);
      sizes.get(m.diameter).push(m.designation);
    }
    return Object.fromEntries([...by.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([type, sizes]) => [type, Object.fromEntries([...sizes.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([mm, names]) => [String(mm), names.sort()]))]));
  };
  const aerotechMissing = missingByTypeFor(AEROTECH);

  // Figures quoted in `gaps.AeroTechSingleUse`, counted rather than written down
  // — the last hand-written coverage claim in this file ("every 98 mm motor")
  // was wrong by four motors.
  const dmsWithExit = motorRows.filter((m) => m.docFamily === 'dms' && m.exitDiameterM !== undefined
    && m.motorId && byMotorId.get(m.motorId)?.availability !== 'OOP').length;
  const uncoveredInProd = (() => {
    const have = new Set(motorRows.filter((m) => m.motorId).map((m) => m.motorId));
    return AEROTECH.filter((m) => m.availability !== 'OOP' && !have.has(m.motorId)).length;
  })();
  // Those motors by type, in words for the note. 29 mm is the largest casing of
  // AeroTech's hobby single-use line.
  const uncoveredByType = (() => {
    const flat = (type) => Object.entries(aerotechMissing[type] ?? {})
      .flatMap(([mm, names]) => names.map((designation) => ({ designation, mm: Number(mm) })));
    const names = (xs) => xs.map((x) => x.designation).join(', ');
    const reload = flat('reload');
    const su = flat('SU');
    const larger = su.filter((x) => x.mm > 29);
    const other = Object.keys(aerotechMissing).filter((t) => t !== 'reload' && t !== 'SU')
      .flatMap((t) => flat(t).map((x) => `${x.designation}, ${t}`));
    return `reload kits ${reload.length}${reload.length ? ` (${names(reload)})` : ''}; `
      + `single-use ${su.length}, ${su.length - larger.length} of them 29 mm or smaller and ${larger.length} larger`
      + `${larger.length ? ` (${names(larger)})` : ''}`
      + `${other.length ? `; other ${other.length} (${other.join('; ')})` : ''}.`;
  })();

  const outputLokiRows = motorRows.filter((m) => m.manufacturer === 'Loki');
  const lokiExitIds = new Set(outputLokiRows.filter((m) => m.exitDiameterM !== undefined).map((m) => m.motorId));
  const lokiWithoutExit = LOKI.filter((m) => !lokiExitIds.has(m.motorId)).map((m) => m.designation).sort();
  const lokiRowlessReasons = {
    N5500LW: 'Loki lists its 98 mm hardware as Historical Information Only — Not In Production and publishes no exit band above 76 mm.',
    'H500-LW': 'The catalogue lists the motor as out of production with no case stated.',
  };
  const lokiRowIds = new Set(outputLokiRows.map(m => m.motorId));
  const lokiRowlessNotes = LOKI
    .filter(m => !lokiRowIds.has(m.motorId) && Object.hasOwn(lokiRowlessReasons, m.designation))
    .map(m => `${m.designation}: ${lokiRowlessReasons[m.designation]}`).sort().join(' ');
  const coveredIds = new Set(motorRows.map(m => m.motorId).filter(Boolean));
  const coverageMakers = new Set(['AeroTech', 'Loki', ...tmtRows.map(row => row.manufacturer)]);
  const missingMotors = motorsDb.motors.filter(m => coverageMakers.has(m.manufacturerAbbrev) && !coveredIds.has(m.motorId));
  const groupUncovered = (labelCase) => {
    const by = new Map();
    for (const m of missingMotors) {
      const key = `${m.manufacturerAbbrev} ${m.diameter} mm ${labelCase(m)}`;
      if (!by.has(key)) by.set(key, []);
      by.get(key).push(m.designation);
    }
    return Object.fromEntries([...by.entries()]
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'en'))
      .map(([k, v]) => [k, v.sort()]));
  };
  const singleUseLabel = 'single-use (no reload case)';
  const uncoveredReport = groupUncovered(m => m.caseInfo || (m.type === 'SU' ? singleUseLabel
    : m.type ? `${m.type} (case unknown)` : 'case and motor type unknown'));
  const db = {
    generated: sourceDate,
    source: 'Blocks with exitSource "measured" use Mountain Man Rockets\' caliper measurements. Blocks with exitSource "tripoli-sheet" use Tripoli Motor Testing certification data kept by Sue McMurray. Other blocks use manufacturer documents from AeroTech / RCS Rocket Motor Components and Loki Research.',
    sourceNote: 'docs/RCS Schematics, docs/Loki Data and docs/Motor Testing Docs/Tripoli Motor Testing 1999-2000 (all LOCAL-ONLY, gitignored). Regenerate with packages/app/scripts/build-nozzle-db.mjs.',
    catalogueGenerated: motorsDb.generated,
    rule: 'A dash number drills the THROAT; the moulded EXIT is unchanged — AeroTech\'s own note, printed on 14 of the 23 nozzle drawing files. The 98mm 01800 "M" mould is the documented exception (1.750 in exit against the base 0.900 in) and is resolved from part-specific sources.',
    counts: {
      assemblyDrawings: raw.assemblies.length,
      nozzlePartResolved: perDrawing.filter((d) => d.asm.docFamily !== 'instructions').length,
      // Rows from INSTRUCTION_SHEET_NOZZLES and SHEET_CATALOGUE_JOINS (2026-10-01).
      instructionSheetRows: instructionAssemblies.length,
      drawingsJoinedByEvidence: rows.filter((r) => r.provenance.joinEvidence).length,
      distinctNozzleParts: partRows.length,
      // TWO counts, not one (2026-09-08, from review). `partsWithExit` was
      // 101 of 102 while only 81 rows actually carry `exitDiameterIn` — the
      // other 20 are Medusa parts whose exit depends on how many outer throats
      // the motor's own sheet opens, so it is resolved PER MOTOR and there is
      // nothing in the parts table to read. One number covering both told a
      // reader of that table it would find an exit on 101 rows when 21 have none.
      partsWithExitDiameter: partRows.filter((p) => p.exitDiameterIn !== undefined).length,
      partsResolvedPerMotor: partRows.filter((p) => p.exitSource === 'medusa').length,
      motorsWithExit: motorRows.filter((m) => m.exitDiameterM !== undefined).length,
      motorsMatchedToCatalogue: motorRows.filter((m) => m.motorId).length,
      // THE NUMBER THE GUIDE QUOTED, DERIVED (2026-09-14, from review). The guide said "278
      // motors you can load" as hand-typed prose with nothing behind it, and the paragraph's
      // own components (221 AeroTech + 54 Loki) sum to 275, because three of the covered motors
      // are out of production and the sentence never said so. Neither `motorsWithExit` (every
      // row with an exit, matched or not: 288 in the file v0.133 wrote) nor
      // `motorsMatchedToCatalogue` (every matched row, exit or not: 287) is that figure (279): a
      // motor a user can LOAD and get a number for needs BOTH a catalogue id and an exit. It is
      // counted here - and until 2026-10-01 NOTHING READ IT: the guide went on typing the
      // figure by hand until the 18 September rewrite dropped it, while v0.133's note said it
      // "cannot drift again". nozzleDb.test.ts now holds it to the rows through the app's own
      // lookup, and the guide's nozzle coverage is compiled from `coverage` by
      // scripts/build-user-guide.mjs (board Tier 1 row 17).
      motorsLoadableWithExit: motorRows.filter((m) => m.motorId && m.exitDiameterM !== undefined).length,
      // The honest coverage figure — AND IT IS PER MANUFACTURER, because it was
      // not, and that broke the moment a second manufacturer arrived.
      //
      // It was written in v0.120 as "every row whose motor is in production",
      // over `catalogueAeroTechInProduction`, which was right while AeroTech
      // were the only source. v0.127 added 55 Loki rows to the same array and the
      // numerator silently picked them up — the release printed
      // "of the IN-PRODUCTION AeroTech 244 (89.7 % of 272)" using a numerator
      // that already contained Loki. Nothing noticed until 2026-09-13, when the
      // DMS drawings pushed it to 284 and the line read 104.4 % OF ITS OWN
      // DENOMINATOR. A percentage over 100 is the only reason this was caught,
      // which is a poor way to find out.
      //
      // Two named fields now, each over its own catalogue total, and
      // `coverage.byManufacturer` is the authority either way.
      aerotechMatched: motorRows.filter((m) => m.manufacturer === 'AeroTech' && m.motorId).length,
      lokiMatched: motorRows.filter((m) => m.manufacturer === 'Loki' && m.motorId).length,
      aerotechMatchedInProduction: motorRows.filter((m) => m.manufacturer === 'AeroTech' && m.motorId
        && byMotorId.get(m.motorId)?.availability !== 'OOP').length,
      lokiMatchedInProduction: motorRows.filter((m) => m.manufacturer === 'Loki' && m.motorId
        && byMotorId.get(m.motorId)?.availability !== 'OOP').length,
      motorsWithTwoNozzleOptions: motorRows.filter((m) => m.exitAmbiguous).length,
      catalogueMotors: motorsDb.motors.length,
      catalogueAeroTech: AEROTECH.length,
      catalogueAeroTechInProduction: AEROTECH.filter((m) => m.availability !== 'OOP').length,
      // The two AeroTech document families, counted apart. "assemblyDrawings"
      // above is both of them together, which is why these exist.
      reloadableDrawings: raw.assemblies.filter((a) => a.docFamily !== 'dms').length,
      dmsDrawings: raw.assemblies.filter((a) => a.docFamily === 'dms').length,
      dmsRows: motorRows.filter((m) => m.docFamily === 'dms').length,
      dmsRowsWithExit: motorRows.filter((m) => m.docFamily === 'dms' && m.exitDiameterM !== undefined).length,
      dmsInProductionWithExit: dmsWithExit,
      lokiSheetsRead: lokiSheets.length,
      lokiMotorsOnASheet: lokiFromSheet.size,
      lokiRows: outputLokiRows.length,
      lokiRowsWithExit: lokiExitIds.size,
      lokiRowsFromReloadList: outputLokiRows.filter((m) => m.exitSource === 'loki-reload-list').length,
      lokiRowsFromCaseTable: outputLokiRows.filter((m) => m.exitSource === 'loki-case-table').length,
      tripoliSheetRows: tmtRows.length,
      catalogueLoki: LOKI.length,
      catalogueLokiInProduction: LOKI.filter((m) => m.availability !== 'OOP').length,
    },
    gaps: {
      Loki: "Loki's Tech Info page gives exit diameters by casing and nozzle-number band. The kit's instruction sheet "
        + "or Loki's Reload Kits list can identify a motor's nozzle. A standard exit for a single-use nozzle is "
        + 'low confidence. Caliper readings are recorded in measured. '
        + `${lokiExitIds.size} of ${LOKI.length} catalogued Loki motors carry an exit.`
        + (lokiWithoutExit.length ? ` Exit still unknown for ${lokiWithoutExit.join(', ')}. `
          + 'See the motor notes for throat-only rows and uncovered for motors with no row.' : '')
        + (lokiRowlessNotes ? ` ${lokiRowlessNotes}` : ''),
      Cesaroni: 'The app has no exit figures from Cesaroni. '
        + (tmtRows.some(row => row.manufacturer === 'Cesaroni')
          ? 'Tripoli Motor Testing sheets supply exits for retired Cesaroni motors. ' : '')
        + 'Four 2001 Tripoli throat '
        + 'readings are recorded in crossCheck.tripoliCesaroni for comparison only (owner ruling 2026-10-02); '
        + 'three identify catalogue motors, two OOP, and 133G69-A is unmatched. None supplies an exit or affects '
        + 'pressure thrust or power-on drag.',
      AeroTechSingleUse: `AeroTech publish an assembly drawing for RELOADABLE motors, because the drawing is the reload kit's parts list — that is the "Motor Assembly Drawings" folder. SINCE 2026-09-13 THE SINGLE-USE DMS LINE IS READ TOO, from "DMS Motor Designs": 51 sheets, 29 mm to 152 mm, in the identical LIST OF MATERIAL format and naming the same nozzle part families, which is worth ${dmsWithExit} more motors with a published exit. That folder was FOUND on 2026-09-08 and left unread for five days behind a deferral ("adding a document family is a decision rather than a fix") that was recorded here and never actually put to the owner — he asked why on 2026-09-13 and there was no good answer. STILL NOT COVERED: ${uncoveredInProd} in-production AeroTech motors have no row here, because no document this build reads joins a nozzle to them. By the catalogue's own type (\`coverage.byManufacturer.AeroTech.missingByType\`): ${uncoveredByType} Every one is named in \`uncovered\` too. Until 2026-10-01 this sentence was written by hand and called them all the older single-use line, with neither a reload kit nor a DMS sheet; that day 12 of the 40 were reload kits or DMS motors.`,
    },
    coverage: {
      note: 'What this file covers, per MANUFACTURER and then per motor CASING DIAMETER, counted from motors.json at build time rather than written down. A hand-written coverage claim is exactly how "every 98 mm motor" reached a release note while four in-production 98 mm motors had no row here (M1305M, M1340W, N1975W-PS, O5500X-PS). "inProduction" is the rows this catalogue does not mark OOP; "withNozzleRow" is how many have a row here and "withExitDiameter" how many of those carry the number the app actually needs — they differ where a row exists with no exit (an aerospike, or a Loki motor larger than Loki\'s published exit table). Every motor short of a row is named, and named again in `uncovered`; "missingByType" names the same motors by the catalogue\'s own type ("SU", "reload", "hybrid") and then by casing diameter.',
      byManufacturer: Object.fromEntries([...coverageMakers].sort().map(maker => {
        const motors = motorsDb.motors.filter(m => m.manufacturerAbbrev === maker);
        return [maker, { byCasingDiameterMm: coverageFor(motors), missingByType: missingByTypeFor(motors) }];
      })),
    },
    // Motors without a row, grouped by maker and case.
    // Computed rather than written down, so it cannot go stale against a
    // motors.json refresh, and stated in the file because "no row" and "no data"
    // look identical to a consumer that cannot see this list.
    //
    // THE DIAMETER IS PART OF THE KEY (2026-09-08, from review). Grouped by case
    // alone, the three uncovered 98 mm single-use motors (M1340W, N1975W-PS,
    // O5500X-PS) sat unlabelled inside a 75-strong "single-use" list, so a reader
    // checking "does this cover the 98 mm motors?" could not see them and the
    // "every 98 mm motor" claim went unchallenged. A motor's casing size is the
    // first thing anyone asks this list about, so it is in the heading.
    // Preserve the existing serialized headings until the snapshot can change.
    uncovered: uncoveredReport,
    measured,
    crossCheck: {
      note: 'Tripoli certification letters that print a measured throat and exit. All are 1997-2001 tests on 98 mm motors, predating AeroTech\'s 2003 "REDESIGNED FOR NET MOLDED EXIT/THROAT" revision, so the throats corroborate this database and the exits describe the older hardware. Comparison only — never an input.',
      tripoli: certCheck,
      tripoliCesaroni: {
        note: 'Four Tripoli throats from the 2001 Pro38 certification, transcribed in the 2026-10-01 research. '
          + 'Comparison only — never an input to exitDiameterM, pressure thrust or power-on drag. '
          + 'Owner ruling: Eric, 2026-10-02. No evidence establishes the throat of current hardware.',
        rows: TRIPOLI_CESARONI,
      },
      // The second independent check in this file, and the one the whole Loki
      // section rests on: every motor whose instruction sheet is on disk, read
      // from the sheet, against the "Commercial Nozzle throat" Loki publish for
      // that case. Two documents, no shared step. Recorded rather than only
      // asserted so a reader can see the agreement instead of taking it on trust
      // — and the build refuses to write this file if any row says `agrees:
      // false`.
      // THE PASS WAS ONE DAY'S, so its size is a fixed fact and what came after it
      // is counted beside it (2026-10-01). This said "The 42 DMS rows that carry an
      // EXIT were read back" once v0.133 had added the I65W-PS's, and would have said
      // 44 once part 01600's page gave two more, while the pass read back 41.
      dmsSheetObservations: {
        note: (() => {
          const dmsRows = publishedRows.filter((m) => m.docFamily === 'dms');
          const withExit = dmsRows.filter((m) => m.exitDiameterM !== undefined).length;
          const since = withExit - DMS_EXITS_READ_BACK_2026_09_13;
          return `The ${DMS_EXITS_READ_BACK_2026_09_13} DMS rows that carried an EXIT on 2026-09-13 were read back `
            + `from their own PDFs that day by readers other than the code that built them, and each of those exits `
            + `was then attacked by a second reader told to refute it. NONE was refuted. (There are ${dmsRows.length} `
            + `DMS rows in the published-source baseline, ${withExit} with an exit: `
            + (since >= 0 ? `the ${since} added since were not part of that pass` : `${-since} fewer than that pass read back`)
            + `, and the rest publish no exit.) These are the differences between what the drawings show and what `
            + `the published-source baseline records, kept as a comparison. The exits that are taken from a sheet's drawing are listed in SHEET_DRAWN_EXITS in the builder, `
            + `each with a second check; nothing in this table is an input.`;
        })(),
        rows: observations,
      },
      lokiSheetAgainstCaseTable: {
        note: `${lokiSheetVsTable.filter((x) => x.agrees).length} of ${lokiSheetVsTable.length} instruction-sheet readings agree with Loki's own per-case commercial-throat column. A disagreement fails the build.`,
        rows: lokiSheetVsTable,
      },
    },
    nozzles: partRows,
    motors: motorRows,
  };
  return { db, certCheck, contradicted, unresolved, unmatched, lokiSheetVsTable, uncoveredReport };
}

// ------------------------------------------------------------------ report

/** The run report, from buildNozzleDb's result. */
export function printReport({ db, certCheck, contradicted, unresolved, unmatched, lokiSheetVsTable, uncoveredReport }, { outPath, report }) {
  const motorRows = db.motors;
  const partRows = db.nozzles;
  const c = db.counts;
  const pct = (n, d) => `${((n / d) * 100).toFixed(1)} %`;
  console.log(`assembly drawings parsed          ${c.assemblyDrawings}`);
  console.log(`  reloadable / DMS single-use     ${c.reloadableDrawings} / ${c.dmsDrawings}`);
  console.log(`  nozzle part resolved            ${c.nozzlePartResolved} (${pct(c.nozzlePartResolved, c.assemblyDrawings)})`);
  console.log(`  joined by a quoted entry        ${c.drawingsJoinedByEvidence} (SHEET_CATALOGUE_JOINS: the file name reaches no motor)`);
  console.log(`instruction-sheet nozzle lines    ${c.instructionSheetRows} (INSTRUCTION_SHEET_NOZZLES, each checked against its sheet)`);
  console.log(`distinct nozzle parts             ${c.distinctNozzleParts}`);
  console.log(`  with an exit diameter           ${c.partsWithExitDiameter}`);
  console.log(`  exit resolved per motor         ${c.partsResolvedPerMotor} (Medusa: depends which throats the motor opens)`);
  console.log(`motors (rows)                     ${motorRows.length}`);
  // PER MANUFACTURER (2026-09-13, from review). This printed
  // `motorsMatchedToCatalogue` — EVERY maker's rows — as a percentage of
  // `catalogueAeroTech`: the same Loki-contamination bug fixed in the counts
  // block above, one line away, in the same commit, and missed. It read
  // "287 (93.5 % of AeroTech)" when AeroTech's own figure is 231/307 = 75.2 %.
  console.log(`  matched into motors.json        ${c.motorsMatchedToCatalogue} (${pct(c.motorsMatchedToCatalogue, c.catalogueMotors)} of all ${c.catalogueMotors})`);
  console.log(`    AeroTech                      ${c.aerotechMatched} (${pct(c.aerotechMatched, c.catalogueAeroTech)} of ${c.catalogueAeroTech})`);
  console.log(`    Loki                          ${c.lokiMatched} (${pct(c.lokiMatched, c.catalogueLoki)} of ${c.catalogueLoki})`);
  console.log(`  of the IN-PRODUCTION AeroTech   ${c.aerotechMatchedInProduction} (${pct(c.aerotechMatchedInProduction, c.catalogueAeroTechInProduction)} of ${c.catalogueAeroTechInProduction})`);
  console.log(`  of the IN-PRODUCTION Loki       ${c.lokiMatchedInProduction} (${pct(c.lokiMatchedInProduction, c.catalogueLokiInProduction)} of ${c.catalogueLokiInProduction})`);
  console.log(`  with an exit diameter           ${c.motorsWithExit}`);
  if (c.tripoliSheetRows) console.log(`    Tripoli Motor Testing sheets  ${c.tripoliSheetRows}`);
  // ONE POPULATION PER HEADING (2026-09-14, from review). This loop counted ALL rows while
  // printed as an indented subdivision of "with an exit diameter", so the report read
  // `with an exit diameter 287` over `high 238 / medium 48 / low 1 / none 10` - 238+48+1 = 287,
  // and the 10 "none" rows are exactly the ones that heading EXCLUDES. A reader totalling the
  // indented lines got 297 under a heading of 287. Same mixed-population fault fixed three
  // lines above, in the same block, in the same commit.
  for (const conf of ['high', 'medium', 'low', 'per-motor']) {
    const n = motorRows.filter((m) => m.exitDiameterM !== undefined && m.exitConfidence === conf).length;
    if (n) console.log(`    confidence ${conf.padEnd(10)}      ${n}`);
  }
  const noExitRows = motorRows.filter((m) => m.exitDiameterM === undefined).length;
  if (noExitRows) console.log(`  with NO exit diameter           ${noExitRows} (see motor or part notes for reasons)`);
  console.log(`  motors with alternative exits   ${c.motorsWithTwoNozzleOptions}`);
  for (const m of motorRows.filter((x) => x.exitAmbiguous)) {
    console.log(`    ${m.designation.padEnd(11)} ${m.nozzlePartNo} ${m.exitDiameterIn} in`
      + ` vs ${m.alternatives.map((a) => `${a.nozzlePartNo} ${a.exitDiameterIn} in`).join(', ')}`);
  }
  const tAgree = certCheck.filter((x) => x.throatAgrees === true).length;
  const tSeen = certCheck.filter((x) => x.throatAgrees !== undefined).length;
  console.log(`\nTripoli cross-check (1997-2001 tests)  ${certCheck.length} letters carry a measured nozzle`);
  console.log(`  throat agrees                   ${tAgree}/${tSeen}`);
  console.log(`  exit agrees                     ${certCheck.filter((x) => x.exitAgrees === true).length}/${certCheck.filter((x) => x.exitAgrees !== undefined).length}  (the 2003 net-moulded redesign — see crossCheck.note)`);
  if (contradicted.length) {
    console.log(`\nsheet throat contradicts the part's own mould (${contradicted.length}):`);
    for (const t of contradicted) console.log(`  ${t}`);
  }
  if (unresolved.length) {
    console.log(`\nno nozzle row (${unresolved.length}):`);
    for (const u of unresolved) console.log(`  ${u.file} — ${u.why}`);
  }
  if (unmatched.length) {
    console.log(`\nnot in motors.json (${unmatched.length}):`);
    for (const u of unmatched) console.log(`  ${u.designation}  (${u.file})`);
  }
  // Per casing diameter, because "covers every N mm motor" is the claim people
  // make about this file and it has to be readable off the run that produced it
  // (2026-09-08, from review — v0.120's note claimed all 98 mm and was four short).
  for (const [maker, cov] of Object.entries(db.coverage.byManufacturer)) {
    console.log(`\nin-production ${maker} coverage, by casing diameter`);
    for (const [mm, e] of Object.entries(cov.byCasingDiameterMm)) {
      console.log(`  ${`${mm} mm`.padEnd(8)} ${String(e.withExitDiameter).padStart(3)} with an exit`
        + ` of ${String(e.inProduction).padEnd(3)}`
        + (e.withNozzleRow !== e.withExitDiameter ? ` (${e.withNozzleRow} rows)` : '')
        + (e.missing.length ? `  no row: ${e.missing.join(' ')}` : '')
        + (e.withExitDiameter === e.inProduction ? '  (all)' : ''));
    }
  }

  // Loki's motor-specific sources and the fallback case table.
  console.log(`\nLoki: ${c.lokiSheetsRead} instruction sheets read, ${c.lokiMotorsOnASheet} motors named on one`);
  console.log(`  rows written                    ${c.lokiRows} of ${c.catalogueLoki} catalogued Loki motors`);
  console.log(`    with an exit diameter         ${c.lokiRowsWithExit}`);
  console.log(`    nozzle from the reload list   ${c.lokiRowsFromReloadList}`);
  console.log(`    nozzle from the case table    ${c.lokiRowsFromCaseTable}`);
  console.log(`  sheet vs Loki's own case table  ${lokiSheetVsTable.filter((x) => x.agrees).length}/${lokiSheetVsTable.length} agree`);

  // DMS, added 2026-09-13 — the folder that sat unread for five days.
  console.log(`
AeroTech DMS single-use: ${c.dmsDrawings} sheets read`);
  console.log(`  rows written                    ${c.dmsRows}`);
  console.log(`    with an exit diameter         ${c.dmsRowsWithExit}`);
  console.log(`    IN PRODUCTION, with an exit   ${c.dmsInProductionWithExit}`);

  const uncoveredGroups = Object.entries(uncoveredReport);
  const uncoveredTotal = uncoveredGroups.reduce((a, [, v]) => a + v.length, 0);
  // The group key starts with the manufacturer's catalogue abbreviation.
  const uncoveredByMaker = new Map();
  for (const [k, v] of uncoveredGroups) {
    const maker = k.split(/[\s/]/)[0];
    uncoveredByMaker.set(maker, (uncoveredByMaker.get(maker) ?? 0) + v.length);
  }
  const uncoveredBreakdown = [...uncoveredByMaker.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))
    .map(([maker, n]) => `${maker} ${n}`).join(', ');
  console.log(`
Motors with no nozzle row  ${uncoveredTotal} (${uncoveredBreakdown})`);
  const visibleGroups = report ? uncoveredGroups : uncoveredGroups.slice(0, 6);
  for (const [k, v] of visibleGroups) {
    const visibleMotors = report ? v : v.slice(0, 6);
    console.log(`  ${k.padEnd(28)} ${String(v.length).padStart(3)}  ${visibleMotors.join(' ')}${visibleMotors.length < v.length ? ' ...' : ''}`);
  }
  const rest = uncoveredGroups.slice(visibleGroups.length);
  if (rest.length) console.log(`  ${'(and)'.padEnd(28)} ${String(rest.reduce((a, [, v]) => a + v.length, 0)).padStart(3)}  across ${rest.length} more cases`);

  console.log(`\nWrote ${motorRows.length} motors and ${partRows.length} nozzle parts to ${outPath}`);

  if (report) {
    console.log('\n--- parts ---');
    for (const p of partRows) {
      console.log(`${p.partNo.padEnd(12)} exit ${String(p.exitDiameterIn ?? '-').padEnd(7)} throat ${String(p.throatDiameterIn ?? '-').padEnd(7)} ${p.exitSource}/${p.exitConfidence}${p.exitOnDrawing === false ? '  [NOT ON DRAWING]' : ''}`);
    }
    console.log('\n--- motors with an alternative geometry ---');
    for (const m of motorRows.filter((x) => x.alternatives)) {
      console.log(`${m.designation}  ${m.nozzlePartNo} exit ${m.exitDiameterIn} vs ${JSON.stringify(m.alternatives)}`);
    }
  }
}

// ------------------------------------------------------------- the command

export function verifyPublishedExits(published, candidate, allowChanges = false) {
  const byId = new Map(candidate.motors.filter(row => row.motorId).map(row => [row.motorId, row]));
  const changes = [];
  for (const row of published.motors) {
    if (!row.motorId || row.exitDiameterIn === undefined) continue;
    const next = byId.get(row.motorId);
    const name = `${row.manufacturer} ${row.designation} (${row.motorId})`;
    for (const field of ['exitDiameterIn', 'exitConfidence', 'alternatives']) {
      if (!isDeepStrictEqual(row[field], next?.[field])) {
        changes.push(`${name}: ${field} ${JSON.stringify(row[field]) ?? '(absent)'} -> ${JSON.stringify(next?.[field]) ?? '(absent)'}`);
      }
    }
  }
  if (!changes.length) return;
  const lines = ['Published motor exits changed:', ...changes];
  if (!allowChanges) throw new BuildRefused([...lines, 'Review the changes before using --allow-exit-changes.']);
  for (const line of lines) console.warn(line);
}

function verifyPublishedAssemblyDrawings(raw, published, source) {
  const extracted = new Set(raw.assemblies.filter(asm => nozzleRow(asm).row)
    .map(({ docFamily, file }) => documentKey(docFamily, file)));
  const missing = new Set();
  for (const { docFamily, provenance } of published.motors) {
    for (const citation of provenance?.assemblyDrawings ?? []) {
      if (!/\.pdf$/i.test(citation)) continue;
      // A qualified citation carries its own family. Older, unqualified
      // assembly citations inherit the motor row's family.
      const [prefix, ...rest] = citation.split('/');
      const qualified = Object.hasOwn(ASSEMBLY_FOLDER, prefix);
      const family = qualified ? prefix : docFamily;
      if (family !== 'reloadable' && family !== 'dms') continue;
      const file = qualified ? rest.join('/') : citation;
      if (!extracted.has(documentKey(family, file))) missing.add(`${ASSEMBLY_FOLDER[family]}/${file}`);
    }
  }
  const nozzleFiles = new Set([...raw.specPages.filter(page => page.productCode && page.summary), ...raw.nozzleDrawings]
    .map(({ file }) => file));
  for (const { provenance } of published.nozzles ?? []) {
    for (const file of [provenance?.specPage, provenance?.baseSpecPage, provenance?.drawing]) {
      if (file?.startsWith('Nozzles/') && !nozzleFiles.has(file)) missing.add(file);
    }
  }
  if (missing.size) {
    throw new BuildRefused([...missing].sort().map(file =>
      `${file}: a published source is missing or has no readable nozzle data. Check ${resolve(source)} (--source or RCS_SCHEMATICS) and restore a readable copy before rebuilding.`));
  }
}

/**
 * Extract, compose, and only then write. Returns the process exit code: 0
 * written; 1 no document set, or a build that refused (nothing written).
 * Every path, the Python and the extractor itself are parameters, so the
 * test can run it on synthetic documents into a scratch folder.
 */
export function main({
  argv = process.argv.slice(2),
  source,
  // Transcribed sheets must match their recorded source bytes before reuse.
  lokiSource,
  tmtSource,
  report,
  lokiSheets = LOKI_SHEETS,
  lokiHashes = LOKI_SHEET_HASHES,
  tmtReadings = TMT_READINGS,
  tmtHashes = TMT_HASHES,
  sheetExits = SHEET_DRAWN_EXITS,
  outPath = OUT,
  publishedPath = OUT,
  motorsPath = MOTORS,
  python,
  build = buildNozzleDb,
  extract = (dir, instructionFiles = []) => JSON.parse(execFileSync(python ?? resolveSetting({
    key: 'tools.python', envVar: 'PYTHON', isPath: true, fallback: 'python',
  }).value, [EXTRACTOR, dir, ...instructionFiles], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  })),
} = {}) {
  for (const [i, flag] of argv.entries()) {
    if (['--source', '--loki', '--tmt'].includes(flag)
      && (!argv[i + 1] || argv[i + 1].startsWith('--'))) throw new Error(`${flag} requires a value`);
  }
  const { values } = parseArgs({ args: argv, options: {
    source: { type: 'string' }, loki: { type: 'string' }, tmt: { type: 'string' }, report: { type: 'boolean' },
    'allow-exit-changes': { type: 'boolean' },
  } });
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === 'string' && !value.trim()) throw new Error(`--${key} requires a value`);
  }
  if (source === undefined) {
    source = values.source || process.env.RCS_SCHEMATICS || referenceDir('RCS Schematics', { repoRoot: join(here, '..', '..', '..') });
  }
  if (lokiSource === undefined) lokiSource = values.loki || process.env.LOKI_DATA;
  report ??= values.report ?? false;
  if (!source || !statSync(source, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`No RCS document directory at ${source ? resolve(source) : 'RCS Schematics'}.`);
    console.error('It is LOCAL-ONLY (docs/ is gitignored). Pass --source "<folder>" or set RCS_SCHEMATICS.');
    return 1;
  }
  lokiSource ||= referenceDir('Loki Data', { repoRoot: join(here, '..', '..', '..') });
  if (!lokiSource || !statSync(lokiSource, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`No Loki document set at ${lokiSource ?? 'Loki Data'}. Pass --loki "<folder>" or set LOKI_DATA.`);
    return 1;
  }
  let built;
  try {
    verifyLokiSources(lokiSource, lokiSheets, lokiHashes);
    if (tmtReadings.length) {
      tmtSource ??= values.tmt;
      if (tmtSource === undefined) {
        const docs = referenceDir('Motor Testing Docs', { repoRoot: join(here, '..', '..', '..') });
        tmtSource = docs ? join(docs, TMT_FOLDER) : TMT_FOLDER;
      }
      verifyTmtSources(tmtSource, tmtReadings, tmtHashes);
    }
    // The extractor reads an instruction sheet only when it is named here.
    verifySheetExits(source, sheetExits);
    const raw = extract(source, INSTRUCTION_SHEET_NOZZLES.map((e) => e.file));
    let published;
    try {
      published = JSON.parse(readFileSync(publishedPath, 'utf8'));
    } catch (err) {
      const reason = err.message.replace(/[\r\n]+/g, ' ');
      throw new BuildRefused([`${publishedPath} cannot be read (${reason}): restore it from git and run again.`]);
    }
    verifyPublishedAssemblyDrawings(raw, published, source);
    const motorsDb = JSON.parse(readFileSync(motorsPath, 'utf8'));
    built = build({ raw, motorsDb, lokiSheets, sheetExits, tmtReadings });
    verifyPublishedExits(published, built.db, values['allow-exit-changes']);
  } catch (err) {
    if (!(err instanceof BuildRefused)) throw err;
    for (const line of err.lines) console.error(line);
    return 1;
  }
  atomicWriteFileSync(outPath, `${JSON.stringify(built.db, null, 1)}\n`);
  printReport(built, { outPath, report });
  return 0;
}

/** Run only as the entry point; the shared guard resolves directory links. */
if (isMain(import.meta.url)) {
  process.exitCode = main();
}
