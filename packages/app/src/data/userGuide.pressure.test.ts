import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GUIDE_SECTIONS } from './userGuide.js';

describe('the guide describes CDX1 launch pressure', () => {
  const markdown = readFileSync(new URL('../../user-guide.md', import.meta.url), 'utf8');
  const shipped = GUIDE_SECTIONS.map(section => section.html.replace(/<[^>]+>/g, '')).join('\n');

  it.each([['guide source', markdown], ['shipped guide', shipped]])('%s explains import and export', (_name, text) => {
    const required = [
      'RASAero II files store sea-level pressure.',
      'until you edit Station pressure or Site altitude',
      'the app converts the sea-level pressure in the file to station pressure using its site altitude',
      'From 28.00 to 31.00 inHg, the app uses the sea-level reading',
      'the app writes the sea-level equivalent of Station pressure, or zero when the field is blank',
      'the save note gives the pressure the app will use on reopening',
    ];
    for (const sentence of required) expect(text.includes(sentence), sentence).toBe(true);
    expect(text.includes('a file that states an altimeter setting instead of a pad reading')).toBe(false);
  });
});
