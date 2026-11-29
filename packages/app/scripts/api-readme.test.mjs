import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Keep these public claims consistent with the Worker's summary and flight options.
// Runtime route tests cover the behavior; these catch stale prose surviving a rewrite.
const readme = readFileSync(new URL('../../api/README.md', import.meta.url), 'utf8');

it('describes recorded ignition and its no-events fallback rather than installed motors', () => {
  expect(readme).not.toContain('installed motors with counts');
  expect(readme).not.toContain('The motor list uses post-projection ignition');
  expect(readme).toMatch(/recorded `IGNITION` event/);
  expect(readme).toContain('If no mount has recorded ignition');
  expect(readme).toContain('knownUnlitIgnition');
});

it('does not claim the Worker runs Mach probes', () => {
  expect(readme).not.toContain('including auto-delay and Mach probes');
  expect(readme).toContain('The Worker runs no Mach probes.');
});

it('describes summary airspeed grading and the legacy recovery-opening fallback', () => {
  expect(readme).toMatch(/Summary series include local sound speed \(`Vs`\)[^.]*graded on airspeed/);
  expect(readme).toContain('risk of damage to the recovery gear or airframe');
  expect(readme).toContain('Older results without usable Mach and sound-speed samples retain the ground-speed fallback');
  expect(readme).toContain('must be repeated before the next API deploy');
});
