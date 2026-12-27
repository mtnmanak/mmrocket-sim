/**
 * One home for the download-filename convention.
 *
 * Every export names the DESIGN first and what the file holds second, so a
 * folder of exports from a flight day sorts by rocket and a file that travels
 * onward still says which design it came from. The Results tab used to write
 * bare `flight-data.csv`, `drag-analysis.csv` and `simulations.csv`; the drag
 * export's own code comment records one of those being posted to a forum with
 * nothing in it saying which rocket — or which aero model — produced it.
 */

/**
 * File-name-safe stem, matching what the .ork/.rkt exports have always used —
 * or `fallback` when nothing usable survives.
 *
 * It keeps `\w`, which is ASCII-only, so a name written entirely in Cyrillic,
 * Greek, Japanese or Arabic collapses to underscores, and every export from
 * every such design would land on the same `_.ork` or `_-cut.dxf`, silently
 * overwriting the last one in the Downloads folder. The fallback lives HERE,
 * in the one sanitiser, since the 2026-09-22 audit: before that only
 * `stampedName` and printPack's zip stems applied it, and the design save, the
 * batch export and the fin-template, DXF and STL buttons all called this bare.
 * ONE ASCII letter or digit is enough to keep the name's own stem.
 */
export function safeName(name: string, fallback = 'rocket'): string {
  const s = name.trim().replace(/[^\w-]+/g, '_');
  return /[A-Za-z0-9]/.test(s) ? s : fallback;
}

export function rocketDisplayName(name: string | null | undefined): string {
  return name?.trim() || 'Rocket';
}

export function rocketFileStem(name: string | null | undefined): string {
  return safeName(rocketDisplayName(name));
}

/** `<design>-<base>.<ext>` using the shared rocket filename stem. */
export function stampedName(design: string | undefined | null, base: string, ext: string): string {
  return `${rocketFileStem(design)}-${base}.${ext}`;
}

/** The local date and time for a file name, in an order that a folder sorts by: `2026-12-27_1641`. */
export function fileTime(at: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}_${two(at.getHours())}${two(at.getMinutes())}`;
}

/**
 * `<design>-<base>-<date>_<time>.<ext>`, for what is exported again and again from one design: flight data, the drag table, batch
 * results, the flight-data bundle (Eric, 27 December 2026, Tier 0 row 220). A design file, a template or a print keeps a steady name.
 * The rocket gets 120 characters at most, so that the whole name stays within the 255 that a file system takes.
 */
export function timedName(design: string | undefined | null, base: string, ext: string, at: Date = new Date(), ending = ''): string {
  return `${rocketFileStem(design).slice(0, 120)}-${base}-${fileTime(at)}${ending}.${ext}`;
}

/**
 * The run table's name: its rocket and the moment of the export (Eric, 27 December 2026: "history-run-table" says neither).
 * The table holds every saved flight. With several rocket names in it the open design leads, or else the table's first row, and
 * the name counts the others. "history" is left only where no run states a rocket. The rocket gets 120 characters at most, so that
 * the whole name stays within the 255 that a file system takes.
 */
export function runTableName(rockets: readonly unknown[], openDesign: string | undefined, at: Date, ext: string): string {
  const names = [...new Set(rockets.map(name => typeof name === 'string' ? name.trim() : '').filter(Boolean))];
  // A design without a name is recorded as rocketDisplayName shows it.
  const lead = names.find(name => name === rocketDisplayName(openDesign)) ?? names[0];
  const others = names.length > 1 ? `_and_${names.length - 1}_more` : '';
  return stampedName(lead === undefined ? 'history' : rocketFileStem(lead).slice(0, 120) + others, `run-table-${fileTime(at)}`, ext);
}

// The download primitive itself lives in saveFile.ts — it is no longer a bare
// anchor click, and every export routes through the same Save-As dialog.
export { downloadBlob } from './saveFile.js';

/**
 * UTF-8 BOM. Without it Excel's double-click import assumes the ANSI codepage
 * and garbles the Greek and typographic characters in the headers (θl, dΦ, ρ,
 * —); every other reader ignores it.
 *
 * Prepended by the CSVs whose headers actually carry those characters — the
 * flight data, the run table, the component table and the batch results. The
 * drag table and the preset CSV deliberately do not (the drag table's leading
 * `#` comment block is parsed by other tools), so they must stay ASCII: the
 * drag table folds the app's own typography in its header to ASCII
 * (textFold.foldTypography) — it shipped the conditions line's "20 °C —"
 * unfolded, which Excel opened as "20 Â°C â€”", until the 2026-09-22 audit. A
 * design or component name written in another script is the one thing still
 * passed through as UTF-8, because folding it would throw the name away.
 */
export const CSV_BOM = '\uFEFF';

/**
 * The MIME type a .glb export is offered under (App's Save-As table). It lives
 * here rather than beside the writer: services/gltfExport.ts is lazy-loaded
 * because it pulls in three.js and its GLTFExporter, and a constant imported
 * from it into App would put both on the startup path.
 */
export const GLB_MIME = 'model/gltf-binary';
