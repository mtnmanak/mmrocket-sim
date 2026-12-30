#!/usr/bin/env node
/**
 * Merge RockSim component-library CSVs into the bundled
 * component-preset database (src/data/presets.json).
 *
 * Policy (project owner, 2026-07-03): OpenRocket data wins. RockSim rows that
 * duplicate an existing preset (same kind + manufacturer + part number, or same
 * kind + manufacturer + all primary dimensions within 2% and a compatible
 * shape, shape parameter and construction) are dropped. Rows with
 * the same part number but conflicting dimensions or profile are CONFLICTS: the
 * OpenRocket version is kept and the conflict is logged. Everything else is
 * appended with `"source": "rocksim"`.
 *
 * Pipeline order: this is the step straight after fetch-component-presets.mjs
 * (which overwrites presets.json); every step after it re-applies data a
 * regeneration wipes. The whole order lives in ONE place, CLAUDE.md
 * "REGENERATION ORDER" — this header used to carry its own three-step copy,
 * which had drifted to omit the CW tubes, the Fruity Chutes merge and the
 * curations.
 *
 * CSV format notes (verified against OpenRocket 24.12
 * info.openrocket.core.preset.loader.* and empirically against known parts):
 *  - Fields never contain commas; naive comma splitting is correct. Double
 *    quotes are Excel-style when balanced but frequently unbalanced/stray, so
 *    quotes are only stripped when they wrap a whole field ("" -> ").
 *  - "Units" column applies to every length in the row: 0 or "in."/"in" =
 *    inches, 1 or "mm" = millimeters, blank/"?" = inches (OpenRocket's
 *    assumption). Checked: Estes BT-20 coupler 16.5 mm ID rows carry 1/mm;
 *    LOC 5.38" style rows carry 0.
 *  - "Mass Units" column: 0 or "oz." = ounces, 1 = pounds, 2 or "g" = grams,
 *    3 = kilograms (RockSim mass-unit codes). Checked: Apogee CR 10-13 paper
 *    ring mass 0.11 with code 2 matches its ~0.12 g geometric mass; Estes
 *    BNC-50K balsa cone mass 0.13 with code 0 matches ~3.7 g (0.13 oz), not
 *    0.13 g. A mass of 0, blank or "?" means "not cataloged" (OpenRocket's
 *    MassColumnParser does the same) and is omitted.
 *  - Nose/transition shape codes (RockSimNoseConeCode): 0=CONICAL, 1=OGIVE,
 *    2=ELLIPSOID (RockSim "parabolic"), 3=ELLIPSOID, 4=POWER, 5=PARABOLIC,
 *    6=HAACK; blank=CONICAL. Thickness 0/blank means a solid (filled) part.
 *
 * Usage: node packages/app/scripts/merge-rocksim-parts.mjs [--dry-run] [--csv-dir <path>] [--json <path>]
 * `--json` writes the merge report there as well as to the console.
 *
 * The CSVs are third-party RockSim component libraries and are NOT kept in this
 * repository. Point the script at your own copy with --csv-dir, or set
 * ROCKSIM_PARTS_DIR. Its output — src/data/presets.json — is committed, so this
 * is a maintenance tool: nothing in the build needs it to run.
 *
 * TESTABLE since 2026-09-22 (audit): the merge used to run at module top level,
 * so the unit tables that write shipped masses and lengths could not be pinned.
 * The work is now `main()`, run only when this file is the entry point, and
 * merge-rocksim-parts.test.mjs pins the tables and drives the merge on
 * synthetic CSVs.
 */

import { isMain } from '../../../scripts/is-main.mjs';
import { atomicWriteFileSync } from './atomic-write.mjs';
import { parseArgs } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DISPLAY, mfrDisplay, mfrKey, partKey, spellingConflicts } from './manufacturers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..', '..', '..');
const PRESETS_PATH = path.join(REPO, 'packages', 'app', 'src', 'data', 'presets.json');

// ---------------------------------------------------------------- units

export const IN = 0.0254; // m
export const MM = 0.001; // m
export const OZ = 0.028349523125; // kg
export const LB = 0.45359237; // kg

/** Length unit factor for a row's "Units" cell (meters per unit). */
export function lengthFactor(u) {
  const t = (u ?? '').trim().toLowerCase();
  if (['', '?', '0', 'in', 'in.'].includes(t)) return IN;
  if (t === '1' || t === 'mm') return MM;
  return null; // unknown -> row flagged
}

/** Mass unit factor for a "Mass Units" cell (kg per unit). */
export function massFactor(u) {
  const t = (u ?? '').trim().toLowerCase().replace(/\./g, '');
  if (t === '0' || t === 'oz') return OZ;
  if (t === '1' || t === 'lb') return LB;
  if (t === '2' || t === 'g') return 0.001;
  if (t === '3' || t === 'kg') return 1;
  return null;
}

/** To 0.1 micrometre / 0.1 milligram. It was called `round6` and rounds to SEVEN decimals. */
export const round7 = (v) => Math.round(v * 1e7) / 1e7;

// ---------------------------------------------------------------- CSV

export function parseCsv(file) {
  const text = fs.readFileSync(file, 'latin1');
  return text
    .split(/\r?\n/)
    .map((line, index) => ({ line, lineNo: index + 1 }))
    .filter(({ line }) => line.trim().length > 0)
    .map(({ line, lineNo }) => ({
      lineNo,
      cells: line.split(',').map((f) => {
        let s = f.trim();
        if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
          s = s.slice(1, -1).replace(/""/g, '"');
        }
        return s.trim();
      }),
    }));
}

export const num = (s) => {
  const t = (s ?? '').trim();
  if (t === '' || t === '?') return undefined;
  const v = Number(t);
  return Number.isFinite(v) ? v : undefined;
};

// ---------------------------------------------------------------- materials

// RockSim material name (lowercased) -> app built-in material (materials.ts).
// Only clearly-equivalent mappings; anything else is omitted (the CSVs carry
// no density, and most rows have an explicit mass which acts as an override).
const BULK_MAP = {
  balsa: ['Balsa', 170],
  birch: ['Birch', 670],
  fiberglass: ['Fiberglass', 1850],
  'g10 (pml 0.062")': ['Fiberglass', 1850],
  'g10 fiberglass': ['Fiberglass', 1850],
  'kraft phenolic': ['Kraft phenolic', 950],
  'blue tube': ['Blue tube', 1300],
  polycarbonate: ['Polycarbonate (Lexan)', 1200],
  aluminum: ['Aluminum', 2700],
  'aluminum (al)': ['Aluminum', 2700],
  brass: ['Brass', 8600],
  delrin: ['Delrin', 1420],
  'delrin plastic': ['Delrin', 1420],
  styrofoam: ['Styrofoam (generic EPS)', 20],
  maple: ['Maple', 755],
  'maple (hard)': ['Maple', 755],
  polystyrene: ['Polystyrene', 1050],
  'polystyrene ps': ['Polystyrene', 1050],
  plywood: ['Plywood (birch)', 630],
  'aircraft plywood (birch)': ['Plywood (birch)', 630],
  'aircraft plywood (loc)': ['Plywood (birch)', 630],
  paper: ['Paper (office)', 820],
  cardstock: ['Cardboard', 680],
  cardboard: ['Cardboard', 680],
  pvc: ['PVC', 1390],
  'quantum tubing': ['Quantum tubing', 1050],
};

const SURFACE_MAP = {
  'rip stop nylon': ['Ripstop nylon', 0.067],
  'ripstop nylon': ['Ripstop nylon', 0.067],
  '4oz. ripstop nylon': ['Ripstop nylon', 0.067],
  mylar: ['Mylar', 0.021],
  'polyethylene ldpe': ['Polyethylene (thin)', 0.015],
  // Semroc PN-xx rows say 'G10 (PML 0.062")' for a *nylon* chute canopy —
  // obviously bogus source data; the description wins.
  'g10 (pml 0.062")': ['Ripstop nylon', 0.067],
};

const LINE_MAP = {
  '1/16 in. braided nylon': ['Braided nylon (2 mm, 1/16 in)', 0.001],
  // Apogee 29500 carpet string is a light braided line; nearest built-in.
  'carpet string (apogee 29500)': ['Braided nylon (2 mm, 1/16 in)', 0.001],
  // 30 lb test ~ Kevlar thread size 138 (130 N). Name copied exactly
  // (double space) from materials.ts.
  '30 lb. kevlar': ['Kevlar thread 138  (0.4 mm, 1/64 in)', 0.00014808],
};

const unmappedMaterials = new Map(); // name -> count, for one run's report (main() clears it)

export function mapMaterial(name, table, type) {
  const key = (name ?? '').trim().toLowerCase();
  if (!key || key === 'material') return undefined;
  let hit = Object.hasOwn(table, key) ? table[key] : undefined;
  // G10 spellings vary ('G10 (PML 0.062")', 'G10 (PML 0.062in)', 'G10
  // fiberglass'); as a BULK material they are all fiberglass laminate.
  if (!hit && type === 'BULK' && key.startsWith('g10')) hit = ['Fiberglass', 1850];
  if (hit) return { name: hit[0], type, density: hit[1] };
  unmappedMaterials.set(name.trim(), (unmappedMaterials.get(name.trim()) ?? 0) + 1);
  return undefined; // no density in the CSVs -> omit entirely (per policy)
}

// ---------------------------------------------------------------- manufacturers

// ONE shared table (scripts/manufacturers.mjs). This file used to carry its own
// 18-entry map, which was MISSING `semrocastronautics` — so SEMROC and "SEMROC
// Astronautics" fell into two buckets, the rocksim rows never met their
// desktop-24.12 twins, and six duplicate parts were appended rather than
// deduped. That is the mechanism behind the owner's "double counted" report.
const mfgKey = mfrKey;

// The part-number key is the SHARED one too (audit 2026-09-22). This file kept
// a private `normPart` that stripped only spaces and hyphens, so it disagreed
// with `presetKey` — the key every other pipeline step dedupes and corrects by —
// on every other punctuation mark: "BT-20.5" and "BT205" were two parts here and
// one everywhere else. `partKey` keeps `+`, which is what separates SEMROC's
// BT-2+ from BT-2.
const normPart = partKey;

/**
 * The manufacturer string a merged row is filed under. A ruled DISPLAY spelling
 * wins; failing that, the catalogue's own spelling for the same maker; failing
 * that, the CSV's. Until 2026-09-22 the second step was unreachable — it sat
 * behind `mfrDisplay(...)`, which never returns an empty string — so a maker
 * with no DISPLAY entry kept the RockSim spelling even where the catalogue
 * already spelt it another way, and the two spellings met only at deploy, in
 * a test.
 */
export function displayFor(manufacturer, catalogueSpelling) {
  const key = mfgKey(manufacturer);
  if (Object.hasOwn(DISPLAY, key)) return mfrDisplay(manufacturer);
  return catalogueSpelling.get(key) ?? manufacturer;
}

// ---------------------------------------------------------------- shape

export function mapShape(s) {
  const t = (s ?? '').trim().toLowerCase();
  const codes = { 0: 'CONICAL', 1: 'OGIVE', 2: 'ELLIPSOID', 3: 'ELLIPSOID', 4: 'POWER', 5: 'PARABOLIC', 6: 'HAACK' };
  if (Object.hasOwn(codes, t)) return codes[t];
  if (t === '' || t === 'conical' || t === 'cone' || t === 'conic') return 'CONICAL';
  if (t === 'ogive') return 'OGIVE';
  if (t === 'elliptical') return 'ELLIPSOID';
  if (t === 'parabolic') return 'ELLIPSOID';
  if (t === 'sears-haack') return 'HAACK';
  if (t === 'power-series' || t === 'ps') return 'POWER';
  return undefined;
}

// ---------------------------------------------------------------- file specs

// Column indices are 0-based; verified against each file's header row and
// against OpenRocket's loader column names.
export const FILES = [
  {
    file: 'Body_tubeDATA.CSV', kind: 'BodyTube',
    // Mfg, Part, Desc, Units, ID, OD, Length, Material, Engine, MassUnits, Mass
    parse: (r, f, invalidMassUnit) => ({
      insideDiameter: dim(r[4], f), outsideDiameter: dim(r[5], f), length: dim(r[6], f),
      material: mapMaterial(r[7], BULK_MAP, 'BULK'), mass: massOf(r[10], r[9], invalidMassUnit),
    }),
  },
  {
    file: 'BulkheadDATA.CSV', kind: 'BulkHead',
    // Mfg, Part, Desc, Units, ID, OD, Length, Material, CG, CG Units, Mass, Autosize
    parse: (r, f, invalidMassUnit) => ({
      outsideDiameter: dim(r[5], f), length: dim(r[6], f),
      material: mapMaterial(r[7], BULK_MAP, 'BULK'), mass: massOf(r[10], r[9], invalidMassUnit),
    }),
  },
  {
    file: 'CRDATA.CSV', kind: 'CenteringRing',
    // Mfg, Part, Desc, Units, ID, OD, Length, Material, CG, MassUnits, Mass, AutoSize
    parse: (r, f, invalidMassUnit) => ({
      insideDiameter: dim(r[4], f), outsideDiameter: dim(r[5], f), length: dim(r[6], f),
      material: mapMaterial(r[7], BULK_MAP, 'BULK'), mass: massOf(r[10], r[9], invalidMassUnit),
    }),
  },
  {
    file: 'EBDATA.CSV', kind: 'EngineBlock',
    parse: (r, f, invalidMassUnit) => ({
      insideDiameter: dim(r[4], f), outsideDiameter: dim(r[5], f), length: dim(r[6], f),
      material: mapMaterial(r[7], BULK_MAP, 'BULK'), mass: massOf(r[10], r[9], invalidMassUnit),
    }),
  },
  {
    file: 'LaunchLugDATA.CSV', kind: 'LaunchLug',
    // Mfg, Part, Desc, Units, ID, OD, Length, Material, CG Loc, MassUnits, Mass
    parse: (r, f, invalidMassUnit) => ({
      insideDiameter: dim(r[4], f), outsideDiameter: dim(r[5], f), length: dim(r[6], f),
      material: mapMaterial(r[7], BULK_MAP, 'BULK'), mass: massOf(r[10], r[9], invalidMassUnit),
    }),
  },
  {
    file: 'TubeCouplerDATA.CSV', kind: 'TubeCoupler',
    // Header says "Mass Units,CG,Mass" but the data is actually CG, unit
    // string (always "g"), Mass — verified against ARR couplers whose CG cell
    // is half the row's length.
    parse: (r, f, invalidMassUnit) => ({
      insideDiameter: dim(r[4], f), outsideDiameter: dim(r[5], f), length: dim(r[6], f),
      material: mapMaterial(r[7], BULK_MAP, 'BULK'), mass: massOf(r[10], r[9], invalidMassUnit),
    }),
  },
  {
    file: 'NoseconeDATA.CSV', kind: 'NoseCone',
    // Mfg, Part, Desc, Units, Length, Outer Dia, L/D, Insert Length, Insert OD,
    // Thickness, Shape, Config, Material, CG Loc, Mass Units, Mass, Base Ext
    parse: (r, f, invalidMassUnit) => {
      const p = {
        length: dim(r[4], f), outsideDiameter: dim(r[5], f),
        shoulderLength: dim(r[7], f), shoulderDiameter: dim(r[8], f),
        shape: mapShape(r[10]),
        material: mapMaterial(r[12], BULK_MAP, 'BULK'), mass: massOf(r[15], r[14], invalidMassUnit),
      };
      const th = dim(r[9], f);
      if (th === undefined || th === 0) p.filled = true; else p.thickness = th;
      return p;
    },
  },
  {
    file: 'TransitionDATA.CSV', kind: 'Transition',
    // Mfg, Part, Desc, Units, Front Insert Len, Front Insert OD, Front OD,
    // Length, Rear OD, Core Dia, Rear Insert Len, Rear Insert OD, Thickness,
    // Config, Material, CG Loc, Mass Units, Mass, Shape, ...
    parse: (r, f, invalidMassUnit) => {
      const p = {
        foreShoulderLength: dim(r[4], f), foreShoulderDiameter: dim(r[5], f),
        foreOutsideDiameter: dim(r[6], f), length: dim(r[7], f),
        aftOutsideDiameter: dim(r[8], f),
        aftShoulderLength: dim(r[10], f), aftShoulderDiameter: dim(r[11], f),
        shape: mapShape(r[18]),
        material: mapMaterial(r[14], BULK_MAP, 'BULK'), mass: massOf(r[17], r[16], invalidMassUnit),
      };
      const th = dim(r[12], f);
      if (th === undefined || th === 0) p.filled = true; else p.thickness = th;
      return p;
    },
  },
  {
    file: 'ParachuteDATA.CSV', kind: 'Parachute',
    // Mfg, Part, Desc, Units, n sides, OD, ID, Shroud Count, Shroud Len,
    // Shroud Material, Chute Thickness, Chute Material, Mass Units, Mass, CG, Cd
    parse: (r, f, invalidMassUnit) => ({
      sides: num(r[4]) || undefined,
      diameter: dim(r[5], f),
      lineCount: num(r[7]) || undefined,
      lineLength: dim(r[8], f),
      lineMaterial: mapMaterial(r[9], LINE_MAP, 'LINE'),
      material: mapMaterial(r[11], SURFACE_MAP, 'SURFACE'),
      mass: massOf(r[13], r[12], invalidMassUnit),
    }),
  },
  {
    file: 'StreamerDATA.CSV', kind: 'Streamer',
    // Mfg, Part, Desc, Units, Length, Width, Thickness, Count, Material
    // (+ optional trailing CG, mass-unit string, Mass on 12-column rows)
    parse: (r, f, invalidMassUnit) => ({
      length: dim(r[4], f), width: dim(r[5], f), thickness: dim(r[6], f) || undefined,
      material: mapMaterial(r[8], SURFACE_MAP, 'SURFACE'),
      mass: r.length >= 12 ? massOf(r[11], r[10], invalidMassUnit) : undefined,
    }),
  },
];

const SKIPPED_FILES = ['FinsDATA.CSV', 'FinsDATA1.CSV', 'Fins3DATA.CSV', 'MotorRetainerDATA.CSV', 'GRAPHS.CSV'];

// Primary dimensions per kind, used for dimension-based dedup and conflicts.
export const PRIMARY_DIMS = {
  BodyTube: ['insideDiameter', 'outsideDiameter', 'length'],
  TubeCoupler: ['insideDiameter', 'outsideDiameter', 'length'],
  EngineBlock: ['insideDiameter', 'outsideDiameter', 'length'],
  CenteringRing: ['insideDiameter', 'outsideDiameter', 'length'],
  LaunchLug: ['insideDiameter', 'outsideDiameter', 'length'],
  BulkHead: ['outsideDiameter', 'length'],
  NoseCone: ['outsideDiameter', 'length'],
  Transition: ['foreOutsideDiameter', 'aftOutsideDiameter', 'length'],
  Parachute: ['diameter', 'lineCount'],
  Streamer: ['length', 'width'],
};

const SHOULDER_DIMS = {
  NoseCone: ['shoulderLength', 'shoulderDiameter'],
  Transition: ['foreShoulderLength', 'foreShoulderDiameter', 'aftShoulderLength', 'aftShoulderDiameter'],
};

// Fields start at column 4. Null marks a column the parser does not read.
const DATA_HEADERS = {
  NoseCone: ['length', 'outer dia', 'l/d ratio', 'insert length', 'insert od', 'thickness', 'shape',
    null, 'material', null, 'mass units', 'mass'],
  Transition: ['front insert len', 'front insert od', 'front od', 'length', 'rear od', 'core dia',
    'rear insert len', 'rear insert od', 'thickness', null, 'material', null, 'mass units', 'mass', 'shape'],
  Parachute: ['n sides', 'od', 'id', 'shroud count', 'shroud len', 'shroud material', null, 'chute material',
    'mass units', 'mass'],
  Streamer: ['length', 'width', 'thickness', null, 'material'],
};

function validHeader(header, rows, kind) {
  const labels = header.map(s => s.toLowerCase().replace(/\./g, '').replace(/^massunits$/, 'mass units'));
  const [manufacturer, part, desc, units, ...data] = labels;
  const expected = DATA_HEADERS[kind] ?? ['id', 'od', 'length', 'material'];
  const identifiersValid = ['mfg', 'manufacturer'].includes(manufacturer) && ['part', 'part no'].includes(part)
    && (['desc', 'description'].includes(desc) || (kind === 'TubeCoupler' && desc === 'couplers'))
    && units === 'units';
  if (!identifiersValid || !expected.every((name, i) => name === null || data[i] === name)) return false;
  if (kind === 'Streamer') {
    // The legacy export repeats Material over CG and leaves its optional mass pair unnamed.
    if (!labels[10] && !labels[11]) return labels[9] === 'material' || rows.every(row => row.cells.length < 12);
    return labels[10] === 'mass units' && labels[11] === 'mass';
  }
  if (Object.hasOwn(DATA_HEADERS, kind)) return true;

  // These exports omit or mislabel the pair even though the data uses fixed positions.
  if ((kind === 'BodyTube' || kind === 'CenteringRing') && labels[9] === '' && labels[10] === '') return true;
  if (kind === 'BulkHead' && labels[9] === 'cg units') return labels[10] === 'mass';
  if (kind === 'TubeCoupler' && labels[8] === 'mass units' && labels[9] === 'cg') return labels[10] === 'mass';
  return labels[9] === 'mass units' && labels[10] === 'mass';
}

function addAlias(preset, partNo) {
  if (!preset.altPartNos?.some(alias => normPart(alias) === normPart(partNo))) {
    preset.altPartNos = [...(preset.altPartNos ?? []), partNo].sort();
  }
}

function descriptionKeyed(preset, description) {
  const key = normPart(description);
  return key && normPart(preset.partNo) === key && normPart(preset.description) === key;
}

// Per-row helpers bound to the row's length factor.
export function dim(cell, factor) {
  const v = num(cell);
  if (v === undefined || v < 0) return undefined;
  const m = round7(v * factor);
  return m === 0 ? undefined : m;
}

export function massOf(massCell, unitCell, invalidUnit = () => {}) {
  const v = num(massCell);
  if (v === undefined || v <= 0) return undefined;
  const f = massFactor(unitCell);
  if (f === null) {
    invalidUnit(`invalid mass unit ${JSON.stringify(unitCell ?? '')} for listed mass ${v}`);
    return undefined;
  }
  return round7(v * f);
}

function canonicalOutput(file) {
  const absolute = path.resolve(file);
  // Resolve existing junctions/symlinks, including the parent of a new report.
  return fs.existsSync(absolute) ? fs.realpathSync(absolute)
    : path.join(fs.existsSync(path.dirname(absolute)) ? fs.realpathSync(path.dirname(absolute)) : path.dirname(absolute),
      path.basename(absolute));
}

const close = (a, b, tol = 0.02) =>
  Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b));

const PROFILE_KINDS = new Set(['NoseCone', 'Transition']);
const construction = p => p.filled === true ? 'solid'
  : p.filled === false || p.thickness > 0 ? 'hollow' : undefined;
const compatibleProfile = (kind, a, b) => !PROFILE_KINDS.has(kind)
  || (a.shape !== undefined && a.shape === b.shape
    && a.shapeParameter === b.shapeParameter
    && construction(a) !== undefined && construction(a) === construction(b)
    && (a.thickness === undefined || b.thickness === undefined || close(a.thickness, b.thickness)));

// ---------------------------------------------------------------- main

/**
 * Returns 0 for a completed merge or dry run, and 1 for missing or invalid
 * CSV input or a manufacturer spelling conflict. A refusal writes nothing.
 */
export function main({
  argv = process.argv,
  csvDir,
  presetsPath = PRESETS_PATH,
  dryRun,
  jsonOut,
} = {}) {
  try {
    const { values, tokens } = parseArgs({ args: argv.slice(2), tokens: true,
      options: { 'csv-dir': { type: 'string' }, json: { type: 'string' }, 'dry-run': { type: 'boolean' } } });
    for (const token of tokens) {
      if (token.value !== undefined && !token.value.trim()) throw new Error(`--${token.name} requires a value`);
    }
    csvDir ??= values['csv-dir'] ?? process.env.ROCKSIM_PARTS_DIR ?? '';
    dryRun ??= values['dry-run'] ?? false;
    jsonOut ??= values.json;
  } catch (error) {
    console.error(`${error.message}\nOptions: --csv-dir <path>, --dry-run, --json <path>`);
    return 4;
  }
  if (jsonOut && !path.relative(canonicalOutput(presetsPath), canonicalOutput(jsonOut))) {
    console.error('--json must name a file other than the catalogue. Options: --csv-dir <path>, --dry-run, --json <path>');
    return 4;
  }
  if (jsonOut) {
    const destination = canonicalOutput(jsonOut);
    const inputs = [...FILES.map(({ file }) => file), ...SKIPPED_FILES];
    if (inputs.some(file => !path.relative(canonicalOutput(path.join(csvDir, file)), destination))) {
      console.error('--json must name a file other than a RockSim source CSV.');
      return 4;
    }
  }
  unmappedMaterials.clear();
  const db = JSON.parse(fs.readFileSync(presetsPath, 'utf8'));

  // Index existing presets by kind|mfgKey; remember canonical display names.
  const existingIndex = new Map();
  const displayName = new Map();
  for (const p of db.presets) {
    const key = `${p.kind}|${mfgKey(p.manufacturer)}`;
    if (!existingIndex.has(key)) existingIndex.set(key, []);
    existingIndex.get(key).push(p);
    const mk = mfgKey(p.manufacturer);
    if (!displayName.has(mk)) displayName.set(mk, p.manufacturer);
  }

  const report = {
    perFile: {},
    conflicts: [],
    duplicatesByDims: [],
    suspiciousMasses: [],
    added: [],
    badRows: [],
  };

  const newPresets = [];
  const addedIndex = new Map(); // intra-run dedup: kind|mfgKey|normPart|dims

  if (!csvDir || !fs.existsSync(csvDir)) {
    const where = csvDir
      ? `  Configured directory does not exist: ${csvDir}`
      : '  No directory is configured.';
    console.error(`RockSim component-library CSVs not found.
${where}

These are third-party libraries and are not kept in this repository.
Point the script at your own copy:
  --csv-dir <path>            (this run only)
  ROCKSIM_PARTS_DIR=<path>    (environment)

The merged result (src/data/presets.json) is already committed — you only
need this to regenerate it.`);
    return 1;
  }

  for (const spec of FILES) {
    const file = path.join(csvDir, spec.file);
    if (!fs.existsSync(file)) {
      console.error(`${spec.file}: required RockSim CSV is missing from ${csvDir}. Nothing was written.`);
      return 1;
    }
    const [header, ...rows] = parseCsv(file);
    if (!rows.length || !validHeader(header.cells, rows, spec.kind)) {
      console.error(`${spec.file}: expected a RockSim header and data rows. Nothing was written.`);
      return 1;
    }
    const stats = { parsed: 0, skipped: 0, duplicates: 0, conflicts: 0, added: 0 };
    report.perFile[spec.file] = stats;
    const dims = PRIMARY_DIMS[spec.kind];
    const shoulders = SHOULDER_DIMS[spec.kind] ?? [];

    for (const { cells: r, lineNo } of rows) {
      const location = `${spec.file} line ${lineNo}`;
      const manufacturer = (r[0] ?? '').trim();
      // Some rows (ProLine CRs, Madcow fiberglass couplers/cones) have no part
      // number but a perfectly good description — the description IS the
      // catalog identifier there, so use it.
      let stockNumber = (r[1] ?? '').trim();
      const description = (r[2] ?? '').trim();
      const maker = mfgKey(manufacturer);
      // These two Quest listings put the maker in Part No. and the desktop model in Description.
      // The other Quest stutters have explicit downstream curations.
      if (spec.kind === 'NoseCone' && maker === 'quest' && normPart(stockNumber) === 'quest'
        && ['pnc15', 'pnc20'].includes(normPart(description))) stockNumber = description;
      const partNo = stockNumber || description;
      const factor = lengthFactor(r[3]);
      if (partNo.toLowerCase() === 'test') {
        stats.skipped++;
        report.badRows.push(`${location}: ${manufacturer} "${partNo}" (test row in source data)`);
        continue;
      }
      if (!manufacturer || !partNo || r.length < 7 || factor === null) {
        stats.skipped++;
        report.badRows.push(`${location}: ${JSON.stringify(r.slice(0, 4))} (missing mfg/partNo or bad units)`);
        continue;
      }
      if (spec.kind === 'LaunchLug' && /\brail\s+buttons?\b/i.test(description)) {
        stats.skipped++;
        report.badRows.push(`${location}: ${manufacturer} ${partNo} (rail button, no matching preset kind)`);
        continue;
      }
      const negativeIndex = r.findIndex((cell, index) => index >= 4 && num(cell) < 0);
      if (negativeIndex !== -1) {
        stats.skipped++;
        report.badRows.push(`${location}: ${manufacturer} ${partNo} (negative value in column ${negativeIndex + 1})`);
        continue;
      }
      const fields = spec.parse(r, factor, message => {
        const diagnostic = `${location}: ${message}`;
        report.badRows.push(diagnostic);
        console.warn(diagnostic);
      });
      const { insideDiameter = 0, outsideDiameter, length } = fields;
      if (fields.insideDiameter !== undefined && outsideDiameter !== undefined && insideDiameter >= outsideDiameter) {
        stats.skipped++;
        report.badRows.push(`${location}: ${manufacturer} ${partNo} (inside diameter must be smaller than outside diameter)`);
        continue;
      }
      const usable = spec.kind === 'LaunchLug'
        ? length > 0 && outsideDiameter > 0
        : dims.some(d => typeof fields[d] === 'number' && fields[d] > 0);
      if (!usable) {
        stats.skipped++;
        report.badRows.push(`${location}: ${manufacturer} ${partNo} (no usable dimensions)`);
        continue;
      }
      stats.parsed++;

      const key = `${spec.kind}|${maker}`;
      const candidates = existingIndex.get(key) ?? [];
      const npart = normPart(partNo);

      // 1. Same part number?
      const samePart = candidates.find((p) => normPart(p.partNo) === npart);
      if (samePart) {
        const comparable = [...dims, ...shoulders].filter(
          (d) => typeof fields[d] === 'number' && typeof samePart[d] === 'number',
        );
        const mismatched = comparable.filter((d) => !close(fields[d], samePart[d]));
        if (PROFILE_KINDS.has(spec.kind)) {
          if (fields.shape !== samePart.shape) mismatched.push('shape');
          if (fields.shapeParameter !== samePart.shapeParameter) mismatched.push('shapeParameter');
          if (construction(fields) !== construction(samePart)) mismatched.push('filled');
          if (fields.thickness !== undefined && samePart.thickness !== undefined
            && !close(fields.thickness, samePart.thickness)) mismatched.push('thickness');
        }
        if (mismatched.length === 0) {
          stats.duplicates++;
        } else {
          stats.conflicts++;
          report.conflicts.push({
            kind: spec.kind, manufacturer, partNo,
            fields: mismatched.map((d) => ({ dim: d, openrocket: samePart[d], rocksim: fields[d] })),
          });
        }
        continue;
      }

      // 2. Same dimensions under a different part number? (>=2 comparable dims)
      const dimensionMatches = candidates.filter((p) => {
        if (!compatibleProfile(spec.kind, fields, p)) return false;
        if (shoulders.some(d => Number.isFinite(fields[d]) && Number.isFinite(p[d]) && !close(fields[d], p[d]))) return false;
        const comparable = dims.filter(
          (d) => typeof fields[d] === 'number' && typeof p[d] === 'number',
        );
        return comparable.length >= 2 && comparable.every((d) => close(fields[d], p[d]));
      });
      // Prefer the matching PNC product over a geometrically identical Intellicone.
      const pmlNose = key === 'NoseCone|publicmissiles' && /^pnc\d+$/.test(npart)
        ? dimensionMatches.find(p => normPart(p.partNo) === `pml${npart}`) : undefined;
      const dimDup = pmlNose ?? dimensionMatches[0];
      if (dimDup) {
        stats.duplicates++;
        const relisted = dimDup.source === 'rocksim' && descriptionKeyed(dimDup, description);
        if (stockNumber && npart !== normPart(dimDup.partNo) && (pmlNose || relisted)) addAlias(dimDup, stockNumber);
        report.duplicatesByDims.push(
          `${spec.kind} ${manufacturer} ${partNo} == existing ${dimDup.manufacturer} ${dimDup.partNo}`,
        );
        continue;
      }

      // 3. Intra-run dedup: the RockSim files repeat parts — identical rows,
      // and rows re-listed with the catalog description shuffled into the
      // part-number column (or vice versa). A row is a duplicate if a
      // previously added row of this kind+manufacturer has the same primary
      // dimensions AND shares an identifier (part number or description).
      const identity = PROFILE_KINDS.has(spec.kind) ? [...dims, ...shoulders, 'shape', 'shapeParameter', 'filled', 'thickness'] : dims;
      const dimSig = identity.map((d) => fields[d] ?? '').join('|');
      const ids = [...new Set([npart, normPart(description)].filter(Boolean))];
      const sigs = ids.map((id) => `${key}|${id}|${dimSig}`);
      const addedDup = sigs.map(s => addedIndex.get(s)).find(Boolean);
      if (addedDup) {
        const addedPart = normPart(addedDup.partNo);
        if (key === 'NoseCone|madcow' && !stockNumber
          && npart !== addedPart && npart === normPart(addedDup.description)) {
          // Keep the established Madcow description key in either source order.
          addAlias(addedDup, addedDup.partNo);
          addedDup.partNo = partNo;
        } else if (stockNumber && npart !== addedPart && descriptionKeyed(addedDup, description)) {
          addAlias(addedDup, stockNumber);
        }
        stats.duplicates++;
        continue;
      }

      // Build the preset (existing display name wins so UI grouping stays clean).
      const preset = {
        kind: spec.kind,
        manufacturer: displayFor(manufacturer, displayName),
        partNo,
        description: description || partNo,
      };
      if (fields.material) preset.material = fields.material;
      if (fields.lineMaterial) preset.lineMaterial = fields.lineMaterial;
      if (fields.mass !== undefined) preset.mass = fields.mass;
      for (const [k, v] of Object.entries(fields)) {
        if (k === 'material' || k === 'lineMaterial' || k === 'mass') continue;
        if (v !== undefined && v !== null) preset[k] = v;
      }
      preset.source = 'rocksim';
      for (const s of sigs) addedIndex.set(s, preset);

      // Mass plausibility check for simple tube/disc geometries.
      if (preset.mass && preset.material?.type === 'BULK') {
        let vol;
        const { insideDiameter: id = 0, outsideDiameter: od, length: len } = preset;
        if (['BodyTube', 'TubeCoupler', 'EngineBlock', 'CenteringRing', 'LaunchLug'].includes(spec.kind) && od && len) {
          vol = (Math.PI / 4) * (od * od - id * id) * len;
        } else if (spec.kind === 'BulkHead' && od && len) {
          vol = (Math.PI / 4) * od * od * len;
        }
        if (vol) {
          const geo = vol * preset.material.density;
          const ratio = preset.mass / geo;
          if (ratio > 8 || ratio < 1 / 8) {
            report.suspiciousMasses.push(
              `${spec.kind} ${manufacturer} ${partNo}: catalog ${(preset.mass * 1000).toFixed(2)} g vs geometric ~${(geo * 1000).toFixed(2)} g (${preset.material.name})`,
            );
          }
        }
      }

      newPresets.push(preset);
      stats.added++;
    }
    if (stats.parsed === 0) {
      console.error(`${spec.file}: no usable RockSim part rows. Nothing was written.`);
      return 1;
    }
  }
  report.added = newPresets.map(p => `${p.kind} ${p.manufacturer} ${p.partNo}`);

  // ---------------------------------------------------------------- write

  // The guard fetch-component-presets.mjs runs on its own rows, run on the merged
  // set BEFORE the write (audit 2026-09-22): a second spelling of a maker used to
  // be caught only later, by a test at deploy, after presets.json had it.
  const conflicts = spellingConflicts([...db.presets, ...newPresets]);
  if (conflicts.length) {
    for (const c of conflicts) {
      console.error(`MANUFACTURER SPELLING CONFLICT "${c.key}": ${c.spellings.join(' / ')}`);
    }
    console.error(`Nothing was written. Add the spelling to ALIASES/DISPLAY in scripts/manufacturers.mjs.`);
    return 1;
  }
  if (!dryRun) {
    db.presets.push(...newPresets);
    db.count = db.presets.length;
    atomicWriteFileSync(presetsPath, JSON.stringify(db, null, 1) + '\n', 'utf8');
  }

  // ---------------------------------------------------------------- summary

  let totalParsed = 0, totalSkipped = 0, totalDup = 0, totalConf = 0, totalAdded = 0;
  console.log('file                      parsed skipped duplicates conflicts added');
  for (const [f, s] of Object.entries(report.perFile)) {
    console.log(
      f.padEnd(26) + String(s.parsed).padStart(6) + String(s.skipped).padStart(8) +
      String(s.duplicates).padStart(11) + String(s.conflicts).padStart(10) + String(s.added).padStart(6),
    );
    totalParsed += s.parsed; totalSkipped += s.skipped; totalDup += s.duplicates;
    totalConf += s.conflicts; totalAdded += s.added;
  }
  console.log('TOTAL'.padEnd(26) + String(totalParsed).padStart(6) + String(totalSkipped).padStart(8) +
    String(totalDup).padStart(11) + String(totalConf).padStart(10) + String(totalAdded).padStart(6));
  console.log(`\nSkipped files (no preset kind in our DB): ${SKIPPED_FILES.join(', ')}`);
  console.log(`Unmapped RockSim materials (presets emitted without material): ${
    [...unmappedMaterials.entries()].map(([n, c]) => `${n} (${c})`).join(', ') || 'none'}`);
  if (report.suspiciousMasses.length) {
    console.log('\nSuspicious masses:');
    for (const s of report.suspiciousMasses) console.log('  ' + s);
  }
  console.log(`\nPreset count: ${db.count}${dryRun ? ' (dry run, not written)' : ''}`);

  // Optional machine-readable dump: --json <path>
  if (jsonOut) {
    atomicWriteFileSync(
      jsonOut,
      JSON.stringify({ ...report, skippedFiles: SKIPPED_FILES, unmapped: [...unmappedMaterials.entries()] }, null, 2),
    );
  }
  return 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = main();
}
