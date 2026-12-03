const marker = (ch: string): string => `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;

/** Also used at the API boundary, after producers have added their delimiters. */
export function noteText(text: string): string {
  // As at the API boundary, shaping needs visible immediate raw code points
  // on BOTH sides, before removing line controls can create new neighbours.
  const visible = (c: string | undefined, before?: string) => c !== undefined
    && (c === '\ufe0f' && /\p{Extended_Pictographic}/u.test(before ?? '')
      || !/[\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(c)
        && /[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Modifier}]/u.test(c));
  const joiners = text.replace(/[\u200c\u200d]/gu, (ch, at: number, source: string) => {
    const preceding = Array.from(source.slice(Math.max(0, at - 4), at));
    const left = preceding.at(-1);
    const right = at + 1 < source.length ? String.fromCodePoint(source.codePointAt(at + 1)!) : undefined;
    const ascii = (c: string | undefined) => c !== undefined && /[\x00-\x7f]/.test(c);
    return visible(left, preceding.at(-2)) && visible(right) && !(ascii(left) && ascii(right)) ? ch : marker(ch);
  });
  return joiners.replace(/\t/g, ' ').replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/gu, '')
    .replace(/\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f}|[\p{Cf}\p{Default_Ignorable_Code_Point}]+/gu, (ch, at: number, source: string) => {
      if (ch.startsWith('\u{1f3f4}')) return ch;
      // Joiners and selectors belong in scripts and emoji. Treat a mixed run
      // as one span so invisible neighbours cannot hide ASCII camouflage.
      const left = source[at - 1], right = source[at + ch.length];
      const asciiChar = (c: string | undefined) => c !== undefined && /[\x00-\x7f]/.test(c);
      const edge = (c: string | undefined) => c === undefined || /[\u201c\u201d]/.test(c);
      const ascii = (edge(left) && edge(right)) || (asciiChar(left) && (asciiChar(right) || edge(right)))
        || (edge(left) && asciiChar(right));
      // Remaining joiners were already checked against their raw neighbours.
      return Array.from(ch, c => (!/[\u200c\u200d]/u.test(c) && (ascii || /\p{Cf}/u.test(c))) ? marker(c) : c).join('');
    });
}

/** File spans must be single-line and cannot close the producer's quote pair. */
export function noteField(text: string, max = Infinity): string {
  const cut = Number.isFinite(max) ? Array.from(text).slice(0, max).join('') : text;
  return noteText(cut).replace(/[\u201c\u201d]/gu, marker);
}
