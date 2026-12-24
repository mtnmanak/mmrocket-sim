const cp = String.fromCodePoint;
const ideograph = cp(0x845b);
const heart = cp(0x2764);
const accent = cp(0xe9);

export const noteVariationCases = [
  [ideograph + cp(0xe0100), ideograph + cp(0xe0100)],
  [ideograph + cp(0xe01ef), ideograph + cp(0xe01ef)],
  [heart + cp(0xfe0e) + ' Booster', heart + cp(0xfe0e) + ' Booster'],
  [heart + cp(0xfe0f), heart + cp(0xfe0f)],
  [cp(0x203c, 0xfe0f), cp(0x203c, 0xfe0f)],
  ['1' + cp(0xfe0f, 0x20e3), '1' + cp(0xfe0f, 0x20e3)],
  ['1' + cp(0xfe0e, 0x20e3), '1' + cp(0xfe0e, 0x20e3)],
  [ideograph + cp(0xfe00), ideograph + cp(0xfe00)],
  [cp(0x2229, 0xfe00), cp(0x2229, 0xfe00)],
  ...[0x180b, 0x180c, 0x180d, 0x180f].map(selector => [
    cp(0x1820, selector, 0x1820), cp(0x1820, selector, 0x1820),
  ] as const),
  ['A' + cp(0x180b) + 'B', 'A[U+180B]B'],
  ...['+', '<', '=', '>', '|', '~'].map(sign => ['Stage' + sign + cp(0xfe00), 'Stage' + sign + '[U+FE00]'] as const),
  [accent + cp(0xfe00, 0x2014), accent + '[U+FE00]' + cp(0x2014)],
  [accent + cp(0xfe0e) + accent, accent + '[U+FE0E]' + accent],
  [accent + cp(0xe0100) + accent, accent + '[U+E0100]' + accent],
  [ideograph + '\n' + cp(0xe0100), ideograph + '[U+E0100]'],
  [cp(0xfe0e) + heart, '[U+FE0E]' + heart],
] as const;
