import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// The kernel once built a text of its whole event queue for every event of a
// flight, for a trace log that nothing prints. A flight queues one event per
// thrust-curve point and motor mount, so two stages with ten mounts each spent
// 25 of 30 seconds on that text. patches/LEDGER.md, 2026-12-25.
it('the built kernel does not write out its event queue at every event', () => {
  const kernel = readFileSync(new URL('../vendor/orkengine.mjs', import.meta.url), 'utf8');
  expect(kernel.includes('Handling event ')).toBe(true);
  expect(kernel.includes('Remaining EventQueue')).toBe(false);
});
