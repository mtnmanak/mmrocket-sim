import { DECIMAL } from '../prefs/decimal.js';
import { noteField } from './noteField.js';

/**
 * Shared CSV cell escaping for the export services: RFC-4180 quoting plus
 * OWASP formula-injection neutralisation.
 *
 * RFC-4180 quoting alone does NOT stop a spreadsheet evaluating a cell — the
 * quotes are consumed as field delimiters before Excel/LibreOffice/Sheets
 * hands the text to its formula parser. Four writers feed this function text
 * that came out of a file somebody else wrote: component `name` and
 * `materialName` (componentTable.ts, straight off an imported .ork/.rkt/.CDX1),
 * the design name and the free-text Comments column (simStore.ts), a booster
 * branch's name in the flight-data headers (flightDataCsv.ts) and
 * `description`/`partNo` from an imported preset CSV (presets.ts). Designs are
 * traded in the beta thread and through share links, so a nose cone named
 * `=cmd|'/c calc.exe'!A1` reaches here verbatim and, unguarded, raises Excel's
 * DDE prompt on the recipient's machine. A leading apostrophe makes the cell
 * text; the guarded cell is always quoted so the apostrophe cannot be read as
 * anything but data.
 */

/**
 * First characters a spreadsheet may read as the start of a formula. TAB and
 * CR are in the list because Excel strips leading whitespace and then reads
 * the '=' behind it.
 */
const FORMULA_LEAD = /^[=+\-@\t\r]/;

export const CSV_APOSTROPHE_HELP = "CSV text uses an apostrophe to protect spreadsheet formulas. For a literal apostrophe before =, @, + or -, double it (for example, ''@example).";
export const CSV_DECIMAL_HELP = 'Use a decimal point for numbers in CSV files (for example, 1.5).';

/** Targeted advice for a positive density written with one comma. The CSV still rejects the cell. */
export function csvDensityCommaHint(raw: string): string | undefined {
  const density = raw.trim();
  const pointDecimal = density.replace(',', '.');
  if (pointDecimal === density || !DECIMAL.test(pointDecimal)) return undefined;
  const value = Number(pointDecimal);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return /^\+?[1-9]\d{0,2},\d{3}$/.test(density)
    ? `“${noteField(density)}” could mean ${value} or ${Number(density.replace(',', ''))} — write the density with a decimal point and no thousands separator.`
    : `Use a decimal point in CSV density values, for example ${noteField(pointDecimal.replace(/^\+?\./, '0.'))}.`;
}

/** Undo the writer's guard; a numeric lead was never escaped by csvCell. */
export function unescapeCsvText(value: string): string {
  return /^'+[=+\-@\t\r]/.test(value) && (value.startsWith("''") || !Number.isFinite(Number(value.slice(1))))
    ? value.slice(1) : value;
}

/** Text a CSV reader sees after field delimiters and escaped quotes are decoded. */
export function spreadsheetSafeCsvText(s: string): string {
  // Guard ONLY a non-numeric cell. '-12.5' also leads with a risky character,
  // and this exporter is mostly numbers — accelerations, CG offsets, wind
  // components and every negative detail column would become quoted text that
  // a spreadsheet cannot sum or chart. Number() finite is the discriminator:
  // '-12.5' and '+1' stay numbers, '=SUM(A1)', '@foo', '-1-1' and '\t=…' do not.
  return FORMULA_LEAD.test(s) && !Number.isFinite(Number(s)) ? `'${s}` : s;
}

export function csvCell(v: unknown): string {
  const s = v === undefined || v === null ? '' : String(v);
  const body = spreadsheetSafeCsvText(s);
  // \r joins the quote set for field integrity as well: a bare CR ends a
  // record in some readers (our own parseCsv in presets.ts is one).
  return body !== s || /[",\n\r]/.test(body) ? `"${body.replace(/"/g, '""')}"` : body;
}
