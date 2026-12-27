import { noteField } from './noteField.js';
import type { RocketTree } from '@online-openrocket/engine';
import { parseXml, type XmlElement } from './xmlParse.js';
import { cautionNote } from './importNotes.js';
import { validConfigId } from './configSnapshot.js';
import { replayXml, xmlCommentClose, xmlRawText } from './xmlUtil.js';

/** Shared with launch selection: configuration keys retain their whitespace. */
function simulationScalarText(sim: XmlElement, selector: string, notes?: string[], whitespaceIsText = false): string | null {
  return xmlRawText(sim, selector, field => {
    const note = `Invalid <${noteField(field.tagName)}> value in a simulation; the previous or default setting was kept.`;
    if (notes && !notes.includes(note)) cautionNote(notes, 'I04.enum', note);
  }, whitespaceIsText);
}

export function simulationConfigId(sim: XmlElement, notes?: string[]): string | null {
  return simulationScalarText(sim, ':scope > conditions > configid', notes, true);
}

/** Separate from the inflated-file cap: retained opaque payload survives autosave.
 * Count UTF-8 bytes across ALL simulations, not characters or per-extension sizes. */
const MAX_SIMULATION_EXTENSION_BYTES = 1024 * 1024;
const SIZE_REFUSAL = 'Simulation extension XML exceeds the limit of 1,048,576 bytes total. '
  + 'The file was not opened or saved. Reduce the extensions in desktop OpenRocket and try again.';

interface ExtensionSimulation {
  /** File configuration id only; never an editor component id. */
  configId: string | null;
  /** The configuration-less import's first simulation and same-id siblings follow the minted default. */
  defaultSimulation?: true;
  name: string | null;
  xml: string[];
}
type ExtensionTree = RocketTree & { orkSimulationExtensions?: ExtensionSimulation[] };

export function hasSimulationExtensions(tree: RocketTree, configId?: string): boolean {
  return !!(tree as ExtensionTree).orkSimulationExtensions?.some(g =>
    g.xml.length && (configId === undefined || g.configId === configId));
}

function addBytes(total: number, xml: string): number {
  // Check length before encoding, so a hostile string cannot force a huge allocation.
  if (xml.length > MAX_SIMULATION_EXTENSION_BYTES) throw new Error(SIZE_REFUSAL);
  total += new TextEncoder().encode(xml).byteLength;
  if (total > MAX_SIMULATION_EXTENSION_BYTES) throw new Error(SIZE_REFUSAL);
  return total;
}

/** Lexical offsets only; parseXml remains the well-formedness authority. A DOM
 * serializer would normalize CRLF, quotes, entities and CDATA. Skip comments,
 * CDATA and processing instructions, and respect quoted > in start tags.
 * Iterative even for deeply nested untrusted input; never interpret payload. */
export function extensionXmlBySimulation(xml: string): string[][] {
  const result: string[][] = [];
  const stack: string[] = [];
  let simulation: string[] | undefined;
  let extensionStart = -1;
  let extensionDepth = -1;
  let total = 0;
  let i = 0;
  let simulationsSeen = false;
  let firstSimulations = false;
  while ((i = xml.indexOf('<', i)) !== -1) {
    const start = i;
    const terminator = xml.startsWith('<!--', i) ? '-->'
      : xml.startsWith('<![CDATA[', i) ? ']]>' : xml.startsWith('<?', i) ? '?>' : null;
    if (terminator) {
      const end = terminator === '-->' ? xmlCommentClose(xml, i) : xml.indexOf(terminator, i + (terminator === ']]>' ? 9 : 2));
      if (end < 0) break; // The XML parser will refuse the malformed input.
      i = end + terminator.length;
      continue;
    }
    let quote = '';
    for (++i; i < xml.length; i++) {
      const ch = xml[i]!;
      if (quote) { if (ch === quote) quote = ''; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    if (i === xml.length) break;
    const end = ++i;
    const token = xml.slice(start, end);
    const match = /^<\/?([^\s/>]+)/.exec(token);
    if (!match || token.startsWith('<!')) continue;
    const tag = match[1]!;
    const closing = token.startsWith('</');
    const selfClosing = /\/\s*>$/.test(token);
    if (!closing) {
      if (tag === 'simulations' && stack.length === 1 && stack[0] === 'openrocket') {
        firstSimulations = !simulationsSeen;
        simulationsSeen = true;
      }
      if (firstSimulations && tag === 'simulation' && stack.length === 2 && stack[0] === 'openrocket' && stack[1] === 'simulations') {
        simulation = [];
        result.push(simulation);
      }
      // SingleSimulationHandler recognizes only direct simulation children.
      // Keep their entire payload, but never hoist a descendant of a wrapper.
      if (simulation && stack.length === 3 && tag === 'extension' && extensionStart < 0) {
        extensionStart = start;
        extensionDepth = stack.length;
      }
      if (!selfClosing) stack.push(tag);
    } else stack.pop();
    if ((closing || selfClosing) && extensionStart >= 0 && stack.length === extensionDepth) {
      const raw = xml.slice(extensionStart, end);
      total = addBytes(total, raw);
      simulation!.push(raw);
      extensionStart = -1;
    }
    if ((closing || selfClosing) && tag === 'simulation' && stack.length === 2) simulation = undefined;
  }
  return result;
}

export function preserveSimulationExtensions(
  tree: RocketTree, raw: string[][], sims: XmlElement[], chosenConfigId: string | null,
  hasConfigurations: boolean, notes: string[],
): RocketTree {
  const extensions: XmlElement[] = [];
  // The DOM and lexical scanner must agree before promising retention (audit 2026-10-11, S1a-5).
  if (raw.length !== sims.length) throw new Error('Simulation extension slices do not match the file’s simulations.');
  const retained = sims.map((sim, i) => {
    const elements = Array.from(sim.querySelectorAll(':scope > extension')).filter(el => el.tagName === 'extension');
    const slices = raw[i]!;
    if (slices.length !== elements.length) throw new Error('Simulation extension slices do not match the file’s extensions.');
    return slices.filter((slice, j) => {
      // Ancestor namespace bindings disappear on save; diagnose that on import,
      // while the user can still choose the original file (audit 2026-10-11, S1a-2).
      const refusal = 'Simulation extension is not standalone XML.';
      let element: XmlElement;
      try {
        element = parseXml(slice, refusal).documentElement;
      } catch (error) {
        if (!(error instanceof Error) || error.message !== refusal) throw error;
        cautionNote(notes, 'I02.not-standalone', 'A simulation extension was not preserved because its XML cannot stand alone without the original document’s namespace declarations.');
        return false;
      }
      if (element.tagName !== 'extension'
        || element.getAttribute('extensionid') !== elements[j]!.getAttribute('extensionid')) {
        throw new Error('Simulation extension slices do not match their simulation’s extension ids.');
      }
      extensions.push(elements[j]!);
      return true;
    });
  });
  // Descendants of a retained extension remain opaque payload. Only descendants
  // of other simulation children are omitted by the writer and need a loss note.
  const ignored = sims.flatMap(s => Array.from(s.children))
    .filter(child => child.tagName !== 'extension')
    .reduce((count, child) => count + child.querySelectorAll('extension').length, 0);
  if (ignored) cautionNote(notes, 'I02.nested-dropped', `${ignored} nested simulation extension${ignored === 1 ? '' : 's'} inside other elements `
    + `${ignored === 1 ? 'is' : 'are'} not preserved: those enclosing elements and their payloads are omitted when you save. `
    + 'Only direct simulation extensions are kept.');
  if (!extensions.length) return tree;
  const kinds = new Set<string>();
  let enabled = 0;
  for (const ext of extensions) {
    const id = ext.getAttribute('extensionid') ?? '';
    const normalized = id.replace(/^net\.sf\.openrocket\./, 'info.openrocket.core.');
    if (normalized === 'info.openrocket.core.simulation.extension.impl.ScriptingExtension') {
      // ConfigHandler's later entries replace earlier entries of the same key.
      const entries = Array.from(ext.querySelectorAll(':scope > entry'));
      const invalid = () => cautionNote(notes, 'I04.enum', 'An unreadable simulation extension setting was ignored when describing the extension. Its original XML is kept; the app does not run it.');
      const language = replayXml(ext, entries.filter(e => e.getAttribute('key') === 'language'), 'JavaScript', (raw, field) =>
        field.getAttribute('type') === 'string' ? raw.trim() : undefined, invalid);
      kinds.add(`${noteField(language, 100)} script`);
      const isEnabled = replayXml(ext, entries.filter(e => e.getAttribute('key') === 'enabled'), false, (raw, field) =>
        field.getAttribute('type') === 'boolean' && /^(true|false)$/i.test(raw.trim()) ? raw.trim().toLowerCase() === 'true' : undefined, invalid);
      if (isEnabled) enabled++;
    } else if (normalized === 'info.openrocket.core.simulation.extension.impl.JavaCode') kinds.add('Java code');
    // Own keys only: a file-sourced id like "constructor" must not read Object.prototype.
    else if (Object.hasOwn(EXAMPLE_NAMES, normalized)) kinds.add(EXAMPLE_NAMES[normalized]!);
    else kinds.add(id ? noteField(id, 160) : 'unknown extension');
  }
  cautionNote(notes, 'I02.not-run', `This file contains ${extensions.length} simulation extension${extensions.length === 1 ? '' : 's'} `
    + `(${[...kinds].join(', ')}): the app keeps them when you save as .ork but does not run them; flights here run without them.`
    + (enabled ? ` ${enabled} script${enabled === 1 ? ' is' : 's are'} enabled in the file: desktop OpenRocket would run `
      + `them if trusted on that computer; the app's numbers may differ.` : ''));
  const configIds = sims.map(sim => simulationConfigId(sim, notes));
  const groups = sims.map((sim, i): ExtensionSimulation => ({
    configId: configIds[i] ?? chosenConfigId,
    ...(!hasConfigurations && configIds[i] === configIds[0] ? { defaultSimulation: true } : {}),
    name: simulationScalarText(sim, ':scope > name', notes),
    xml: retained[i]!,
  }));
  // Retain non-extension siblings sharing an id as separate simulations too:
  // attaching a scripted run to a previously plain run changes desktop physics.
  const owners = new Set(groups.filter(g => g.xml.length).map(g => g.configId));
  return { ...tree, orkSimulationExtensions: groups.filter((g, i) => owners.has(g.configId)
    && (g.xml.length > 0 || sims[i]?.getAttribute('mmrappflight') !== 'true')) } as ExtensionTree;
}

/** Desktop 24.12's display names for its bundled example extensions (each class's
 * getName(); CSVSave has none, so desktop shows its class name). Unknown ids stay verbatim. */
const EXAMPLE_NAMES: Readonly<Record<string, string>> = Object.fromEntries(Object.entries({
  AirStart: 'Air-start',
  RollControl: 'Roll Control',
  StopSimulation: 'Stop Simulation',
  PrintSimulation: 'Print Simulation Values',
  DampingMoment: 'Damping Moment Coefficient (Cdm)',
  CSVSave: 'CSVSave',
}).map(([cls, name]) => [`info.openrocket.core.simulation.extension.example.${cls}`, name]));

/** Revalidate raw XML from autosave before inserting it into an output file.
 * A corrupt session must never turn a stored string into arbitrary sibling XML. */
export function preservedSimulationExtensions(tree: RocketTree): readonly ExtensionSimulation[] {
  const groups = (tree as ExtensionTree).orkSimulationExtensions;
  if (groups === undefined) return [];
  if (!Array.isArray(groups)) throw new Error('Stored simulation extensions are invalid; the file was not saved.');
  let total = 0;
  for (const group of groups) {
    if (!group || (group.configId !== null && !validConfigId(group.configId))
      || (group.name !== null && typeof group.name !== 'string') || !Array.isArray(group.xml)
      || (group.defaultSimulation !== undefined && group.defaultSimulation !== true)) {
      throw new Error('Stored simulation extensions are invalid; the file was not saved.');
    }
    for (const raw of group.xml) {
      if (typeof raw !== 'string') throw new Error('Stored simulation extensions are invalid; the file was not saved.');
      total = addBytes(total, raw);
      const wrapped = `<openrocket><simulations><simulation>${raw}</simulation></simulations></openrocket>`;
      const slices = extensionXmlBySimulation(wrapped);
      if (slices.length !== 1 || slices[0]?.length !== 1 || slices[0][0] !== raw) {
        throw new Error('Stored simulation extension XML is invalid; the file was not saved.');
      }
      parseXml(raw, 'Stored simulation extension XML is invalid; the file was not saved.');
    }
  }
  return groups;
}

export function simulationExtensionLossNotes(tree: RocketTree, format: '.rkt' | '.CDX1'): string[] {
  return preservedSimulationExtensions(tree).some(g => g.xml.length)
    ? [`Simulation extensions are not carried in ${format}. Save a .ork file to keep them for desktop OpenRocket.`] : [];
}
