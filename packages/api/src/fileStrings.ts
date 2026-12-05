import { displayEcho, FILENAME_ECHO_MAX } from './filenameEcho.js';
import { cleanNoteControls, noteField, noteText } from '../../app/src/services/noteField.js';

/** Per-entry bound: the structured aggregate is rebuilt without a combined cut. */
export const NOTE_ECHO_MAX = 4000;
/** Warning messages may contain names without quotes; bound the entire message. */
export const WARNING_ECHO_MAX = 1000;
const marker = (ch: string): string => `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;
const ignorable = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const visibleNeighbour = (ch: string | undefined, before?: string): ch is string => ch !== undefined
  && (ch === '\ufe0f' && /\p{Extended_Pictographic}/u.test(before ?? '')
    || !ignorable.test(ch) && /[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Modifier}]/u.test(ch));

function previousPoint(text: string, end: number): number {
  const last = text.charCodeAt(end - 1), first = text.charCodeAt(end - 2);
  return end - (last >= 0xdc00 && last <= 0xdfff && first >= 0xd800 && first <= 0xdbff ? 2 : 1);
}

function pointAt(text: string, at: number): string | undefined {
  const point = text.codePointAt(at);
  return point === undefined ? undefined : String.fromCodePoint(point);
}

/** Decide visibility from raw neighbours even when emitting only an end of the name. */
function* visibleNotePoints(text: string, start = 0, end = text.length, rawStart = start): Generator<string> {
  const leftAt = previousPoint(text, start);
  let left = leftAt >= rawStart ? pointAt(text, leftAt) : undefined;
  const beforeAt = previousPoint(text, leftAt);
  let before = beforeAt >= rawStart ? pointAt(text, beforeAt) : undefined;
  for (let at = start; at < end;) {
    const ch = pointAt(text, at)!;
    at += ch.length;
    const right = at < end ? pointAt(text, at) : undefined;
    if (!ignorable.test(ch) || (ch === '\ufe0f' && /\p{Extended_Pictographic}/u.test(left ?? ''))) yield ch;
    else {
      // Fillers and bidi controls never supply shaping, and both neighbours must be visible.
      const shaping = visibleNeighbour(left, before) && visibleNeighbour(right)
        && !/\p{Bidi_Control}|\u034f|\u115f|\u1160|\u17b4|\u17b5|\u3164|\uffa0/u.test(ch)
        && noteText((before ?? '') + left + ch + right).includes(ch);
      yield shaping ? ch : marker(ch);
    }
    before = left;
    left = ch;
  }
}

function displayNoteName(name: string): string {
  const points: string[] = [];
  for (const point of visibleNotePoints(name)) {
    points.push(point);
    if (points.length > FILENAME_ECHO_MAX) break;
  }
  // Select DATA's raw head and tail as tokens, so selection cannot split an
  // expanded marker or change the neighbours used to decide visibility.
  const tail = 16;
  let end = FILENAME_ECHO_MAX - tail - 1;
  // Keep a retained shaping run's right neighbour with it. Spend tail
  // points rather than making the ellipsis its new neighbour.
  while (ignorable.test(points[end - 1] ?? '')) end++;
  let kept = points;
  if (points.length > FILENAME_ECHO_MAX) {
    let start = name.length;
    for (let i = end + 1; i < FILENAME_ECHO_MAX; i++) start = previousPoint(name, start);
    const last = [...visibleNotePoints(name, start, name.length, 0)];
    let first = 0;
    while (ignorable.test(last[first] ?? '')) first++;
    kept = [...points.slice(0, end), '\u2026', ...last.slice(first)];
  }
  return kept.map(ch => ch.startsWith('[U+') ? ch : displayEcho(ch)).join('');
}

function boundedEcho(text: string, max: number, truncated = false): string {
  const safe = noteText(text);
  if (!truncated && Array.from(safe).length <= max) return safe;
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

/** Keep only the prefix needed for the final cut, plus the next shaping neighbours. */
function boundedVisibleEcho(points: Iterable<string>, max: number, quoted = false): string {
  const iterator = points[Symbol.iterator]();
  let text = '', size = 0;
  for (let next = iterator.next(); !next.done; next = iterator.next()) {
    const shown = quoted && /^[\u201c\u201d]$/u.test(next.value) ? marker(next.value) : cleanNoteControls(next.value);
    text += shown;
    size += shown.length <= 2 ? Number(shown.length > 0) : shown.length;
    if (size <= max + 2) continue;
    // Literal marker spellings are atomic too, even when the closing bracket is beyond this prefix.
    const pending = /\[U\+[0-9A-F]*$/u.exec(text);
    if (pending) {
      let hasHex = pending[0].length > 3;
      for (let rest = iterator.next(); !rest.done; rest = iterator.next()) {
        const point = cleanNoteControls(rest.value);
        if (point === '') continue;
        if (/^[0-9A-F]$/u.test(point)) { hasHex = true; continue; }
        if (point === ']' && hasHex) return boundedEcho(text.slice(0, pending.index), max, true);
        break;
      }
    }
    break;
  }
  return boundedEcho(text, max);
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
  return boundedVisibleEcho(visibleNotePoints(text), max);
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
  function* messagePoints(): Generator<string> {
    let at = 0;
    for (const match of text.matchAll(NAME_SPAN)) {
      yield* visibleNotePoints(text, at, match.index);
      const name = match[1] ?? match[3] ?? '';
      // Match the raw source snapshot before interpreting the displayed spelling.
      yield match[1] !== undefined ? '"' : '\u201c';
      yield* options.names?.includes(name) ? warningName(name) : boundedVisibleEcho(visibleNotePoints(name), 200, true);
      yield match[2] ?? match[4] ?? '';
      at = match.index + match[0].length;
    }
    yield* visibleNotePoints(text, at);
  }
  const bounded = boundedVisibleEcho(messagePoints(), WARNING_ECHO_MAX);
  return options.format ? boundedEcho(options.format(bounded), WARNING_ECHO_MAX) : bounded;
}
