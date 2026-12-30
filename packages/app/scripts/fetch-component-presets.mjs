#!/usr/bin/env node
/**
 * fetch-component-presets.mjs
 *
 * Downloads the OpenRocket component database (.orc files) from
 * github.com/openrocket/openrocket-database (orc/ directory, default branch;
 * the repo "openrocket/components" does not exist -- openrocket-database is
 * the canonical source of the .orc preset files),
 * parses each OpenRocketComponent XML file with a small tolerant parser,
 * converts every dimensional/mass/density value to SI, and writes the
 * bundled preset database to packages/app/src/data/presets.json.
 *
 * Plain Node ESM, no dependencies (uses global fetch, Node >= 18).
 *
 * Usage: node packages/app/scripts/fetch-component-presets.mjs [--allow-partial] [--allow-loss]
 *
 * ⚠ THIS SCRIPT OVERWRITES presets.json WHOLESALE, and it is only the FIRST of
 * several steps: every later step re-applies data this one wipes (the RockSim
 * rows, the Composite Warehouse tubes, the Fruity Chutes canopies, the
 * corrections and the curations). The order is kept in ONE place — CLAUDE.md,
 * "REGENERATION ORDER" — because the copies that used to sit in these headers
 * drifted: this one said "three-step pipeline", and following it lost 26 CW
 * tubes, 68 Fruity Chutes models and every curation.
 *
 * A PARTIAL DOWNLOAD WRITES NOTHING (audit 2026-09-22). A .orc file that failed
 * to download, or a skip rate over 5 %, used to be reported AFTER presets.json
 * had been overwritten — so a catalogue short a whole source file sat on disk,
 * and the later steps then reported their patches "already in place" against
 * rows that were simply missing. The decision now comes first: the run exits 2
 * with presets.json as it was, unless `--allow-partial` says a short catalogue
 * is wanted.
 *
 * The work is exported and runs only when this file is the entry point, so
 * fetch-component-presets.test.mjs pins the unit tables and drives main()
 * against a stubbed GitHub, never the network.
 */

import { isMain } from '../../../scripts/is-main.mjs';
import { atomicWriteFileSync } from './atomic-write.mjs';
import { mkdirSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { openrocketSrcRoot } from '../../../scripts/openrocket-src.mjs';
import { markupAttributes, markupTagEnd } from '../../../scripts/markup-scan.mjs';
import { dirname, join } from 'node:path';
import { mfrDisplay, mfrKey, presetKey, spellingConflicts, presetOrder } from './manufacturers.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, '..', 'src', 'data', 'presets.json');

const API_URL = 'https://api.github.com/repos/openrocket/openrocket-database/contents/orc';

/**
 * The DESKTOP app does not use the github orc/ set — it bundles its own,
 * richer database under core/.../datafiles/components/internal/ (e.g.
 * Fruity_Chutes_Enhanced.orc with 42 chutes, Spherachutes, Rocketman,
 * FlisKits, rail buttons...). We merge those in, deduped against the github
 * files (github wins on conflicts — it is the maintained source).
 */
/** The reference checkout lives outside this repo and sits somewhere different
 *  on every machine, so its location is configured rather than hard-coded:
 *  OPENROCKET_SRC, or openrocketSource in ~/.machine/machine.json. Null when
 *  none is set — the github orc/ set alone still produces a usable bundle, so
 *  this script degrades rather than failing.
 *
 *  '' when no reference checkout is configured — existsSync('') is false, so
 *  the desktop-internal merge simply skips and the github orc/ set stands alone.
 *  Resolved when main() runs, not at import. */
function desktopComponentsDir() {
  const srcRoot = openrocketSrcRoot();
  return srcRoot
    ? join(srcRoot, 'core', 'src', 'main', 'resources', 'datafiles', 'components', 'internal')
    : '';
}

/**
 * The desktop-internal files in NTFS's own order — names compared upper-cased,
 * code unit by code unit — rather than whatever order `readdirSync` returns.
 * Order matters here: the first definition of a material wins the pool, and the
 * first of two duplicate parts is the one kept. On the Windows machine that
 * generated the committed presets.json the two orders are the same (checked
 * 2026-09-22 on the 15 files of 24.12); on Linux or macOS `readdirSync` order
 * is the filesystem's, so an unsorted merge could regenerate a different file
 * from identical inputs (audit 2026-09-22).
 */
export const byNtfsName = (a, b) => {
  const x = a.toUpperCase();
  const y = b.toUpperCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

/** Manufacturer aliases (lowercased alphanumerics) so the same maker dedupes
 *  across sources: desktop-internal files spell names differently. */
// The alias table lives in ./manufacturers.mjs — ONE copy, imported by this
// script, apply-preset-corrections.mjs and merge-rocksim-parts.mjs. There used
// to be three, and merge-rocksim's was missing `semrocastronautics`, which is
// how 88 "SEMROC Astronautics" rows shipped alongside 1,693 "SEMROC".

/** Identity for dedupe across sources — shared, see ./manufacturers.mjs. */

// ---------------------------------------------------------------------------
// Unit conversion tables (everything -> SI)
// ---------------------------------------------------------------------------

export const LENGTH_UNITS = {
  m: 1,
  meter: 1,
  meters: 1,
  cm: 0.01,
  mm: 0.001,
  in: 0.0254,
  inch: 0.0254,
  'in/64': 0.0254, // OpenRocket uses 64 only when displaying fractional inches.
  ft: 0.3048,
};

export const MASS_UNITS = {
  kg: 1,
  g: 0.001,
  oz: 0.028349523125,
  lb: 0.45359237,
};

// Density conversion factors, keyed by material type then unit string.
export const DENSITY_UNITS = {
  BULK: {
    'kg/m3': 1,
    'kg/m^3': 1,
    'kg/dm3': 1000,
    'kg/dm^3': 1000,
    'g/cm3': 1000,
    'g/cm^3': 1000,
    'lb/ft3': 0.45359237 / Math.pow(0.3048, 3), // 16.01846...
    'lb/ft^3': 0.45359237 / Math.pow(0.3048, 3),
    'oz/in3': 0.028349523125 / Math.pow(0.0254, 3), // 1729.99...
    'oz/in^3': 0.028349523125 / Math.pow(0.0254, 3),
  },
  SURFACE: {
    'kg/m2': 1,
    'kg/m^2': 1,
    'kg/dm2': 100,
    'kg/dm^2': 100,
    'kg/cm2': 10_000,
    'kg/cm^2': 10_000,
    'g/cm2': 10,
    'g/cm^2': 10,
    'g/m2': 0.001,
    'g/m^2': 0.001,
    'oz/in2': 0.028349523125 / Math.pow(0.0254, 2),
    'oz/in^2': 0.028349523125 / Math.pow(0.0254, 2),
    'oz/ft2': 0.028349523125 / Math.pow(0.3048, 2),
    'oz/ft^2': 0.028349523125 / Math.pow(0.3048, 2),
    'lb/ft2': 0.45359237 / Math.pow(0.3048, 2),
    'lb/ft^2': 0.45359237 / Math.pow(0.3048, 2),
  },
  LINE: {
    'kg/m': 1,
    'kg/dm': 10,
    'kg/cm': 100,
    'g/m': 0.001,
    'g/cm': 0.1,
    'oz/in': 0.028349523125 / 0.0254,
    'oz/ft': 0.028349523125 / 0.3048,
    'lb/ft': 0.45359237 / 0.3048,
  },
};

// Component child elements that are lengths (converted with LENGTH_UNITS
// when a Unit attribute is present; unitless values are assumed SI already).
const LENGTH_FIELDS = new Set([
  'InsideDiameter', 'OutsideDiameter', 'InnerDiameter', 'OuterDiameter', 'Length', 'Diameter', 'Thickness',
  'AftOuterDiameter', 'AftShoulderDiameter', 'AftShoulderLength',
  'ForeOuterDiameter', 'ForeShoulderDiameter', 'ForeShoulderLength',
  // Names actually used in the openrocket-database .orc files:
  'AftOutsideDiameter', 'ForeOutsideDiameter', 'ShoulderDiameter', 'ShoulderLength',
  'Width', 'LineLength', 'PackedLength', 'PackedDiameter', 'SpillHoleDiameter', 'Height', 'BaseHeight', 'FlangeHeight',
  'ScrewHeight', 'ScrewMass', // ScrewMass handled as mass below; kept out of lengths at runtime
]);
LENGTH_FIELDS.delete('ScrewMass');

const MASS_FIELDS = new Set(['Mass', 'ScrewMass', 'NutMass']);

// Integer / plain-number fields (no unit conversion).
const COUNT_FIELDS = new Set(['Sides', 'LineCount', 'DragCoefficient']);

// String fields.
const STRING_FIELDS = new Set(['Shape', 'FinishMaterial']);

// Boolean fields.
const BOOL_FIELDS = new Set(['Filled']);

// A source row needs enough geometry to identify a usable preset. Optional
// dimensions, masses and materials are still read when the source provides them.
const TUBE_GEOMETRY = ['length', 'outsideDiameter'];
const HOLLOW_KINDS = new Set(['BodyTube', 'TubeCoupler', 'LaunchLug', 'EngineBlock', 'CenteringRing']);
const MINIMUM_GEOMETRY = new Map([
  ...['BodyTube', 'TubeCoupler', 'CenteringRing', 'EngineBlock', 'LaunchLug', 'BulkHead', 'NoseCone']
    .map(kind => [kind, TUBE_GEOMETRY]),
  ['Transition', ['length', 'foreOutsideDiameter', 'aftOutsideDiameter']],
  ['Parachute', ['diameter']],
  ['Streamer', ['length', 'width']],
  ['RailButton', ['height', 'outerDiameter']],
]);

// ---------------------------------------------------------------------------
// Tiny tolerant XML helpers
// ---------------------------------------------------------------------------

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function stripComments(xml) {
  const chunks = [];
  let kept = 0;
  for (let at = 0; at < xml.length;) {
    const start = xml.indexOf('<', at);
    if (start < 0) break;
    const cdata = xml.startsWith('<![CDATA[', start);
    const pi = xml.startsWith('<?', start);
    const comment = xml.startsWith('<!--', start);
    if (!cdata && !pi && !comment) { at = start + 1; continue; }
    const endToken = cdata ? ']]>' : pi ? '?>' : '-->';
    const end = xml.indexOf(endToken, start + (cdata ? 9 : pi ? 2 : 4));
    if (end < 0) throw new Error(`unclosed XML ${cdata ? 'CDATA' : pi ? 'processing instruction' : 'comment'}`);
    at = end + endToken.length;
    if (comment) { chunks.push(xml.slice(kept, start)); kept = at; }
  }
  chunks.push(xml.slice(kept));
  return chunks.join('');
}

/** Parse an attribute string like ` Unit="mm" Type="BULK"` into an object. */
function parseAttrs(attrString) {
  const attrs = Object.create(null);
  for (const [name, value] of markupAttributes(attrString)) attrs[name] = decodeEntities(value);
  return attrs;
}

/**
 * Extract the inner content of the first <tag>...</tag> in xml
 * (case-insensitive). Returns null if not found.
 */
function extractBlock(xml, tag) {
  for (const el of elementBlocks(xml, tag)) return el.body;
  return null;
}

function xmlSpan(xml, start) {
  const span = xml.startsWith('<![CDATA[', start) ? ['CDATA', ']]>', 9]
    : xml.startsWith('<!--', start) ? ['comment', '-->', 4]
      : xml.startsWith('<?', start) ? ['processing instruction', '?>', 2] : null;
  if (!span) return null;
  const end = xml.indexOf(span[1], start + span[2]);
  if (end < 0) throw new Error(`unclosed XML ${span[0]}`);
  return { kind: span[0], body: xml.slice(start + span[2], end), end: end + span[1].length };
}

/** Tag offsets always refer to the original text, never Unicode case folding. */
function* xmlTags(xml) {
  for (let at = 0; at < xml.length;) {
    const start = xml.indexOf('<', at);
    if (start < 0) return;
    const span = xmlSpan(xml, start);
    if (span) {
      at = span.end;
      continue;
    }
    const end = markupTagEnd(xml, start);
    if (end < 0) throw new Error('unclosed XML element');
    at = end + 1;
    const tag = /^<(\/?)([A-Za-z][\w:-]*)([\s\S]*)>$/.exec(xml.slice(start, at));
    if (tag) yield { start, end: at, closing: !!tag[1], tag: tag[2], tail: tag[3],
      selfClosing: tag[3].trimEnd().endsWith('/') };
  }
}

/** Each scan advances or refuses the first unclosed element, including nested names. */
export function* elementBlocks(xml, wanted) {
  const tags = xmlTags(xml);
  for (let next = tags.next(); !next.done; next = tags.next()) {
    const open = next.value;
    if (open.closing || (wanted && open.tag.toLowerCase() !== wanted.toLowerCase())) continue;
    const { tag, tail } = open;
    if (open.selfClosing) {
      yield { tag, attrs: parseAttrs(tail.slice(0, tail.lastIndexOf('/'))), body: '' };
      continue;
    }
    let depth = 1, close;
    for (let inner = tags.next(); !inner.done; inner = tags.next()) {
      const current = inner.value;
      if (current.tag.toLowerCase() !== tag.toLowerCase()) continue;
      if (current.closing) depth--;
      else if (!current.selfClosing) depth++;
      if (depth === 0) { close = current; break; }
    }
    if (!close) throw new Error(`unclosed XML element <${tag}>`);
    yield { tag, attrs: parseAttrs(tail), body: xml.slice(open.end, close.start) };
  }
}

function xmlText(body) {
  const chunks = [];
  let kept = 0;
  for (let at = 0; at < body.length;) {
    const start = body.indexOf('<', at);
    if (start < 0) break;
    const span = xmlSpan(body, start);
    if (!span) { at = start + 1; continue; }
    chunks.push(decodeEntities(body.slice(kept, start)));
    if (span.kind === 'CDATA') chunks.push(span.body);
    at = kept = span.end;
  }
  chunks.push(decodeEntities(body.slice(kept)));
  return chunks.join('').trim();
}

export function childElements(block) {
  return [...elementBlocks(block)].map(({ tag, attrs, body }) => ({ tag, attrs, text: xmlText(body) }));
}

// ---------------------------------------------------------------------------
// Value conversion
// ---------------------------------------------------------------------------

export function convertLength(value, unit, context) {
  if (!unit) return value; // no Unit attribute => already SI (meters)
  const f = Object.hasOwn(LENGTH_UNITS, unit.trim()) ? LENGTH_UNITS[unit.trim()] : undefined;
  if (f === undefined) throw new Error(`unknown length unit "${unit}" (${context})`);
  if (!Number.isFinite(value * f)) throw new Error(`non-finite length (${context})`);
  return value * f;
}

export function convertMass(value, unit, context) {
  if (!unit) return value; // already kg
  const key = unit.trim().toLowerCase();
  const f = Object.hasOwn(MASS_UNITS, key) ? MASS_UNITS[key] : undefined;
  if (f === undefined) throw new Error(`unknown mass unit "${unit}" (${context})`);
  if (!Number.isFinite(value * f)) throw new Error(`non-finite mass (${context})`);
  return value * f;
}

export function convertDensity(value, unitsOfMeasure, type, context) {
  const table = Object.hasOwn(DENSITY_UNITS, type) ? DENSITY_UNITS[type] : undefined;
  if (!table) throw new Error(`unknown material type "${type}" (${context})`);
  if (!unitsOfMeasure) return value; // already SI
  const key = unitsOfMeasure.trim().toLowerCase().replace(/\s+/g, '').replaceAll('²', '2').replaceAll('³', '3');
  const f = Object.hasOwn(table, key) ? table[key] : undefined;
  if (f === undefined) {
    throw new Error(`unknown density unit "${unitsOfMeasure}" for ${type} (${context})`);
  }
  if (!Number.isFinite(value * f)) throw new Error(`non-finite density (${context})`);
  return value * f;
}

function camel(tag) {
  return tag.charAt(0).toLowerCase() + tag.slice(1);
}

export function round(v) {
  // Trim float noise from unit conversion without losing real precision.
  return Number.parseFloat(v.toPrecision(12));
}

// ---------------------------------------------------------------------------
// .orc file parsing
// ---------------------------------------------------------------------------

/**
 * Parse the <Materials> section of one .orc file into a Map of
 * name -> { TYPE -> density(SI) }. Appends any problems to `warnings`.
 */
const NUMERIC_TOKEN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
export function numericToken(text) {
  return NUMERIC_TOKEN.test(text.trim()) ? Number(text.trim()) : NaN;
}

export function parseMaterials(xml, fileName, warnings) {
  const materials = new Map();
  const materialsBlock = extractBlock(xml, 'Materials');
  if (materialsBlock) {
    for (const { attrs, body } of elementBlocks(materialsBlock, 'Material')) {
      const kids = childElements(body);
      const get = (t) => kids.find((k) => k.tag.toLowerCase() === t.toLowerCase());
      try {
        const name = get('Name')?.text;
        const densEl = get('Density');
        const type = (get('Type')?.text || '').toUpperCase();
        if (!name || !densEl || !type) throw new Error('missing Name/Density/Type');
        const raw = numericToken(densEl.text);
        if (!Number.isFinite(raw)) throw new Error(`bad density "${densEl.text}"`);
        const uom = densEl.attrs.UnitsOfMeasure || attrs.UnitsOfMeasure;
        const density = round(convertDensity(raw, uom, type, `material "${name}" in ${fileName}`));
        if (!materials.has(name)) materials.set(name, {});
        materials.get(name)[type] = density;
      } catch (err) {
        warnings.push(`${fileName}: skipped material: ${err.message}`);
      }
    }
  }
  return materials;
}

/**
 * Parse the <Components> section of one .orc file.
 * Material densities are resolved from the file's own <Materials> first,
 * falling back to `globalMaterials` (materials pooled from all files, e.g.
 * generic_materials.orc). Returns { presets, skippedComponents, skippedFiles, warnings }.
 */
function orcSections(xml, fileName, warnings) {
  const refuse = message => {
    warnings.push(`${fileName}: ${message}`);
    return { componentsBlock: null, materials: new Map(), skippedFiles: 1 };
  };
  // Section fragments are supported, but a document root must be complete.
  // A cut just after Materials otherwise looks like a materials-only file.
  try {
    extractBlock(xml, 'OpenRocketComponent');
  } catch (err) {
    return refuse(`FILE SKIPPED: ${err.message}`);
  }
  const componentsBlock = extractBlock(xml, 'Components');
  let seenComponents = false;
  for (const tag of xmlTags(xml)) {
    if (tag.closing || tag.tag.toLowerCase() !== 'components') continue;
    if (seenComponents) return refuse('multiple <Components> sections');
    seenComponents = true;
  }
  const materials = parseMaterials(xml, fileName, warnings);
  const materialsOnly = ['generic_materials.orc', 'materials.orc'].includes(fileName.replace(/^desktop:/, ''))
    && materials.size > 0;
  if (componentsBlock === null || elementBlocks(componentsBlock).next().done) {
    warnings.push(`${fileName}: ${componentsBlock === null ? 'no' : 'empty'} <Components> section${componentsBlock === null ? ' found' : ''}`);
    // Only known materials-only sources may omit their component population.
    return { componentsBlock: null, materials, skippedFiles: materialsOnly ? 0 : 1 };
  }
  return { componentsBlock, materials, skippedFiles: 0 };
}

export function parseOrc(xml, fileName, globalMaterials, pooledDensities = new Map()) {
  const warnings = [];
  const presets = [];
  let skippedComponents = 0;
  const { componentsBlock, materials, skippedFiles } = orcSections(xml, fileName, warnings);
  if (componentsBlock === null) return { presets, skippedComponents, warnings, skippedFiles };
  const pooledDensity = (name, type, key, density, partNo) => {
    const alternatives = pooledDensities.get(JSON.stringify([key.toLowerCase(), type]));
    if (alternatives?.size > 1) {
      warnings.push(`${fileName}: "${partNo}" borrowed pooled material "${name}" (${type}); using ${density} from conflicting densities ${[...alternatives].join(', ')} (SI)`);
    }
    return density;
  };
  const lookupDensity = (name, type, partNo) => {
    let n = name;
    // A desktop-24.12 legacy .orc names a material by REFERENCE — "[material:X]"
    // — and its <Materials> block declares it under that same literal string, so
    // the plain lookup works. LOC's file wraps one reference twice,
    // "[material:[material:polystyrene PS]]", which matches nothing, and nine
    // rows shipped with no density until the 2026-09-05 audit's density screen
    // caught it. Peel one wrapper at a time and retry; case-fold on the last
    // try, since that file also disagrees with itself on "polystyrene".
    // The file's OWN declaration wins over another file's at every peel level, case-folded
    // included: once the shared database declared a "polystyrene PS" of its own (1049), the
    // peel reached that before the case-folded match to LOC's own "[material:Polystyrene PS]"
    // (1049.2093527), and the density correction's guard refused the run (2026-11-27).
    const foldedKey = (map, key) => [...map.keys()].find(x => x.toLowerCase() === key.toLowerCase() && map.get(x)?.[type] !== undefined);
    for (let tries = 0; tries < 3; tries++) {
      const hit = materials.get(n)?.[type] ?? materials.get(foldedKey(materials, n))?.[type];
      if (hit !== undefined) return hit;
      const pooled = globalMaterials.get(n)?.[type];
      if (pooled !== undefined) return pooledDensity(name, type, n, pooled, partNo);
      const m = /^\[material:(.*)\]$/.exec(n);
      if (!m) break;
      n = m[1];
    }
    const key = foldedKey(globalMaterials, n);
    return key === undefined ? undefined : pooledDensity(name, type, key, globalMaterials.get(key)[type], partNo);
  };

  // Top-level children of <Components> are the presets themselves.
  for (const { tag: kind, body } of elementBlocks(componentsBlock)) {
    const fields = childElements(body);
    try {
      const preset = { kind, manufacturer: '', partNo: '', description: '' };
      const dims = {};
      const conflicts = [];
      let material = null;
      let lineMaterial = null;
      const setMeasurement = (tag, value) => {
        const key = camel(tag);
        if (Object.hasOwn(dims, key) && dims[key] !== value) {
          conflicts.push(`conflicting <${tag}> values ${dims[key]} and ${value}${COUNT_FIELDS.has(tag) ? '' : ' (SI)'}; using the last`);
        }
        dims[key] = value;
      };

      for (const el of fields) {
        const tag = el.tag === 'CD' ? 'DragCoefficient' : el.tag;
        const unit = el.attrs.Unit;
        const ctx = `${kind} in ${fileName}`;

        // The desktop rail-button DTO ignores this parachute field.
        if (kind === 'RailButton' && tag === 'DragCoefficient') continue;
        if (tag === 'Manufacturer') preset.manufacturer = el.text;
        else if (tag === 'PartNumber') preset.partNo = el.text;
        else if (tag === 'Description') preset.description = el.text;
        else if (tag === 'Material' || tag === 'LineMaterial') {
          const type = (el.attrs.Type || 'BULK').toUpperCase();
          const name = el.text;
          const density = lookupDensity(name, type, preset.partNo || name);
          const mat = { name, type };
          if (density !== undefined) mat.density = density;
          else warnings.push(`${fileName}: ${kind} "${preset.partNo || name}": material "${name}" (${type}) not in <Materials>; density omitted`);
          if (tag === 'Material') material = mat;
          else lineMaterial = mat;
        } else if (MASS_FIELDS.has(tag)) {
          // Desktop's annotated nut mass uses a primitive double, which is zero for a blank value.
          const blankNutMass = kind === 'RailButton' && tag === 'NutMass' && el.text === '';
          const v = blankNutMass ? 0 : numericToken(el.text);
          if (!Number.isFinite(v)) throw new Error(`bad ${tag} "${el.text}"`);
          if (v < 0) throw new Error(`${tag} must be nonnegative`);
          setMeasurement(tag, round(convertMass(v, unit, ctx)));
        } else if (BOOL_FIELDS.has(tag)) {
          dims[camel(tag)] = /^true$/i.test(el.text);
        } else if (STRING_FIELDS.has(tag)) {
          dims[camel(tag)] = el.text;
        } else if (COUNT_FIELDS.has(tag)) {
          const v = numericToken(el.text);
          if (!Number.isFinite(v)) throw new Error(`bad ${tag} "${el.text}"`);
          if (v < 0) throw new Error(`${tag} must be nonnegative`);
          if ((tag === 'Sides' || tag === 'LineCount') && !Number.isInteger(v)) throw new Error(`${tag} must be an integer`);
          setMeasurement(tag, v);
        } else if (LENGTH_FIELDS.has(tag)) {
          const v = numericToken(el.text);
          if (!Number.isFinite(v)) throw new Error(`bad ${tag} "${el.text}"`);
          if (v < 0) throw new Error(`${tag} must be nonnegative`);
          setMeasurement(tag, round(convertLength(v, unit, ctx)));
        } else {
          // Unknown field: keep it rather than lose data. Numbers with a
          // Unit attribute are treated as lengths; bare numbers/strings pass
          // through; booleans are parsed.
          const num = numericToken(el.text);
          if (unit && !Number.isFinite(num)) throw new Error(`bad ${tag} "${el.text}"`);
          if (/^(true|false)$/i.test(el.text)) {
            dims[camel(tag)] = /^true$/i.test(el.text);
          } else if (Number.isFinite(num)) {
            dims[camel(tag)] = unit ? round(convertLength(num, unit, ctx)) : num;
          } else {
            dims[camel(tag)] = el.text;
          }
          warnings.push(`${fileName}: ${kind}: unrecognized field <${tag}> kept as-is`);
        }
      }

      for (const conflict of conflicts) warnings.push(`${fileName}: ${kind} "${preset.partNo}": ${conflict}`);
      if (!preset.manufacturer || !preset.partNo) throw new Error('missing Manufacturer or PartNumber');
      const required = MINIMUM_GEOMETRY.get(kind);
      if (!required) throw new Error('unsupported component kind');
      for (const [key, alias] of [['outsideDiameter', 'outerDiameter'], ['insideDiameter', 'innerDiameter'],
        ['foreOutsideDiameter', 'foreOuterDiameter'], ['aftOutsideDiameter', 'aftOuterDiameter']]) {
        if (kind !== 'RailButton' && dims[alias] !== undefined && dims[key] === undefined) dims[key] = dims[alias];
      }
      const endDiameters = [];
      for (const field of required) {
        const value = dims[field];
        if (!Number.isFinite(value)) throw new Error(`missing ${field}`);
        if (kind === 'Transition' && field !== 'length') {
          if (value < 0) throw new Error(`${field} must be nonnegative`);
          endDiameters.push(value);
        } else if (value <= 0) {
          throw new Error(`${field} must be positive`);
        }
      }
      if (kind === 'Transition' && endDiameters.every(value => value === 0)) {
        throw new Error('at least one transition end diameter must be positive');
      }
      if (dims.filled !== true && HOLLOW_KINDS.has(kind)) {
        if (dims.insideDiameter === undefined) {
          if (!(dims.thickness > 0)) throw new Error('hollow component requires a positive inside diameter or wall thickness');
          dims.insideDiameter = round(dims.outsideDiameter - 2 * dims.thickness);
          if (!(dims.insideDiameter > 0)) throw new Error('hollow wall thickness leaves no positive bore');
        }
        if (dims.insideDiameter <= 0) throw new Error('hollow component requires a positive inside diameter');
        if (dims.insideDiameter >= dims.outsideDiameter) throw new Error('inside diameter must be smaller than outside diameter');
      }

      if (material) preset.material = material;
      const { mass, ...rest } = dims;
      if (mass !== undefined) preset.mass = mass;
      Object.assign(preset, rest);
      if (lineMaterial) preset.lineMaterial = lineMaterial;
      presets.push(preset);
    } catch (err) {
      skippedComponents++;
      warnings.push(`${fileName}: SKIPPED ${kind}: ${err.message}`);
    }
  }

  return { presets, skippedComponents, warnings, skippedFiles: presets.length ? 0 : 1 };
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** The request deadline runs through the body read. Each retry gets a fresh signal. */
export async function fetchWithRetry(url, {
  headers, fetchImpl = fetch, sleep = pause, timeoutMs = 30_000, readBody = response => response.text(),
} = {}, attempts = 4) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': 'online-openrocket-preset-fetcher', ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 403 || res.status === 429) {
        await res.body?.cancel().catch(() => {});
        const reset = res.headers.get('x-ratelimit-reset');
        const retryAfter = res.headers.get('retry-after');
        let waitMs = 10_000 * (i + 1);
        if (retryAfter) {
          const seconds = /^\d+(?:\.\d+)?$/.test(retryAfter.trim()) ? Number(retryAfter) : NaN;
          const date = /^[A-Za-z]{3},/.test(retryAfter) ? Date.parse(retryAfter) : NaN;
          const requested = Number.isFinite(seconds) ? seconds * 1000 : date - Date.now();
          if (Number.isFinite(requested) && requested > 0) waitMs = requested;
        } else if (reset && Number.isFinite(Number(reset))) waitMs = Math.max(0, Number(reset) * 1000 - Date.now()) + 1000;
        waitMs = Math.min(waitMs, 90_000);
        console.warn(`  rate-limited (${res.status}) on ${url}; waiting ${Math.round(waitMs / 1000)}s...`);
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return await readBody(res);
    } catch (err) {
      lastErr = err;
      const waitMs = 2000 * (i + 1);
      console.warn(`  fetch failed (${err.message}); retrying in ${waitMs / 1000}s...`);
      await sleep(waitMs);
    }
  }
  throw lastErr ?? new Error(`failed to fetch ${url}`);
}

/**
 * Fetch, parse, decide, and only then write. Resolves to the process exit code:
 * 0 written; 1 a manufacturer spelling conflict (nothing written); 2 a partial
 * catalogue refused (nothing written) unless the corresponding override is set.
 */
export async function main({
  outPath = OUT_PATH,
  fetchImpl = fetch,
  sleep = pause,
  desktopDir = desktopComponentsDir(),
  allowPartial = false,
  allowLoss = false,
} = {}) {
  const net = { fetchImpl, sleep };
  console.log(`Listing ${API_URL} ...`);
  const listing = await fetchWithRetry(API_URL, { ...net, readBody: response => response.json() });
  if (!Array.isArray(listing)) {
    throw new Error(`unexpected GitHub API response: ${JSON.stringify(listing).slice(0, 200)}`);
  }
  for (const [i, file] of listing.entries()) {
    if (!file || typeof file !== 'object' || Array.isArray(file)
      || typeof file.type !== 'string' || typeof file.name !== 'string'
      || (file.type === 'file' && /\.orc$/i.test(file.name) && typeof file.download_url !== 'string')) {
      throw new Error(`unexpected GitHub API listing entry at index ${i}`);
    }
  }
  const orcFiles = listing.filter((f) => f.type === 'file' && /\.orc$/i.test(f.name)).sort((a, b) => byNtfsName(a.name, b.name));
  console.log(`Found ${orcFiles.length} .orc files.`);
  if (!orcFiles.length) {
    console.error('No .orc sources found; nothing was written.');
    return 2;
  }

  const allPresets = [];
  const allWarnings = [];
  let skippedFiles = 0;
  let skippedComponents = 0;

  // Pool definitions from sources that pass component validation, including
  // the named materials-only files. Missing densities do not affect acceptance.
  const fetched = [];
  const globalMaterials = new Map();
  const pooledDensities = new Map();
  const pool = (xml, fileName) => {
    // Pass 2 reports material diagnostics with the component diagnostics.
    const { materials, skippedFiles: refused } = orcSections(xml, fileName, []);
    if (refused || parseOrc(xml, fileName, new Map()).skippedFiles) return;
    for (const [name, byType] of materials) {
      const existing = globalMaterials.get(name) ?? {};
      globalMaterials.set(name, { ...byType, ...existing });
      for (const [type, density] of Object.entries(byType)) {
        const key = JSON.stringify([name.toLowerCase(), type]);
        const densities = pooledDensities.get(key) ?? new Set();
        densities.add(density);
        pooledDensities.set(key, densities);
      }
    }
  };
  for (const file of orcFiles) {
    process.stdout.write(`  fetching ${file.name} ... `);
    try {
      const xml = stripComments(await fetchWithRetry(file.download_url, net));
      pool(xml, file.name);
      fetched.push({ name: file.name, xml });
      console.log('ok');
    } catch (err) {
      skippedFiles++;
      console.log(`FAILED: ${err.message}`);
      allWarnings.push(`${file.name}: FILE SKIPPED: ${err.message}`);
    }
  }

  // Local pass: the desktop's bundled internal .orc files (see constant docs).
  const localFiles = [];
  const desktopAvailable = existsSync(desktopDir);
  if (desktopAvailable) {
    for (const name of readdirSync(desktopDir).sort(byNtfsName)) {
      if (!/\.orc$/i.test(name)) continue;
      const xml = stripComments(readFileSync(join(desktopDir, name), 'utf8'));
      localFiles.push({ name: `desktop:${name}`, xml });
      pool(xml, `desktop:${name}`); // GitHub definitions take precedence over desktop definitions.
    }
    console.log(`Found ${localFiles.length} desktop-internal .orc files in ${desktopDir}`);
  } else {
    // No dead KNOWN_SRC_ROOTS reference here: the per-machine probe list was
    // scrubbed when path resolution moved to scripts/openrocket-src.mjs, and
    // the leftover identifier turned this documented degrade path into a
    // ReferenceError crash (2026-08-29 audit).
    console.warn(`WARNING: desktop components dir not found (${desktopDir || '<no reference source configured>'}) — desktop-only presets (Fruity Chutes etc.) will be missing. Set OPENROCKET_SRC or openrocketSource in ~/.machine/machine.json.`);
  }

  // Pass 2: parse components. Github first (canonical), then desktop-internal
  // files deduped against everything already collected.
  const seen = new Set();
  const githubSources = [];
  for (const { name, xml } of fetched) {
    const { presets, skippedComponents: sk, warnings, skippedFiles: sf = 0 } = parseOrc(xml, name, globalMaterials, pooledDensities);
    if (!sf) githubSources.push(name);
    skippedFiles += sf;
    for (const p of presets) seen.add(presetKey(p));
    allPresets.push(...presets);
    skippedComponents += sk;
    allWarnings.push(...warnings);
    console.log(`  ${name}: ${presets.length} presets${sk ? ` (${sk} skipped)` : ''}`);
  }
  const githubParsed = allPresets.length;
  let desktopParsed = 0;
  const desktopSources = [];
  for (const { name, xml } of localFiles) {
    const { presets, skippedComponents: sk, warnings, skippedFiles: sf = 0 } = parseOrc(xml, name, globalMaterials, pooledDensities);
    if (!sf) desktopSources.push(name.slice('desktop:'.length));
    skippedFiles += sf;
    desktopParsed += presets.length;
    let dupes = 0;
    for (const p of presets) {
      const key = presetKey(p);
      if (seen.has(key)) {
        dupes++;
        continue;
      }
      seen.add(key);
      p.source = 'desktop-24.12';
      allPresets.push(p);
    }
    skippedComponents += sk;
    allWarnings.push(...warnings);
    console.log(`  ${name}: ${presets.length - dupes} presets added (${dupes} duplicates${sk ? `, ${sk} skipped` : ''})`);
  }

  if (!allPresets.length) {
    console.error('No component presets found; nothing was written.');
    return 2;
  }

  // Canonicalise the DISPLAY name BEFORE the sort, so rows land in the order
  // the file will actually be read in. Doing it after would sort "SEMROC
  // Astronautics" into the S-A slot and then relabel it "SEMROC", leaving the
  // file's own ordering contradicting its contents.
  for (const p of allPresets) p.manufacturer = mfrDisplay(p.manufacturer);

  allPresets.sort(presetOrder);

  // Fail loudly rather than shipping two spellings of one company again. This
  // is the guard for the defect the owner reported on 2026-09-01a; without it
  // the next upstream refresh silently re-introduces it.
  const conflicts = spellingConflicts(allPresets);
  if (conflicts.length) {
    for (const c of conflicts) {
      console.error(`MANUFACTURER SPELLING CONFLICT "${c.key}": ${c.spellings.join(' / ')}`);
    }
    console.error('Add the spelling to ALIASES/DISPLAY in scripts/manufacturers.mjs.');
    return 1;
  }

  // ------- report (before the write: it is what a refused run is read by) -------
  const byKind = Object.create(null);
  const byMfr = Object.create(null);
  for (const p of allPresets) {
    byKind[p.kind] = (byKind[p.kind] || 0) + 1;
    byMfr[p.manufacturer] = (byMfr[p.manufacturer] || 0) + 1;
  }
  console.log('\nPer kind:');
  for (const [k, n] of Object.entries(byKind).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${n}`);
  }
  console.log('\nTop 10 manufacturers:');
  for (const [k, n] of Object.entries(byMfr).sort((a, b) => b[1] - a[1]).slice(0, 10)) {
    console.log(`  ${k}: ${n}`);
  }

  const btOD = allPresets
    .filter((p) => p.kind === 'BodyTube' && typeof p.outsideDiameter === 'number')
    .map((p) => p.outsideDiameter);
  const ncLen = allPresets
    .filter((p) => p.kind === 'NoseCone' && typeof p.length === 'number')
    .map((p) => p.length);
  console.log(`\nSanity: BodyTube outsideDiameter min=${Math.min(...btOD)} max=${Math.max(...btOD)} m (n=${btOD.length})`);
  console.log(`Sanity: NoseCone length min=${Math.min(...ncLen)} max=${Math.max(...ncLen)} m (n=${ncLen.length})`);

  console.log('\nExample BodyTube:');
  console.log(JSON.stringify(allPresets.find((p) => p.kind === 'BodyTube'), null, 2));
  console.log('\nExample NoseCone:');
  console.log(JSON.stringify(allPresets.find((p) => p.kind === 'NoseCone'), null, 2));

  const unrecognized = allWarnings.filter((w) => w.includes('unrecognized field'));
  const unrecognizedTags = [...new Set(unrecognized.map((w) => /<(\w+)>/.exec(w)?.[1]))];
  console.log(`\nSkipped files: ${skippedFiles}; skipped components: ${skippedComponents}`);
  console.log(`Warnings: ${allWarnings.length} (${unrecognized.length} unrecognized-field, tags: ${unrecognizedTags.join(', ') || 'none'})`);
  const nonUnrec = allWarnings.filter((w) => !w.includes('unrecognized field'));
  if (nonUnrec.length) {
    console.log('Non-trivial warnings (first 30):');
    for (const w of nonUnrec.slice(0, 30)) console.log(`  - ${w}`);
    if (nonUnrec.length > 30) console.log(`  ... and ${nonUnrec.length - 30} more`);
  }

  const totalParsed = githubParsed + desktopParsed;
  const totalAttempted = totalParsed + skippedComponents;
  console.log(`Parsed ${totalParsed} of ${totalAttempted} component rows; retained ${allPresets.length} after the desktop merge.`);
  const skipPct = totalAttempted ? (100 * skippedComponents) / totalAttempted : 0;
  if (skippedFiles > 0 || skipPct > 5) {
    console.error(`\nWARNING: skip rate too high (${skipPct.toFixed(1)}% components, ${skippedFiles} files) — investigate.`);
    if (!allowPartial) {
      console.error(`Nothing was written; ${outPath} is as it was. Re-run, or pass --allow-partial to write `
        + 'this catalogue anyway.');
      return 2;
    }
    console.warn('--allow-partial: writing the catalogue anyway.');
  }

  // These counts describe the raw refresh, before catalogue curation.
  const sources = {
    github: { available: true, parsed: githubParsed, retained: githubParsed, files: githubSources.sort() },
    desktop: { available: desktopAvailable, parsed: desktopParsed, retained: allPresets.length - githubParsed,
      files: desktopSources },
  };
  const source = [
    sources.github.retained && 'github.com/openrocket/openrocket-database',
    sources.desktop.retained && 'OpenRocket 24.12 datafiles/components/internal',
  ].filter(Boolean).join(' + ');
  if (existsSync(outPath)) {
    let losses;
    try {
      losses = catalogueLosses(JSON.parse(readFileSync(outPath, 'utf8')), sources, allPresets);
    } catch (error) {
      losses = [`The previous catalogue cannot be compared: ${error.message}`];
    }
    for (const loss of losses) console.warn(loss);
    if (losses.length && !allowLoss) {
      console.error('Nothing was written. Review the catalogue losses and pass --allow-loss to accept them.');
      return 2;
    }
  }
  const out = {
    generated: new Date().toISOString().slice(0, 10),
    source,
    sources,
    count: allPresets.length,
    presets: allPresets,
  };

  mkdirSync(dirname(outPath), { recursive: true });
  atomicWriteFileSync(outPath, JSON.stringify(out, null, 1) + '\n');
  console.log(`\nWrote ${outPath} (${allPresets.length} presets)`);
  return 0;
}

function catalogueLosses(previous, sources, presets) {
  if (!Array.isArray(previous?.presets)) throw new Error('expected a presets array');
  const losses = [];
  for (const [name, source] of Object.entries(sources)) {
    const previousSource = previous.sources?.[name];
    const legacyName = name === 'github' ? 'github.com/openrocket/openrocket-database' : 'OpenRocket 24.12 datafiles/components/internal';
    if ((previousSource?.parsed > 0 || previous.source?.includes(legacyName)) && !source.parsed) {
      losses.push(`Previously present source is missing: ${name}`);
    }
    for (const file of previousSource?.files ?? []) {
      if (!source.files.includes(file)) losses.push(`Previously listed source is missing: ${name}/${file}`);
    }
  }
  const currentKeys = new Set(presets.map(presetKey));
  const makers = new Map();
  for (const row of previous.presets) {
    // The previous file may already include the later RockSim, CW and Fruity Chutes merges.
    if (row.source && row.source !== 'desktop-24.12') continue;
    const key = mfrKey(row.manufacturer);
    const maker = makers.get(key) ?? { name: row.manufacturer, count: 0, gone: 0 };
    maker.count++;
    if (!currentKeys.has(presetKey(row))) maker.gone++;
    makers.set(key, maker);
  }
  for (const maker of makers.values()) {
    if (maker.gone * 100 > maker.count * 5) losses.push(`${maker.name}: lost ${maker.gone} of ${maker.count} component presets`);
  }
  return losses;
}

if (isMain(import.meta.url)) {
  let flags;
  try {
    ({ values: flags } = parseArgs({ options: {
      'allow-partial': { type: 'boolean' }, 'allow-loss': { type: 'boolean' },
    } }));
  } catch (error) {
    console.error(`${error.message}\nOptions: --allow-partial, --allow-loss`);
    process.exitCode = 4;
  }
  if (flags) {
    main({ allowPartial: flags['allow-partial'], allowLoss: flags['allow-loss'] }).then(code => {
      process.exitCode = code;
    }, error => {
      console.error(error);
      process.exitCode = 1;
    });
  }
}
