import { expect, it } from 'vitest';
import type { EngineWarning } from '@online-openrocket/engine';
import { boundedWarningEvidence, compactStoredWarnings, MAX_STORED_WARNINGS, restoredWarnings, storedWarnings } from './storedWarnings.js';
import { formatWarning } from './simWarnings.js';

it('S7a-4 drops malformed warning keys and messages while retaining valid evidence', () => {
  const good = { key: 'LargeAOA', message: 'kept' };
  const warnings = [null, [], {}, { key: 1 }, { key: 'LargeAOA', message: {} }, good,
    { key: 'Other' }] as unknown as EngineWarning[];
  expect(storedWarnings(warnings)).toEqual([good, { key: 'Other' }, expect.objectContaining({ key: 'StoredWarningsUnavailable' })]);
  expect(storedWarnings([good])?.[0]).toBe(good);
  const recovered = restoredWarnings(warnings)!;
  expect(recovered.at(-1)?.message).toContain('does not mean the flight had none');
  expect(restoredWarnings(recovered)).toBe(recovered);
});

it('bounds restored evidence while preserving stop and HIGH signals', () => {
  const warnings = Array.from({ length: MAX_STORED_WARNINGS + 1 }, () => ({ key: 'Joint', message: 'Gap' }));
  const critical = [{ key: 'SIM_ABORT' }, { key: 'Danger', message: 'Unsafe', priority: 'HIGH' as const }];
  const all = [...warnings, ...critical] as EngineWarning[];
  expect(storedWarnings(all)).toBe(all);
  expect(restoredWarnings(all)).toEqual([
    { key: 'SIM_ABORT', message: '' }, critical[1], expect.objectContaining({ key: 'StoredWarningsUnavailable' }),
  ]);
  expect(restoredWarnings([{ key: 'SIM_ABORT' } as EngineWarning])).toEqual([{ key: 'SIM_ABORT' }]);
});

it('round 2 S1a-g4 compacts warning evidence within its own character cap', () => {
  const warnings = Array.from({ length: 16 }, () => ({
    key: 'H', priority: 'HIGH' as const, message: 'x'.repeat(16380),
  }));
  expect(boundedWarningEvidence(warnings)).toBe(false);
  const restored = restoredWarnings(warnings)!;
  expect(boundedWarningEvidence(restored)).toBe(true);
  expect(restored[0]?.message).toBe(warnings[0]?.message);
  expect(restored.at(-1)?.key).toBe('StoredWarningsUnavailable');
  expect(restoredWarnings(restored)).toBe(restored);
});

it('round 2 S1a-g4 reserves distinct critical signals ahead of a long stop message', () => {
  const warnings = compactStoredWarnings([
    { key: 'SIM_ABORT', message: 'x'.repeat(300) },
    { key: 'INCOMPLETE_FLIGHT', message: 'Early stop' },
    { key: 'Danger', priority: 'HIGH', message: 'Look at the flight' },
  ], 520);
  expect(warnings.map(w => w.key)).toEqual(['SIM_ABORT', 'INCOMPLETE_FLIGHT', 'Danger', 'StoredWarningsUnavailable']);
  expect(warnings[1]?.message).toBe('Early stop');
  expect(warnings[2]?.message).toBe('Look at the flight');
  expect(JSON.stringify(warnings).length).toBeLessThanOrEqual(520);
});

it('S7a-4 formats a malformed message safely even before hydration', () => {
  expect(() => formatWarning({ key: 'LargeAOA', message: {} } as EngineWarning)).not.toThrow();
});

it.each(['SIM_ABORT', 'INCOMPLETE_FLIGHT'])('Dec21:S1d-b2 restores a %s even when its message is damaged', key => {
  const stop = { key, message: { invalid: true } } as unknown as EngineWarning;
  const filler = { key: 'Joint', message: 'Gap' };
  for (const warnings of [[stop], [...Array<EngineWarning>(MAX_STORED_WARNINGS).fill(filler), stop]]) {
    expect(restoredWarnings(warnings)).toEqual([
      { key, message: 'The saved flight stopped early.' },
      expect.objectContaining({ key: 'StoredWarningsUnavailable' }),
    ]);
  }
});

it.each([null, {}, 'warnings'])('marks a malformed saved warning list: %j', value => {
  expect(restoredWarnings(value as unknown as EngineWarning[])).toEqual([
    expect.objectContaining({ key: 'StoredWarningsUnavailable' }),
  ]);
});

it.each(['SIM_ABORT', 'INCOMPLETE_FLIGHT'])('bounds critical fallback output and keeps a late %s stop signal', key => {
  const warnings: EngineWarning[] = Array.from({ length: MAX_STORED_WARNINGS + 1 }, (_, i) => ({
    key: 'Danger', message: 'Unsafe ' + i, priority: 'HIGH',
  }));
  warnings.push({ key, message: 'Stopped', priority: 'HIGH' });
  const recovered = restoredWarnings(warnings)!;
  expect(recovered).toHaveLength(MAX_STORED_WARNINGS);
  expect(recovered[0]).toEqual({ key, message: 'Stopped', priority: 'HIGH' });
  expect(recovered.at(-1)!.key).toBe('StoredWarningsUnavailable');
  expect(boundedWarningEvidence(recovered)).toBe(true);
  expect(restoredWarnings(recovered)).toBe(recovered);
});
