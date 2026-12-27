import type { RocketTree } from '@online-openrocket/engine';
import { canonicalOrk } from './canonicalOrk.js';
import { exportOrk } from './orkFile.js';
import { shortHash } from './simReport.js';

/**
 * THE DESIGN AS FLOWN, IN THE WORDS OF A SAVED FILE (Dec26:BX26-1).
 *
 * A run's design key is made from the tree in memory. Save .ork writes out what that tree leaves open (a material's density, the zeros
 * of a shoulder, a position), so the same design opened from its own file had another key, and every flight of it read "Changed".
 * This key is made from the text of the file instead, as the design fingerprint is. Unlike the fingerprint it takes the FLOWN tree, so
 * the settings of the flown configuration and the nozzle exits that the app looked up are in it. Motors, weighed mass and launch
 * conditions have keys of their own. The nozzle shares enter only for a model that uses them, as in the design key.
 *
 * Made on demand, once per design. Undefined where the writer refuses the design; the run is then compared by its design key alone.
 */
export function flownFileKeys(flown: RocketTree, nozzleShares: string): (withShares: boolean) => string | undefined {
  let text: string | undefined;
  let made = false;
  return withShares => {
    if (!made) {
      made = true;
      try {
        let id = 0;
        text = canonicalOrk(exportOrk({ name: '', tree: flown, newId: () => String(++id), forFingerprint: true }));
      } catch { /* A design that cannot be written has no file to compare with. */ }
    }
    return text === undefined ? undefined : shortHash(text + (withShares ? nozzleShares : ''));
  };
}
