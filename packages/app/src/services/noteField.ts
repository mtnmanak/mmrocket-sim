const marker = (ch: string): string => `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;
const DEFAULT_FIELD_LIMIT = 65536; // The saved EX note display can use a line this long.

/** Invisible fillers and the grapheme joiner are always shown as markers. */
export const noteFiller = /\u034f|\u115f|\u1160|\u17b4|\u17b5|\u3164|\uffa0/u;

const EMOJI_SELECTOR = '\ufe0f';
export const noteVariationSelector = /[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u;
const pictographic = /\p{Extended_Pictographic}/u;

/** Check the raw sequence, before stripping controls or clipping the displayed name. */
export function attachedNoteSelector(ch: string, left?: string, right?: string): boolean {
  if (left === undefined || /\p{Default_Ignorable_Code_Point}/u.test(left)) return false;
  if (/[\u{e0100}-\u{e01ef}]/u.test(ch)) return /\p{Ideographic}/u.test(left);
  // JavaScript exposes properties of the base, rather than a registry of pairs.
  if (ch === '\ufe0e' || ch === EMOJI_SELECTOR) {
    // A bare ASCII digit in a file name keeps the app's previous spelling.
    if (/^[0-9#*]$/.test(left)) return right === '\u20e3';
    return /\p{Emoji}/u.test(left) || pictographic.test(left);
  }
  return !/[\x00-\x7f]/.test(left) && /[\p{L}\p{M}\p{N}\p{S}]/u.test(left)
    && /[\p{Script=Han}\p{Script=Myanmar}\p{Script=Phags_Pa}\p{Sm}]/u.test(left);
}

export const noteShapingNeighbour = (ch: string | undefined, before?: string): ch is string => ch !== undefined
  && (ch === EMOJI_SELECTOR ? pictographic.test(before ?? '')
    : !/[\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(ch)
      && /[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Modifier}]/u.test(ch));

export function cleanNoteControls(text: string): string {
  return text.replace(/\t/g, ' ').replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/gu, '');
}

/** Also used at the API boundary, after producers have added their delimiters. */
export function noteText(text: string): string {
  return formatNote(text, false, Infinity);
}

function formatNote(text: string, escapeQuotes: boolean, limit: number): string {
  // As at the API boundary, shaping needs visible immediate raw code points
  // on BOTH sides, before removing line controls can create new neighbours.
  const shaping = text.replace(/[\u200c\u200d\p{Variation_Selector}]/gu, (ch, at: number, source: string) => {
    const preceding = Array.from(source.slice(Math.max(0, at - 4), at));
    const left = preceding.at(-1);
    const next = source.codePointAt(at + ch.length);
    const right = next === undefined ? undefined : String.fromCodePoint(next);
    if (/\p{Variation_Selector}/u.test(ch)) {
      return !noteVariationSelector.test(ch) || attachedNoteSelector(ch, left, right) ? ch : marker(ch);
    }
    const ascii = (c: string | undefined) => c !== undefined && /[\x00-\x7f]/.test(c);
    return noteShapingNeighbour(left, preceding.at(-2)) && noteShapingNeighbour(right)
      && !(ascii(left) && ascii(right)) ? ch : marker(ch);
  });
  const source = cleanNoteControls(shaping);
  const special = /\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f}|[\p{Cf}\p{Default_Ignorable_Code_Point}]+|\[U\+[0-9A-F]{4,6}\]|[\u201c\u201d]/gu;
  let result = '';
  let start = 0;
  const appendPlain = (end: number) => {
    let cut = Math.min(end, start + limit - result.length);
    if (cut < end && /[\ud800-\udbff]/.test(source[cut - 1] ?? '')) cut--;
    result += source.slice(start, cut);
    return cut === end;
  };
  for (const match of source.matchAll(special)) {
    const [ch] = match;
    const at = match.index;
    if (!appendPlain(at) || result.length === limit) return result;
    start = at + ch.length;
    if (/^[\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(ch)) {
      // Joiners and selectors belong in scripts and emoji. Treat a mixed run
      // as one span so invisible neighbours cannot hide ASCII camouflage.
      const left = source[at - 1], right = source[start];
      const asciiChar = (c: string | undefined) => c !== undefined && /[\x00-\x7f]/.test(c);
      const edge = (c: string | undefined) => c === undefined || /[\u201c\u201d]/.test(c);
      const ascii = (edge(left) && edge(right)) || (asciiChar(left) && (asciiChar(right) || edge(right)))
        || (edge(left) && asciiChar(right));
      // Mongolian selectors still use the legacy handling for this span.
      for (const point of ch) {
        const shown = !/[\u200c\u200d]/u.test(point) && !noteVariationSelector.test(point)
          && (ascii || /\p{Cf}/u.test(point) || noteFiller.test(point))
          ? marker(point) : point;
        if (result.length + shown.length > limit) return result;
        result += shown;
        if (result.length === limit) return result;
      }
    } else {
      const shown = escapeQuotes && /^[\u201c\u201d]$/u.test(ch) ? marker(ch) : ch;
      if (result.length + shown.length > limit) return result;
      result += shown;
    }
  }
  appendPlain(source.length);
  return result;
}

/** File spans must be single-line and cannot close the producer's quote pair. */
export function noteField(text: string, max?: number): string {
  let cut = text;
  const sourceLimit = max ?? DEFAULT_FIELD_LIMIT;
  // Bound file fields before cleaning so each escape marker stays intact.
  if (Number.isFinite(sourceLimit) && text.length > sourceLimit) {
    let remaining = Math.trunc(sourceLimit);
    if (remaining < 0) for (const _ of text) remaining++;
    let end = 0;
    if (remaining > 0) {
      for (const ch of text) {
        end += ch.length;
        if (--remaining === 0) break;
      }
    }
    cut = text.slice(0, end);
  }
  return formatNote(cut, true, max === undefined ? DEFAULT_FIELD_LIMIT : Infinity);
}

export const NOTE_NAME_LIMIT = 5;

export function noteNameSample<T>(items: readonly T[], describe: (item: T) => string): string {
  const omitted = items.length - NOTE_NAME_LIMIT;
  return items.slice(0, NOTE_NAME_LIMIT).map(describe).join(', ') + (omitted > 0 ? ` and ${omitted} more` : '');
}

/** S1b-g4: cap the displayed list of ignored source element names. */
export function noteFileNames(names: ReadonlySet<string>): string {
  const shown: string[] = [];
  for (const name of names) {
    if (shown.length === NOTE_NAME_LIMIT) break;
    shown.push(noteField(name, 80));
  }
  const omitted = names.size - shown.length;
  return `${shown.join(', ')}${omitted ? ` and ${omitted} more` : ''}`;
}
