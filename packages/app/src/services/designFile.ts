import type { UnitSelection } from '../prefs/units.js';
import type { MotorSpec } from '@online-openrocket/engine';
import type { ImportedDesign } from './importApply.js';
import type { AeroChoice } from '../prefs/aeroChoice.js';
import type { MotorDbEntry } from './motorDb.js';
import { importOrk } from './orkFile.js';
import type { Preset } from './presets.js';
import { importCdx1Flown } from './rasaeroFile.js';
import { importRkt, type RktPodAngleFrame } from './rocksimFile.js';
import { decodeXml, xmlCommentClose } from './xmlUtil.js';
import { InflatedFileTooLargeError } from './zipMember.js';
import { oversizedFlightDataMessage, unpackDesignXml } from './orkLargeFile.js';
import { xmlLocalName, XmlBudgetExceededError } from './xmlParse.js';
import { cautionNote, noteFlags } from './importNotes.js';
import { noteField } from './noteField.js';
import { CHUNK_LOAD_GUIDANCE, isChunkLoadError } from './lazyLoadFailure.js';
import { GENERIC_ROCKET_NAMES } from './designFileName.js';
import { readFileCurves } from './fileMotorCurve.js';

/**
 * THE FILE DOOR — what App's Open… does to a design file before any motor is
 * matched: refuse one too large to be a design, identify its content and read
 * it, name a generically-named design after its file, and word a
 * refusal. Moved out of App.tsx unchanged (2026-10-01) so the headless open
 * (services/simulateFile.ts) refuses, parses, names and words exactly what the
 * app does. The sentences moved verbatim.
 */

/**
 * The largest design file either door reads. Mirrors shareLink.ts's
 * MAX_FRAGMENT_CHARS: refuse absurd input at the door rather than discovering
 * it during a decompress. A .ork is a zip and gets traded in the beta thread
 * and by email; zipMember.ts walks its directory with bounds and caps the
 * members it reads, but every byte of the file is in memory
 * before it can look. The largest real design on hand is 4.46 MB, so 64 MiB
 * refuses a hostile file without ever refusing a genuine one.
 */
export const MAX_DESIGN_FILE_BYTES = 64 * 1024 * 1024;

/** The refusal of a file over MAX_DESIGN_FILE_BYTES, or null when its size is fine. */
export function designFileTooLarge(byteLength: number, fileName: string): string | null {
  if (byteLength <= MAX_DESIGN_FILE_BYTES) return null;
  return `“${noteField(fileName, 200)}” is ${byteLength.toLocaleString('en-US')} bytes. The file size limit is 64 MiB.`;
}

class DesignReaderError extends Error {
  readonly format: DesignFormat;
  constructor(format: DesignFormat, err: unknown) {
    super(err instanceof Error ? err.message : String(err));
    this.format = format;
  }
}

/** Preserve the public refusal wording, naming the content-selected reader. */
export function designFileOpenFailure(fileName: string, err: unknown): string {
  if (isChunkLoadError(err)) return `The code or parts catalogue needed to open the design could not be downloaded. ${CHUNK_LOAD_GUIDANCE}`;
  const detectedFormat = err instanceof Error && 'format' in err ? err.format : undefined;
  const format = detectedFormat === 'ork' || detectedFormat === 'rkt' || detectedFormat === 'cdx1'
    ? detectedFormat : /\.(ork|rkt|cdx1)$/i.exec(fileName)?.[1]?.toLowerCase();
  const kind = format === 'cdx1' ? '.CDX1' : format ? `.${format}` : '';
  return `Could not open that ${kind ? kind + ' ' : ''}file: `
    + `${err instanceof Error ? err.message : String(err)}`;
}

export { GENERIC_ROCKET_NAMES } from './designFileName.js';

/**
 * Desktop OpenRocket's default rocket name is literally "Rocket" (users name
 * the file instead) — fall back to the filename in that case. Mutates
 * `imported`, as App's helper always did: it runs on whichever parse is
 * actually applied.
 */
export function applyDesignNameFallback(imported: ImportedDesign, fileName: string): void {
  if (!imported.tree.name
      || GENERIC_ROCKET_NAMES.has(imported.tree.name.trim().toLowerCase())) {
    const fromFile = fileName.replace(/\.(ork|rkt|cdx1)$/i, '').replace(/_+/g, ' ').trim();
    if (fromFile) {
      imported.tree.name = fromFile;
      imported.name = fromFile;
    }
  }
}

export type DesignFormat = 'ork' | 'rkt' | 'cdx1';

/** What the file door reads a design with; see {@link parseDesignFile}. */
export interface DesignFileOptions {
  units?: UnitSelection;
  /** Optional inflated XML cap for ZIP/gzip design files. */
  maxInflatedBytes?: number;
  presets: readonly Preset[];
  /** Legacy option name: the caller's Altitude selection for new height notes. */
  distanceUnit?: string;
  /** Horizontal distance selection for geographic distance notes (N032); separate from Altitude. */
  horizontalDistanceUnit?: string;
  catalogue?: MotorDbEntry[];
  rktPodAngleFrame?: RktPodAngleFrame | (() => RktPodAngleFrame);
  /** Preserve /describe's established import matching and delay semantics. */
  legacyRktDefaults?: boolean;
  aeroChoice?: AeroChoice;
  /** The curve load the flight's motor match uses, for a .CDX1's stated weight. */
  flownSpec?: (row: MotorDbEntry, ejectionDelay: number) => Promise<MotorSpec>;
}

/** Filename hint when content does not identify a supported design format. */
export function designFormatOf(fileName: string): DesignFormat {
  if (/\.rkt$/i.test(fileName)) return 'rkt';
  if (/\.cdx1$/i.test(fileName)) return 'cdx1';
  return 'ork';
}

/** Read only the root name, stepping over prolog comments and declarations. */
export function contentFormat(xml: string): DesignFormat | null {
  return sniffContent(xml).format;
}

/** Keep the short-prefix fast path, extending only an unfinished prolog or root. */
export function contentFormatBytes(bytes: Uint8Array): DesignFormat | null {
  let sniffLength = Math.min(bytes.length, 16 * 1024);
  let sniff = decodeXml(bytes.subarray(0, sniffLength)).xml;
  while (sniffLength < bytes.length && sniffContent(sniff).incomplete) {
    sniffLength = Math.min(bytes.length, sniffLength * 2);
    sniff = decodeXml(bytes.subarray(0, sniffLength)).xml;
  }
  return contentFormat(sniff);
}

// XML 1.0 NameStartChar and NameChar, including supplementary code points.
const XML_NAME_START = String.raw`:_A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}`;
const XML_ROOT_NAME = new RegExp(String.raw`^<([${XML_NAME_START}][\u0300-\u036F${XML_NAME_START}0-9.\u00B7\u203F-\u2040-]*)(?=[\t\n\r />]|$)`, 'u');

function sniffContent(xml: string): { format: DesignFormat | null; incomplete: boolean } {
  let at = 0;
  for (;;) {
    while (at < xml.length && /\s/.test(xml[at]!)) at++;
    const endToken = xml.startsWith('<?', at) ? '?>' : xml.startsWith('<!--', at) ? '-->' : null;
    if (!endToken) break;
    const end = endToken === '-->' ? xmlCommentClose(xml, at) : xml.indexOf(endToken, at + 2);
    if (end < 0) return { format: null, incomplete: true };
    at = end + endToken.length;
  }
  const tail = xml.slice(at);
  const root = XML_ROOT_NAME.exec(tail)?.[1];
  // OpenRocket checks the qualified name. RockSim and RASAero use XML type selectors.
  const local = root === undefined ? undefined : xmlLocalName(root);
  return { format: root === 'openrocket' ? 'ork' : local === 'RockSimDocument' ? 'rkt' : local === 'RASAeroDocument' ? 'cdx1' : null,
    incomplete: tail === '' || (root !== undefined && root.length + 1 === tail.length)
      || ['<', '<!', '<!-', '<?'].includes(tail) };
}

/**
 * A design file, parsed by the importer its content calls for — no name
 * fallback (`openDesignFile` adds it). The parts catalogue rides along so a
 * part the file names by manufacturer + part number (.rkt <PartMfg>/<PartNo>,
 * .ork <preset>) is linked to its row and takes the catalogue's values for
 * whatever the file left unset — a RockSim chute's "auto" Cd, above all. The
 * user's altitude unit goes to the readers for new height notes: deployment
 * and separation overrides in .ork, deployment in .rkt, and site/table heights
 * in .CDX1. Site-altitude clamp readouts also use Altitude; longitude-check
 * distances use the separate Horizontal distance selection (N032).
 * Motor rows travel with it too (2026-10-01): headless imports must settle
 * delays and motor moments on the shipped rows, while App keeps live defaults.
 *
 * ASYNC since 2026-10-11 (board Tier 0 row 81): a .CDX1's stated launch weight
 * is backed out with the mass of the curve file the flight will load, and that
 * curve loads asynchronously. `flownSpec` is the caller's own curve load — the
 * same function its motor match flies with — so the import and the flight read
 * one curve. Absent, the catalogue's masses stand in, as before.
 */
export async function parseDesignFile(
  data: ArrayBuffer, fileName: string, opts: DesignFileOptions,
): Promise<ImportedDesign> {
  const namedFormat = designFormatOf(fileName);
  const kind = namedFormat === 'cdx1' ? '.CDX1' : `.${namedFormat}`;
  const upload = new Uint8Array(data);
  const { bytes, affected } = unpackDesignXml(upload,
    [`.${namedFormat}`, '.ork', '.rkt', '.cdx1'], kind, opts.maxInflatedBytes);
  if ((bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0x1f && bytes[1] === 0x8b)) {
    throw new Error(`Not a readable ${kind} file — nested archives are not supported.`);
  }
  const format = contentFormatBytes(bytes) ?? namedFormat;
  let imported: ImportedDesign;
  try {
    imported = await readDesignFile(bytes, format, opts);
  } catch (err) {
    if (err instanceof XmlBudgetExceededError || err instanceof InflatedFileTooLargeError) {
      Object.assign(err, { format });
      throw err;
    }
    if (format !== namedFormat) throw new DesignReaderError(format, err);
    throw err;
  }
  if (format === 'ork' && upload[0] === 0x50 && upload[1] === 0x4b) {
    imported.fileCurves = readFileCurves(upload, [
      ...Object.values(imported.motors), ...(imported.configs ?? []).flatMap(config => Object.values(config.motors)),
    ]);
  }
  if (format !== namedFormat) {
    const notes: string[] = [];
    cautionNote(notes, 'I22.file-format', `“${noteField(fileName, 200)}”: its content is ${format === 'ork' ? 'OpenRocket' : format === 'rkt' ? 'RockSim' : 'RASAero'} despite its extension; it was opened with the matching reader.`);
    imported.notes.push(...notes);
    imported.noteTiers = [...(imported.noteTiers ?? []), ...noteFlags(notes)];
  }
  if (affected) {
    const notes: string[] = [];
    cautionNote(notes, 'I03.stored-flight-size', oversizedFlightDataMessage(affected));
    imported.notes.push(...notes);
    imported.noteTiers = [...(imported.noteTiers ?? []), ...noteFlags(notes)];
  }
  return imported;
}

async function readDesignFile(data: Uint8Array, format: DesignFormat, opts: DesignFileOptions): Promise<ImportedDesign> {
  switch (format) {
    case 'rkt':
      return { ...importRkt(data, { units: opts.units, maxInflatedBytes: opts.maxInflatedBytes, presets: opts.presets, catalogue: opts.catalogue,
        rktPodAngleFrame: opts.rktPodAngleFrame, legacyRktDefaults: opts.legacyRktDefaults,
        ...(opts.horizontalDistanceUnit !== undefined ? { horizontalDistanceUnit: opts.horizontalDistanceUnit } : {}),
        ...(opts.distanceUnit !== undefined ? { distanceUnit: opts.distanceUnit } : {}) }), sourceFormat: 'rkt' };
    case 'cdx1':
      return { ...await importCdx1Flown(data, { units: opts.units, maxInflatedBytes: opts.maxInflatedBytes, catalogue: opts.catalogue, aeroChoice: opts.aeroChoice,
        legacyRktDefaults: opts.legacyRktDefaults,
        ...(opts.distanceUnit !== undefined ? { distanceUnit: opts.distanceUnit } : {}),
        ...(opts.flownSpec ? { flownSpec: opts.flownSpec } : {}) }), sourceFormat: 'cdx1' };
    case 'ork':
      // The parser keeps the file's motor references. The headless plan
      // applies /describe compatibility when it resolves them.
      return { ...importOrk(data, { units: opts.units, maxInflatedBytes: opts.maxInflatedBytes, presets: opts.presets,
        ...(opts.horizontalDistanceUnit !== undefined ? { horizontalDistanceUnit: opts.horizontalDistanceUnit } : {}),
        ...(opts.distanceUnit !== undefined ? { distanceUnit: opts.distanceUnit } : {}) }), sourceFormat: 'ork' };
  }
}

/** A design file as App's Open… applies it: parsed, then named after its file when it names itself generically. */
export async function openDesignFile(
  data: ArrayBuffer, fileName: string, opts: DesignFileOptions,
): Promise<ImportedDesign> {
  const imported = await parseDesignFile(data, fileName, opts);
  if (imported.hasRocketName) imported.fileRocketName = imported.name;
  applyDesignNameFallback(imported, fileName);
  return imported;
}
