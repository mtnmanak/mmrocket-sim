/** Wrap standalone SVG text using one em per code point to allow for wide glyphs. */
export function wrapSvgLabel(text: string, width: number, fontSize: number): string[] {
  const chars = Array.from(text);
  const limit = Math.max(1, Math.floor(width / fontSize));
  if (chars.length <= limit) return [text];
  const lines: string[] = [];
  let start = 0;
  while (start + limit < chars.length) {
    const space = chars.slice(start, start + limit + 1).lastIndexOf(' ');
    const end = start + (space > 0 ? space : limit);
    lines.push(chars.slice(start, end).join(''));
    start = end + (space > 0 ? 1 : 0);
  }
  if (start < chars.length) lines.push(chars.slice(start).join(''));
  return lines;
}
