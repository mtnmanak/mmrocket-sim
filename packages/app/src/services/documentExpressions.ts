import type { RocketTree } from '@online-openrocket/engine';
import type { DocumentExpression, FlightTree } from '../model/design.js';
import { flagNote } from './importNotes.js';
import { noteField } from './noteField.js';
import type { XmlElement } from './xmlParse.js';
import { replayXml, stripXmlIllegal } from './xmlUtil.js';

/**
 * Desktop OpenRocket's custom expressions (`<datatypes>`, beside `<rocket>`): the user's own plot quantities, such
 * as 0.5 * Vt^2 * P / (T*287). The app does not calculate them. It carries them through a save, so that a design
 * opened here and saved again still has them on the desktop. Until v0.279 a save dropped them without a word.
 */
const LIMIT = 100;
/** Longest text kept per field; a file or a stored session must not carry an unbounded payload through every autosave. */
const LENGTHS = { name: 200, symbol: 50, unit: 50, expression: 2000 } as const;

/** One validator for the file, browser storage and the writer. */
export function cleanDocumentExpressions(raw: unknown, notes?: string[]): DocumentExpression[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    notes?.push(`Custom expressions: 1 unreadable list was removed; expected a list (limit ${LIMIT} entries).`);
    return [];
  }
  const kept: DocumentExpression[] = [];
  let invalid = 0, capped = 0;
  for (const entry of raw as unknown[]) {
    const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const text = (key: keyof typeof LENGTHS): string | undefined => {
      const value = e[key];
      // The text stays as the desktop wrote it, spaces included. One that XML cannot carry is refused, not shortened:
      // the writer would drop the character and change the formula.
      return typeof value === 'string' && value.length <= LENGTHS[key] && stripXmlIllegal(value) === value ? value : undefined;
    };
    const name = text('name'), symbol = text('symbol'), unit = text('unit'), expression = text('expression');
    // A blank unit is a quantity without one; the desktop needs the other three.
    if (!name?.trim() || !symbol?.trim() || unit === undefined || !expression?.trim()) { invalid++; continue; }
    if (kept.length >= LIMIT) { capped++; continue; }
    kept.push({ name, symbol, unit, expression });
  }
  const repairs = [invalid ? `${invalid} removed because the name, symbol or formula is missing or unreadable, or a text is too long` : '',
    capped ? `${capped} omitted past the limit of ${LIMIT}` : ''].filter(Boolean);
  if (repairs.length) notes?.push(`Custom expressions: ${repairs.join('; ')}.`);
  return kept;
}

export function sanitizeDocumentExpressions<T extends RocketTree>(tree: T, notes?: string[]): T {
  const raw = (tree as FlightTree).documentExpressions;
  if (raw === undefined) return tree;
  const documentExpressions = cleanDocumentExpressions(raw, notes);
  // A clean tree keeps its identity, as in sanitizeTree.
  if (Array.isArray(raw) && raw.length === documentExpressions.length && raw.every((e, i) => {
    const clean = documentExpressions[i]!;
    return Object.keys(e).length === 4 && e.name === clean.name && e.symbol === clean.symbol && e.unit === clean.unit
      && e.expression === clean.expression;
  })) return tree;
  return { ...tree, documentExpressions };
}

/**
 * As desktop 24.12 reads them (DatatypeHandler, CustomExpressionHandler): the first block only, entries whose source is
 * "customexpression", the last of a repeated field, and a unit only when its unittype is "auto".
 */
export function readDocumentExpressions(root: XmlElement, notes: string[]): DocumentExpression[] {
  const children = (el: XmlElement, tag: string) => Array.from(el.children).filter(child => child.tagName === tag);
  const last = (el: XmlElement, fields: XmlElement[]) => replayXml(el, fields, '', raw => raw);
  const block = children(root, 'datatypes')[0];
  const expressions = cleanDocumentExpressions((block ? children(block, 'type') : [])
    .filter(el => el.getAttribute('source') === 'customexpression').map(el => ({
      name: last(el, children(el, 'name')), symbol: last(el, children(el, 'symbol')),
      unit: last(el, children(el, 'unit').filter(unit => unit.getAttribute('unittype') === 'auto')),
      expression: last(el, children(el, 'expression')) })), notes);
  if (expressions.length) {
    const names = expressions.slice(0, 5).map(e => `“${noteField(e.name)}”`).join(', ');
    const more = expressions.length > 5 ? ` and ${expressions.length - 5} more` : '';
    flagNote(notes, { kind: 'I02.custom-expressions', tier: 'information',
      text: `The file has ${expressions.length === 1 ? 'a custom expression' : `${expressions.length} custom expressions`} for plots in desktop OpenRocket: ${names}${more}. `
        + `The app keeps ${expressions.length === 1 ? 'it' : 'them'} when you save as .ork, but does not calculate ${expressions.length === 1 ? 'it' : 'them'}.` });
  }
  return expressions;
}
