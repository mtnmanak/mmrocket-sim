import { displayEcho, FILENAME_ECHO_MAX } from './filenameEcho.js';
import { noteField, noteText } from '../../app/src/services/noteField.js';

/** Per-entry bound: the structured aggregate is rebuilt without a combined cut. */
export const NOTE_ECHO_MAX = 4000;
/** Warning messages may contain names without quotes; bound the entire message. */
export const WARNING_ECHO_MAX = 1000;
const marker = (ch: string): string => `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;
const ignorable = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const visibleNeighbour = (ch: string | undefined, before?: string): ch is string => ch !== undefined
  && (ch === '\ufe0f' && /\p{Extended_Pictographic}/u.test(before ?? '')
    || !ignorable.test(ch) && /[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Modifier}]/u.test(ch));

/** Decide visibility once, using immediate raw code points before any trim, cut or escaping. */
function visibleNotePoints(text: string): string[] {
  const points = Array.from(text);
  return points.map((ch, at) => {
    if (!ignorable.test(ch)) return ch;
    const left = points[at - 1], right = points[at + 1];
    if (ch === '\ufe0f' && /\p{Extended_Pictographic}/u.test(left ?? '')) return ch;
    // Keep the shared script/emoji shaping judgement, with visible neighbours
    // required on BOTH sides. Fillers and bidi controls never supply shaping.
    const shaping = visibleNeighbour(left, points[at - 2]) && visibleNeighbour(right)
      && !/\p{Bidi_Control}|\u034f|\u115f|\u1160|\u17b4|\u17b5|\u3164|\uffa0/u.test(ch)
      && noteText((points[at - 2] ?? '') + left + ch + right).includes(ch);
    return shaping ? ch : marker(ch);
  });
}

function displayNoteName(name: string): string {
  const points = visibleNotePoints(name);
  // Select DATA's raw head and tail as tokens, so selection cannot split an
  // expanded marker or change the neighbours used to decide visibility.
  const tail = 16;
  let end = FILENAME_ECHO_MAX - tail - 1;
  // Keep a retained shaping run's right neighbour with it. Spend tail
  // points rather than making the ellipsis its new neighbour.
  while (ignorable.test(points[end - 1] ?? '')) end++;
  let start = points.length - (FILENAME_ECHO_MAX - end - 1);
  while (ignorable.test(points[start] ?? '')) start++;
  const kept = points.length > FILENAME_ECHO_MAX
    ? [...points.slice(0, end), '\u2026', ...points.slice(start)] : points;
  return kept.map(ch => ch.startsWith('[U+') ? ch : displayEcho(ch)).join('');
}

function boundedEcho(text: string, max: number): string {
  const safe = noteText(text);
  if (Array.from(safe).length <= max) return safe;
  let shown = '';
  let size = 0;
  for (const token of safe.match(/\[U\+[0-9A-F]+\]|[^]/gu) ?? []) {
    const length = token.startsWith('[U+') ? token.length : 1;
    if (size + length >= max) break;
    shown += token;
    size += length;
  }
  // Never leave a shaping character beside a newly inserted ellipsis.
  return shown.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]$/u, '') + '\u2026';
}
/** Bound a producer's already-projected name after it adds a duplicate suffix.
 * This selects display text only; it never decides character visibility again. */
export function boundWarningName(shown: string): string {
  if (Array.from(shown).length <= 200) return shown;
  const tokens = shown.match(/\[U\+[0-9A-F]+\]|[^]/gu) ?? [];
  let head = '', tail = '';
  for (const token of tokens) {
    if (Array.from(head + token).length > 183) break;
    head += token;
  }
  head = head.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]$/u, '');
  for (const token of [...tokens].reverse()) {
    if (Array.from(token + tail).length > 16) break;
    tail = token + tail;
  }
  tail = tail.replace(/^[\p{Cf}\p{Default_Ignorable_Code_Point}]+/u, '');
  return head + '\u2026' + tail;
}
/** Strip file line controls; only structured note boundaries add newlines. */
export function noteEcho(text: string, max = NOTE_ECHO_MAX): string {
  return boundedEcho(visibleNotePoints(text).join(''), max);
}
/** Notes have nested groups and line arrays; no importer-specific shape can skip the boundary. */
export function noteStrings<T>(value: T): T {
  if (typeof value === 'string') return noteEcho(value) as T;
  if (Array.isArray(value)) return value.map(item => noteStrings(item)) as T;
  if (value && typeof value === 'object') {
    const result = Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
      key === 'part' && typeof item === 'string' ? warningName(item)
        : key === 'configuration' && typeof item === 'string' ? boundedEcho(displayNoteName(item), 200) : noteStrings(item)]));
    const group = result.group as { heading?: string; lines?: { text: string }[] } | undefined;
    if (typeof result.text === 'string' && Array.isArray(group?.lines)) {
      const raw = value as unknown as { text: string; group: { heading?: string; lines: { text: string }[] } };
      const entries = [...(raw.group.heading === undefined ? [] : [raw.group.heading]), ...raw.group.lines.map(line => line.text)];
      let at = 0;
      let text = '';
      let aligned = true;
      for (const [i, entry] of entries.entries()) {
        const start = raw.text.indexOf(entry, at + (i ? 1 : 0));
        const gap = raw.text.slice(at, start);
        if (start < at || (i ? !/^\n+$/.test(gap) : !/^\n*$/.test(gap))) { aligned = false; break; }
        text += gap + noteEcho(entry);
        at = start + entry.length;
      }
      // Empty entries are absent from the display group, but remain in the app's text.
      result.text = aligned && /^\n*$/.test(raw.text.slice(at)) ? text + raw.text.slice(at)
        : [group.heading, ...group.lines.map(line => line.text)].filter(item => item !== undefined).join('\n');
    }
    return result as T;
  }
  return value;
}

/** A quoted name: a straight "\u2026" pair, or \u201c\u2026\u201d paired by direction; an opening quote with no close runs to the end. */
const NAME_SPAN = /"([^"]*)("|$)|\u201c([^\u201d]*)(\u201d|$)/g;
/** Project source metadata exactly as quoted warning names will be shown. */
export function warningName(name: string): string {
  const shown = noteField(displayNoteName(name));
  // Preserve the documented structured-name whitespace collapse when an
  // invisible character was marked. Visibility was already decided on raw input.
  if (ignorable.test(name) && shown.includes('[U+')) return boundedEcho(shown.trim().replace(/\s+/g, ' '), 200);
  return boundedEcho(shown, 200);
}
/**
 * Bound each quoted name to the display rule and the whole message to WARNING_ECHO_MAX.
 * App text outside a span is cut only by the message bound: \u2019 is the app's own
 * apostrophe, so single quotes delimit nothing. A name that itself holds a closing
 * quote splits its span, and the part outside is held only by the message bound.
 */
export function warningEcho(text: string, options: {
  names?: readonly string[];
  format?: (shown: string) => string;
} = {}): string {
  let shown = '', at = 0;
  for (const match of text.matchAll(NAME_SPAN)) {
    shown += visibleNotePoints(text.slice(at, match.index)).join('');
    const name = match[1] ?? match[3] ?? '';
    // Match a source snapshot while it is still raw. Never feed its display
    // spelling back through the neighbour rule when formatting the message.
    const projected = options.names?.includes(name) ? warningName(name)
      : boundedEcho(noteField(visibleNotePoints(name).join('')), 200);
    shown += (match[1] !== undefined ? '"' : '\u201c') + projected + (match[2] ?? match[4] ?? '');
    at = match.index + match[0].length;
  }
  shown += visibleNotePoints(text.slice(at)).join('');
  const bounded = boundedEcho(shown, WARNING_ECHO_MAX);
  return options.format ? boundedEcho(options.format(bounded), WARNING_ECHO_MAX) : bounded;
}
