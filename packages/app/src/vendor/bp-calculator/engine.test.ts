// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compute, type BpState } from './engine.mjs';
import vectors from './vectors.json';

/** RECOVERY-CHARGES-1: the copy is the BP Calculator's own engine, unedited. */
describe('the copied BP Calculator engine', () => {
  const base = vectors.base as BpState;

  it('is byte for byte the file it was copied from', () => {
    const text = readFileSync(new URL('./engine.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const body = /\/\* bp-engine:start \*\/\n([\s\S]*)\n\/\* bp-engine:end \*\//.exec(text)?.[1];
    expect(createHash('sha256').update(`${body}\n`).digest('hex')).toBe(vectors.sha256);
    expect(text).toContain(`BP Calculator v${vectors.version} (commit ${vectors.commit})`);
  });

  it('gives the values the original gave', () => {
    expect(vectors.cases.length).toBeGreaterThan(25);
    for (const { input, result } of vectors.cases) {
      const got = compute({ ...base, ...input } as BpState) as unknown as Record<string, number>;
      for (const [key, want] of Object.entries(result)) {
        const label = `${JSON.stringify(input)} ${key}`;
        if (want === null) expect(Number.isFinite(got[key]), label).toBe(false);
        else expect(Math.abs(got[key]! - want), label).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(want)));
      }
    }
  });

  it("reproduces the default case of Fetter's spreadsheet", () => {
    const r = compute({ ...base, dia: 3, len: 15, pack: 1, pins: [{ type: '2-56', count: 2, f: 31 }], mr: 8, nose: 0.5, shoulder: 3, useAlt: false });
    expect(Math.abs(r.charge - 2.078)).toBeLessThan(0.02);
    expect(Math.abs(r.Ptarget - 12.67)).toBeLessThan(0.02);
    expect(Math.abs(r.vnc - 54.8)).toBeLessThan(0.3);
  });
});
