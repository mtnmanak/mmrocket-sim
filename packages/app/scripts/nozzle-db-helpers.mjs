/**
 * The pure parts of build-nozzle-db.mjs, where a test can reach them.
 *
 * WHY A SEPARATE FILE (audit 2026-09-22). build-nozzle-db.mjs is a 2,000-line
 * script whose work ran at module top level: it read `docs/RCS Schematics`
 * through Python the moment it was imported, and exited when that folder was
 * missing — which it is on CI and on the laptop. So none of the code that
 * turns a drawing's inches into the metres the thrust term flies could be
 * tested, and a slipped factor would have shipped on the next regeneration
 * with nothing to see it: the nozzle screen checks bounds and ratios, and a
 * wrong factor applied to every row keeps every ratio intact. (Since
 * 2026-09-23 the builder runs only as the entry point and exports the
 * composition too, which build-nozzle-db.test.mjs drives; AUDIT row 480.)
 *
 * What lives here is what can be stated without the document set: the unit
 * conversion, the store-page reader, the readers that turn an assembly
 * drawing's LIST OF MATERIAL nozzle row into a throat, an exit and a Medusa's
 * open throats (and the equivalent diameter those combine to), the merge of
 * hand-measured nozzles into the motor rows. The sourceDocuments helper lists
 * paths for its inventory test. The builder dates the database from the
 * evidence that contributes to published rows. These helpers do no I/O.
 */
import measurement from './nozzle-measurement.json' with { type: 'json' };

/** 1 / 0.0254 to fifteen significant figures: the inch is DEFINED as 25.4 mm. */
export const IN_PER_M = 39.3700787401575;
export const inToM = (v) => v / IN_PER_M;
/** Six decimal places of a metre is a micron — finer than any drawing tolerance. */
export const round6 = (v) => Math.round(v * 1e6) / 1e6;

function positiveFinite(token) {
  const value = Number(token);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

// Capture decimal-looking tokens whole, including unsupported fractions,
// separators and exponents. A quote or label between numbers delimits them,
// as in .844" I.D. /1.75" EXIT. Spaces around a numeric slash do not.
const { adjacent, numberLike, slash } = measurement;
const fractionTail = measurement.fractionTail.replace('{slash}', slash);
const fractionPrefix = measurement.fractionPrefix.replace('{slash}', slash);
const tokenStart = `(?<!${adjacent})(?<!${fractionPrefix})`;
const numberToken = `(${numberLike}(?:${fractionTail})*)`;
const tokenEnd = `(?!${adjacent}|${fractionTail})`;
const slashConnectedNumbers = new RegExp(String.raw`[0-9][.,]*${fractionTail}`);
const decimal = new RegExp(`^${measurement.decimal}$`);

export function decimalMeasurement(token) {
  return decimal.test(token ?? '') ? positiveFinite(token) : undefined;
}

export function labelledDiameter(text, label, quote = '"') {
  return decimalMeasurement(new RegExp(`${tokenStart}${numberToken}${quote}\\s*${label}`, 'i').exec(text)?.[1]);
}

function countOpenings(token, minimum = 0) {
  const count = Number(token);
  return /^\d+$/.test(token ?? '') && count >= minimum && count <= 6 ? count : undefined;
}

/**
 * A store page's Summary paragraph, e.g.
 *   "Molded glass/phenolic nozzle for 98mm diameter motors. Dimensions:
 *    3.619" O.D. 1.000" diameter throat 2.737" diameter exit Weight = 549 grams"
 * and, for the multi-throat parts,
 *   "... 0.192" diameter center throat 0.500" diameter center exit
 *    0.125" diameter plugged outer throats x 6 0.375" diameter outer exits x 6"
 * and, for the three Enerjet parts, a "Throat diameter: 0.13"" list form.
 *
 * Everything here is a labelled number lifted verbatim. Nothing is derived.
 */
export function readSpecPage(page) {
  const s = page.summary ?? '';
  const before = label => labelledDiameter(s, label);
  const after = label => decimalMeasurement(new RegExp(`${label}\\s*${numberToken}"`, 'i').exec(s)?.[1]);
  const centerThroat = before('diameter center throat\\b');
  const centerExit = before('diameter center exit\\b');
  const outerThroat = before('diameter (?:plugged )?outer throats?\\s*x\\b');
  const outerExitRow = new RegExp(`${tokenStart}${numberToken}"\\s*diameter outer exits?\\s*x\\s*${numberToken}${tokenEnd}`, 'i').exec(s);
  const outerExit = decimalMeasurement(outerExitRow?.[1]);
  const outerCount = countOpenings(outerExitRow?.[2]?.replace(/\.$/, ''), 1);
  const multi = centerThroat !== undefined && centerExit !== undefined
    && outerExit !== undefined && outerCount !== undefined
    ? { centerThroatIn: centerThroat, centerExitIn: centerExit, outerThroatIn: outerThroat, outerExitIn: outerExit, outerCount }
    : undefined;
  // The weight is the one figure a store page prints with a thousands
  // separator, and `Number('1,050')` is NaN — which JSON writes as null, so a
  // part of a kilogram or more would have shipped with its weight blanked and
  // nothing saying why (audit 2026-09-22). No part in today's set weighs that
  // much; the regex always accepted the comma, the conversion did not.
  const weight = new RegExp(`\\bWeight\\s*(?:=|:)\\s*${numberToken}\\s*grams\\b`, 'i').exec(s)?.[1];
  const weightG = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(weight ?? '')
    ? positiveFinite(weight.replace(/,/g, '')) : decimalMeasurement(weight);
  return {
    partNo: page.productCode,
    file: page.file,
    title: page.title,
    summary: s,
    odIn: before(String.raw`O\.?D\b\.?(?!\.?\s*X)`) ?? after(String.raw`\bO\.D\.:`),
    // The plain (single-throat) numbers. A Medusa page has none of these; its
    // geometry is in `multi`, and the equivalent diameters are computed later.
    throatIn: before('diameter throat\\b') ?? after('\\bThroat diameter:'),
    exitIn: before('diameter exit\\b') ?? after('\\bExit diameter:'),
    weightG,
    multi,
  };
}

// ------------------------------------------- reading an assembly LOM nozzle row

/**
 * Rows in a LIST OF MATERIAL whose description mentions a nozzle but which are
 * NOT the nozzle: the moulded shipping cap over the throat, the nozzle O-ring,
 * the aft closure that a small nozzle screws into, and the ABS adapter that
 * bonds a 1 in nozzle into a fibreglass case. Without this filter the wrong
 * row wins on 227 of the 324 drawings — every motor with a 04580 nozzle cap.
 */
const NOT_A_NOZZLE = /NOZZLE CAP|^CAP\b|O-RING|AFT CLOSURE|ADAPTER|INSULATOR|CASTING PLUG/i;

/** The nozzle row of one assembly drawing, or null with the reason. */
export function nozzleRow(asm) {
  const hits = asm.lomRows.filter((r) => /NOZZLE/i.test(r.desc) && !NOT_A_NOZZLE.test(r.desc));
  if (hits.length === 0) return { row: null, why: 'no LIST OF MATERIAL row names a nozzle' };
  if (hits.length > 1) {
    return { row: null, why: `${hits.length} rows name a nozzle: ${hits.map((h) => h.part).join(', ')}` };
  }
  return { row: hits[0], why: null };
}

/**
 * The throat this MOTOR's nozzle is drilled to, from its own drawing's
 * description. Tried in order, because the sheets say the same thing six ways:
 *   "(1.219" DT DRILLED)"  "(.455" DT UNDRILLED)"  ".844" I.D."  "1.00" THROAT"
 *   ".344" UNDRILLED"  ".413 DRILLED"  "(DT = .484 SHOWN)"  "DRILLED .077""
 *   "UNDRILLED .291""  "SPADED .313""
 * A number in front of DT/THROAT/I.D. is the most explicit label, so it goes
 * first; the bare "DRILLED <n>" form goes last because "DRILLED" also appears
 * with the number in front of it.
 */
export function throatFromDescription(desc) {
  return labelledDiameter(desc, String.raw`(?:DT\b|THROAT\b|I\.D\.)`, '"?')
    ?? labelledDiameter(desc, String.raw`(?:UN)?DRILLED\b`, '"?')
    ?? throatAfterLabel(desc);
}

function throatAfterLabel(desc) {
  const pats = [
    // No trailing \b after I.D. — the character after it is a space, and there
    // is no word boundary between "." and " ", so the six 98 mm rows written
    // '.844" I.D. /1.75" EXIT' silently fell through to the base part's
    // nominal throat until this was caught on 2026-09-08.
    String.raw`\bDT\s*=`,
    // "DRILLED TO .209" AND "AS MOLDED .155" — the two forms the DMS sheets
    // use and the reloadable ones never did (2026-09-13, from review).
    //
    // Without the optional TO, "NOZZLE (F60/G80) DRILLED TO .209"" matched
    // nothing and the throat fell back to the PART's nominal. Sixteen DMS rows
    // hit that, and on five of them the part's nominal is a different number,
    // so v0.131 shipped H115DM-14A at .180 where its own sheet says .209,
    // I140W-14A at .180 for .242, I175WS-13A at .180 for .281, I500T-14A at
    // .398 for .469, and G72DM-14A with no throat at all where the sheet says
    // .155. The other eleven agreed with the nominal by luck, which is why
    // nothing looked wrong. NO EXIT MOVED and no flight number with it — the
    // exit comes from the part's moulded bell under the dash rule, which is
    // correct — but the throat is published data and it was wrong.
    //
    // "MOLDED" is here for the 29 mm DMS cases whose nozzle is moulded into
    // the case and stated "AS MOLDED .155"".
    // NOTE the capture includes the leading dot — `[\d.]+` already matches
    // ".209". Writing it as `\.?([\d.]+)` instead consumed the dot OUTSIDE the
    // group and returned 209 for .209, which turned 322 fields of this file
    // into integers in one build. Caught immediately by diffing against the
    // previous file, which is why that diff is worth running every time.
    // `DRILL(?:ED)?`, not `DRILLED` (2026-09-14, from review). The DMS sheets write the
    // bare verb as well as the participle — I65W-PS's LOM row reads
    // `MEDUSA NOZZLE CENTER DRILL TO .266"` — and matching only "DRILLED" returned
    // undefined for it. That fell all the way through: `medusaOpening` tries four patterns
    // and then this function as its last resort, so a Medusa whose throat could not be read
    // resolved to `exitSource: 'none'` and I65W-PS SHIPPED WITH NO EXIT DIAMETER AT ALL,
    // where part 01700-1 publishes a 0.500 in centre exit. UNDRILLED stays first in the
    // alternation, so it still wins over the bare verb inside its own word.
    String.raw`\b(?:UNDRILLED|DRILL(?:ED)?|SPADED|THROAT|MOLDED)\b\s*(?:TO\s+)?[:=]?`,
  ];
  for (const label of pats) {
    const value = decimalMeasurement(new RegExp(`${label}\\s*${numberToken}${tokenEnd}`, 'i').exec(desc)?.[1]);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** An exit the description states outright, as the 01800 "M" mould rows do. */
export function exitFromDescription(desc) {
  return labelledDiameter(desc, 'EXIT\\b', '"?');
}

/**
 * How many of a Medusa's throats this dash number opens.
 *
 * A Medusa is one centre throat plus six outer throats moulded CLOSED; a dash
 * number drills the centre and, on some parts, some of the outers. Every
 * opened throat flows, so every opened throat's exit contributes to A_exit —
 * which is exactly how the app's own field is defined ("the SINGLE EQUIVALENT
 * nozzle with the exit AREAS added", schema.ts / nozzleCheck.ts). The
 * descriptions write the count five ways:
 *   "1x.297"/ 6x.220""      centre .297, six outers .220
 *   "1 X .228C / 2 x .228M"  C = centre, M = outer ("middle")
 *   "1 X .228C"              centre only
 *   "1C .359" + 3M .297" DT DRILLED"
 *   "4M DRILLED .256""       four outers; the centre keeps its moulded size
 *   "DRILLED .266""          centre only, ASSUMED — see `outerCountAssumed`
 * The last form is the only one that does not state the outer count, and it is
 * read as centre-only because that is the moulded state: the store pages call
 * the outer throats "plugged". Rows resolved that way are marked, never hidden.
 */
export function medusaOpening(desc) {
  let m = new RegExp(String.raw`${tokenStart}1C\s*${numberToken}"?\s*\+\s*${numberToken}M\s*${numberToken}${tokenEnd}`, 'i').exec(desc)
    ?? new RegExp(String.raw`${tokenStart}1\s*x\s*${numberToken}"?C?\s*${slash}\s*${numberToken}\s*x\s*${numberToken}(?:"?M\b|${tokenEnd})`, 'i').exec(desc);
  if (m) {
    const centerThroatIn = decimalMeasurement(m[1]), outerCount = countOpenings(m[2]), outerThroatIn = decimalMeasurement(m[3]);
    return centerThroatIn !== undefined && outerThroatIn !== undefined && outerCount !== undefined
      ? { centerThroatIn, outerCount, outerThroatIn } : null;
  }
  m = new RegExp(String.raw`${tokenStart}1\s*x\s*${numberToken}"?C\b(\s*${slash})?`, 'i').exec(desc);
  if (m) {
    const centerThroatIn = decimalMeasurement(m[1]);
    return centerThroatIn === undefined || m[2] ? null : { centerThroatIn, outerCount: 0 };
  }
  // No `\.?` in front of the capture: the descriptions write ".242" with no
  // leading zero, and a separate optional dot ate it, turning 0.242 in into
  // 242 in and a 12 m throat (caught 2026-09-08 by the report's own numbers).
  m = new RegExp(String.raw`${tokenStart}${numberToken}\s*M\s*DRILLED\b\s*${numberToken}${tokenEnd}`, 'i').exec(desc);
  if (m) {
    const outerCount = countOpenings(m[1]), outerThroatIn = decimalMeasurement(m[2]);
    return outerThroatIn !== undefined && outerCount !== undefined ? { outerCount, outerThroatIn } : null;
  }
  // A failed explicit count must not turn into an assumed centre-only opening.
  const casing = new RegExp(String.raw`\(\s*(?:RMS\s*-\s*)?\d{2,3}\s*${slash}\s*\d+\s+MEDUSA\s*\)`, 'i');
  const withoutCase = desc.replace(casing, '');
  if (/(?:\b|\d)M\s*DRILLED\b/i.test(withoutCase) || slashConnectedNumbers.test(withoutCase)) return null;
  const t = throatFromDescription(desc);
  if (t !== undefined) return { centerThroatIn: t, outerCount: 0, outerCountAssumed: true };
  return null;
}

/** sqrt of a sum of squared diameters — the single equivalent diameter of N holes. */
export const equivalent = (...ds) => Math.sqrt(ds.reduce((a, d) => a + d * d, 0));

/**
 * The base part a dash number belongs to. "01880-4" -> "01880",
 * "01800-4(M)" -> "01800", "01800M-1" -> "01800M", "01550-X" -> "01550".
 * The suffix is stripped, never interpreted: which mould a dash number belongs
 * to is decided by EVIDENCE in `resolvePart`, not by the shape of the string.
 */
export const basePartNo = (p) => p.replace(/-[\w()]+$/, '');

/**
 * MEASURED NOZZLES, MERGED into the motor rows — `measured` entries become rows
 * of `motors`, the one table `nozzleDb.ts` reads.
 *
 * THREE RULES, all deliberate:
 *
 *  1. A measurement fills a motor that has no row by default. To replace
 *     published data, `replacesPublished` must name the current exit source
 *     and give a reason. The measured row keeps the superseded figures.
 *  2. Provenance is mandatory, exactly as it is for a published row: who
 *     measured it and when. A measured number with no measurer is
 *     indistinguishable, downstream, from one read off a drawing.
 *  3. It binds BY CATALOGUE ID (2026-10-01). Each `appliesTo` entry is
 *     `{ motorId, designation }`: the id binds, the maker must be the entry's
 *     `manufacturer`, and the catalogue's name for that id must be the entry's
 *     `designation`, which is what catches a pasted id of the wrong motor. It was
 *     a name, matched with `find(designation || commonName)`, the first match in
 *     file order, and the row took its maker from the ENTRY: keyed by common
 *     name, 19 Cesaroni motors would have landed silently on another maker's
 *     motor and been labelled Cesaroni's there (thrustcurve.org lists AeroTech's
 *     G78G/L before Cesaroni's 141G78-15A, both "G78";
 *     docs/research/cesaroni-nozzle-recheck-2026-10-01.md §5.2). A name alone is
 *     now refused.
 *
 * `exitSource: 'measured'` and `exitConfidence: 'high'` — high because a
 * caliper on the part in hand is better evidence about THAT part than a band
 * that covers a run of throat sizes; the source field is what keeps the two
 * kinds of number tellable apart.
 *
 * `catalogueMotors` is motors.json's `motors`; `publishedRows` the rows built
 * from documents so far. Returns the new rows and every reason one could not
 * be made — the caller decides what a problem costs (the builder exits).
 */
export function mergeMeasured(measured, catalogueMotors, publishedRows) {
  const rows = [];
  const problems = [];
  const measuredIds = new Set();
  for (const mn of measured) {
    if (!(mn.exitDiameterIn > 0)) { problems.push(`${mn.partNo}: no usable exitDiameterIn`); continue; }
    if (!mn.measuredBy || !mn.measuredOn) { problems.push(`${mn.partNo}: measurements need measuredBy and measuredOn`); continue; }
    if (!Array.isArray(mn.appliesTo) || mn.appliesTo.length === 0) { problems.push(`${mn.partNo}: appliesTo names no motor`); continue; }
    for (const want of mn.appliesTo) {
      if (typeof want?.motorId !== 'string' || typeof want?.designation !== 'string') {
        problems.push(`${mn.partNo}: appliesTo names ${JSON.stringify(want)} — give { motorId, designation }: `
          + 'a name alone can bind another maker\'s motor');
        continue;
      }
      const m = catalogueMotors.find((x) => x.motorId === want.motorId);
      if (!m) {
        problems.push(`${mn.partNo}: the catalogue has no motor with id ${want.motorId} (the entry calls it ${want.designation})`);
        continue;
      }
      if (m.manufacturerAbbrev !== mn.manufacturer) {
        problems.push(`${mn.partNo}: ${want.motorId} is ${m.manufacturerAbbrev}'s ${m.designation}, not a ${mn.manufacturer} motor`);
        continue;
      }
      if (m.designation !== want.designation) {
        problems.push(`${mn.partNo}: ${want.motorId} is ${m.designation} in the catalogue, not ${want.designation} — check the id`);
        continue;
      }
      const published = publishedRows.find((r) => r.motorId === m.motorId);
      const override = mn.replacesPublished;
      if (published && override === undefined) {
        problems.push(`${mn.partNo}: ${m.designation} already has a PUBLISHED row — a measurement must not `
          + 'silently replace one. Decide which source wins and say so here.');
        continue;
      }
      if (override !== undefined) {
        const prefix = `${mn.partNo}: ${m.designation} replacesPublished`;
        if (!published) {
          problems.push(`${prefix} names a motor with no published row`);
          continue;
        }
        if (typeof override?.exitSource !== 'string' || override.exitSource !== published.exitSource) {
          problems.push(`${prefix} names exitSource ${JSON.stringify(override?.exitSource)}, but the published row uses ${published.exitSource}`);
          continue;
        }
        if (typeof override.reason !== 'string' || !override.reason.trim()) {
          problems.push(`${prefix} needs a nonempty reason`);
          continue;
        }
      }
      if (measuredIds.has(m.motorId)) {
        problems.push(`${mn.partNo}: ${m.designation} is named in measured entries more than once`);
        continue;
      }
      measuredIds.add(m.motorId);
      const exitIn = mn.exitDiameterIn;
      const throatIn = mn.throatDiameterIn;
      const measuredNote = `Measured from the hardware by ${mn.measuredBy} on ${mn.measuredOn}`;
      const replacementNote = published?.exitDiameterIn == null
        ? 'supplies the exit diameter missing from the published row'
        : 'replaces the published figure';
      rows.push({
        motorId: m.motorId,
        manufacturer: m.manufacturerAbbrev,
        designation: m.designation,
        catalogDesignation: m.designation,
        commonName: m.commonName,
        caseFamily: m.caseInfo ?? 'no case stated',
        casingDiameterMm: m.diameter,
        nozzlePartNo: mn.partNo,
        exitDiameterM: round6(inToM(exitIn)),
        exitDiameterIn: exitIn,
        ...(throatIn > 0
          ? { throatDiameterM: round6(inToM(throatIn)), throatDiameterIn: throatIn }
          : {}),
        exitSource: 'measured',
        exitConfidence: 'high',
        confidenceNote: published
          ? `${measuredNote}. This measurement on the part in hand ${replacementNote}. ${override.reason.trim()}`
          : `${measuredNote}, because ${mn.manufacturer} publish no figure for this motor. Not a published number.`,
        provenance: {
          lomDescription: `${mn.partNo} — measured exit ${exitIn} in`
            + (throatIn > 0 ? `, throat ${throatIn} in` : ''),
          matchedVia: m.designation,
          exitFrom: `Measured: ${mn.measuredBy}, ${mn.measuredOn}`,
          assemblyDrawings: [`Measured from the hardware (${mn.measuredBy}, ${mn.measuredOn})`],
          ...(published ? {
            replacesPublished: {
              ...(published.exitDiameterIn !== undefined ? { exitDiameterIn: published.exitDiameterIn } : {}),
              ...(published.throatDiameterIn !== undefined ? { throatDiameterIn: published.throatDiameterIn } : {}),
              exitSource: published.exitSource,
              exitConfidence: published.exitConfidence,
              ...(published.provenance?.exitFrom ? { exitFrom: published.provenance.exitFrom } : {}),
              reason: override.reason.trim(),
            },
          } : {}),
        },
      });
    }
  }
  return { rows, problems };
}

/**
 * Where each AeroTech document family sits under `docs/RCS Schematics`. The
 * extractor gives an assembly's `file` relative to ITS family's folder and
 * the nozzle and certification paths relative to the set root. The builder
 * uses the family folder when reporting a missing cited assembly.
 * `instructions` since 2026-10-01: a reload kit's instruction sheet
 * whose parts list build-nozzle-db.mjs transcribes (INSTRUCTION_SHEET_NOZZLES).
 */
export const ASSEMBLY_FOLDER = {
  reloadable: 'Motor Assembly Drawings',
  dms: 'DMS Motor Designs',
  instructions: 'Instructions',
};

/**
 * Every source document a build read, as `{ root, file }` — `root` 'rcs' for
 * the AeroTech set and 'loki' for `docs/Loki Data`. The helper's test checks
 * these paths. The builder derives `generated` from recorded evidence dates.
 *
 * Before 2026-09-22 the date was taken over the AeroTech set alone and joined
 * EVERY assembly to "Motor Assembly Drawings": the 51 DMS sheets (read since
 * 2026-09-13) were looked up in a folder they are not in, the lookup failed
 * silently, and the 21 Loki sheets were never looked at at all. So a rebuild
 * that took in either could not move the date. An unknown docFamily throws: a
 * third family must be given its folder here, not silently mis-joined.
 */
export function sourceDocuments(raw, lokiSheetFiles = []) {
  const assemblyPath = (a) => {
    const folder = ASSEMBLY_FOLDER[a.docFamily ?? 'reloadable'];
    if (!folder) throw new Error(`assembly ${a.file}: unknown docFamily "${a.docFamily}"`);
    return `${folder}/${a.file}`;
  };
  return [
    ...raw.assemblies.map((a) => ({ root: 'rcs', file: assemblyPath(a) })),
    ...raw.specPages.map((f) => ({ root: 'rcs', file: f.file })),
    ...raw.nozzleDrawings.map((f) => ({ root: 'rcs', file: f.file })),
    ...(raw.certNozzles ?? []).map((f) => ({ root: 'rcs', file: f.file })),
    ...lokiSheetFiles.map((file) => ({ root: 'loki', file })),
  ];
}
