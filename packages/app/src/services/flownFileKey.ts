import type { RocketTree } from '@online-openrocket/engine';
import { canonicalOrk } from './canonicalOrk.js';
import { exportOrk } from './orkFile.js';

/**
 * THE DESIGN AS FLOWN, IN THE WORDS OF A SAVED FILE (Dec26:BX26-1).
 *
 * A run's design key is made from the tree in memory. Save .ork writes out what that tree leaves open (a material's density, the zeros
 * of a shoulder, a position), so the same design opened from its own file had another key, and every flight of it read "Changed".
 * This key is made from the text of the file instead, as the design fingerprint is. Unlike the fingerprint it takes the FLOWN tree, so
 * the settings of the flown configuration and the nozzle exits that the app looked up are in it. Motors, weighed mass and launch
 * conditions have keys of their own. The nozzle shares enter only for a model that uses them, as in the design key.
 *
 * Made on demand and once per design tree: a change of the launch conditions or of the model asks again for the same tree, and up to
 * 500 stored flights ask for each. Undefined where the writer refuses the design; the run is then compared by its design key alone.
 */
export function flownFileKeys(flown: RocketTree, nozzleShares: string): (withShares: boolean) => string | undefined {
  let keys: { plain: string; shared: string } | null | undefined;
  return withShares => {
    if (keys === undefined) {
      let sums = textSums.get(flown);
      if (sums === undefined) {
        try {
          let id = 0;
          sums = addText(START, canonicalOrk(exportOrk({ name: '', tree: flown, newId: () => String(++id), forFingerprint: true })));
        } catch { sums = null; /* A design that cannot be written has no file to compare with. */ }
        textSums.set(flown, sums);
      }
      keys = sums && { plain: keyOf(sums), shared: keyOf(addText(sums, nozzleShares)) };
    }
    return withShares ? keys?.shared : keys?.plain;
  };
}

/** 64 bits, two unlike sums. The 32 of the design key are enough to tell two designs apart, but here an equal key clears a flight. */
type Sums = readonly [number, number];
const START: Sums = [0x811c9dc5, 0x9e3779b9];
const textSums = new WeakMap<RocketTree, Sums | null>();
const keyOf = ([a, b]: Sums): string => `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;

function addText([a, b]: Sums, text: string): Sums {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
    b ^= b >>> 13;
  }
  return [a, b];
}
