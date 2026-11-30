import { describe, expect, it } from 'vitest';
import { OrkRocket, resetEngine, type RocketTree } from './orkEngine.js';
import * as ork from '../vendor/orkengine.mjs';

/**
 * STALE ENGINE HANDLES — audit 2026-09-22 (engine half).
 *
 * resetEngine() frees every kernel object, and the app calls it on every
 * rebuild. It also used to restart the kernel's handle numbering at 1, so an
 * OrkRocket kept across a reset — a Batch sweep's pooled candidate when Ctrl+Z
 * rebuilt the design mid-sweep, say — silently addressed whatever rocket was
 * built next under the same number. Measured by the audit, and again here
 * before the fix: a stale handle reported the NEW design's length. Numbering is
 * now monotonic and a freed handle throws "stale engine handle".
 */

const rocket = (bodyLength: number): RocketTree => ({
  name: 'Handles',
  components: [
    { type: 'nosecone', length: 0.15, aftRadius: 0.02, thickness: 0.002 },
    { type: 'bodytube', length: bodyLength, outerRadius: 0.02, thickness: 0.001 },
  ],
} as unknown as RocketTree);

it('S4a-2 releases only the owned rocket and all its derived component handles', () => {
  const owned = ork.newRocket();
  const body = ork.addBodyTube(owned, 0.4, 0.02, 0.001, 500);
  const mount = ork.addInnerTube(body, 0.1, 0.01, 0.001, 500);
  const fins = ork.addTrapezoidFins(body, 3, 0.08, 0.04, 0.03, 0.04, 0.002, 500);
  const chute = ork.addParachute(body, 0.3, 0.8);
  const nose = ork.addNoseCone(owned, 0.15, 0.02, 0.002, 'ogive', 500);
  const live = OrkRocket.buildTree(rocket(0.9));
  ork.releaseRocket(owned);
  expect(() => ork.getStaticInfo(owned)).toThrow(/stale engine handle/);
  for (const handle of [body, mount, fins, chute, nose]) {
    expect(() => ork.addParachute(handle, 0.3, 0.8)).toThrow(/stale engine handle/);
  }
  // Cleanup is safe after a design edit has already reset the engine.
  ork.releaseRocket(owned);
  const next = OrkRocket.buildTree(rocket(0.2));
  expect(() => ork.getStaticInfo(owned)).toThrow(/stale engine handle/);
  expect(live.staticInfo().length).toBeCloseTo(1.05, 12);
  next.release();
  expect(() => next.staticInfo()).toThrow(/stale engine handle/);
  resetEngine();
  live.release();
});

describe('a handle held across resetEngine()', () => {
  it('throws "stale engine handle" instead of addressing the next rocket built', () => {
    const before = OrkRocket.buildTree(rocket(0.4));
    expect(before.staticInfo().length).toBeCloseTo(0.55, 12);

    resetEngine();
    const after = OrkRocket.buildTree(rocket(0.9));
    expect(after.staticInfo().length).toBeCloseTo(1.05, 12);

    // Before the fix every one of these reached the 0.9 m rocket: the first
    // read its 1.05 m back, the last switched ITS aero model.
    expect(() => before.staticInfo()).toThrow(/stale engine handle/);
    expect(() => before.componentInfo('anything')).toThrow(/stale engine handle/);
    expect(() => before.setRogersModifiedBarrowman(true)).toThrow(/stale engine handle/);

    // The live rocket is untouched by the stale calls.
    expect(after.staticInfo().length).toBeCloseTo(1.05, 12);
  });

  it('never reissues a number, however many resets come between', () => {
    const handleOf = (r: OrkRocket) => (r as unknown as { handle: number }).handle;
    const seen = new Set<number>();
    for (let i = 0; i < 5; i++) {
      resetEngine();
      const h = handleOf(OrkRocket.buildTree(rocket(0.4)));
      expect(seen.has(h), `handle ${h} reissued after reset ${i}`).toBe(false);
      seen.add(h);
    }
  });
});
