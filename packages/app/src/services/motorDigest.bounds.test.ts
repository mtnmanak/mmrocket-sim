import { describe, expect, it, vi } from 'vitest';
import { digestMotorFile } from './motorDigest.js';
import { hasSingleMotorHeader, motorHeaderMasses } from '../../scripts/motor-digest.mjs';

const rasp = (points: string[]) => 'X1 18 70 P 0.01 0.02 Home\n' + points.join('\n');

describe('E3 bounded motor digest work', () => {
  it('reads header masses with linear work through deep ignored elements', () => {
    const text = '<engine-list>'.repeat(1000) + '<x>' + '<engine>'.repeat(1000);
    const every = vi.spyOn(Array.prototype, 'every');
    let visits = 0;
    every.mockImplementation(function (this: unknown[], predicate, thisArg) {
      for (let i = 0; i < this.length; i++) {
        visits++;
        if (!predicate.call(thisArg, this[i], i, this)) return false;
      }
      return true;
    });
    let result;
    try { result = motorHeaderMasses(text); } finally { every.mockRestore(); }
    expect(result).toBeNull();
    expect(visits).toBeLessThan(5000);
    expect(motorHeaderMasses('<engine-list><x></x><engine initWt="20" propWt="10"/>')).toEqual({ totalWeightG: 20, propWeightG: 10 });
  });

  it('uses a truncated header for masses without accepting the curve as evidence', () => {
    const text = '<engine-list><engine initWt="20" propWt="10"><data>'
      + '<eng-data t="0" f="0"/><eng-data t="1" f="1"/></data></engine>';
    expect(motorHeaderMasses(text)).toEqual({ totalWeightG: 20, propWeightG: 10 });
    expect(hasSingleMotorHeader(text)).toBe(false);
    expect(digestMotorFile(text, 'RockSim')).toEqual([]);
    expect(digestMotorFile(text + '</engine-list>', 'RockSim')).toHaveLength(1);
  });
  it('sorts descending samples without repeated adjacent swaps', () => {
    const text = rasp(Array.from({ length: 120 }, (_, i) => `${120 - i} ${i % 7}`));
    const iterator = Array.prototype[Symbol.iterator];
    let iterations = 0;
    // eslint-disable-next-line no-extend-native -- Count actual swap work; a vi iterator spy recurses into its own bookkeeping.
    Object.defineProperty(Array.prototype, Symbol.iterator, { configurable: true, writable: true, value: function (this: unknown[]) {
      iterations++;
      return iterator.call(this);
    } });
    let result: string[];
    try { result = digestMotorFile(text); } finally {
      // eslint-disable-next-line no-extend-native -- Restore the iterator immediately after the counted operation.
      Object.defineProperty(Array.prototype, Symbol.iterator, { configurable: true, writable: true, value: iterator });
    }
    expect(result!).toHaveLength(1);
    expect(iterations).toBeLessThan(1000);
  });

  it('compacts duplicate samples without one splice per duplicate', () => {
    const text = rasp(['0 0', ...Array.from({ length: 1000 }, () => '1 2'), '2 0']);
    const splice = vi.spyOn(Array.prototype, 'splice');
    let result: string[];
    let calls: number;
    try { result = digestMotorFile(text); calls = splice.mock.calls.length; } finally { splice.mockRestore(); }
    expect(result!).toEqual(digestMotorFile(rasp(['0 0', '1 2', '2 0'])));
    expect(calls!).toBeLessThan(10);
  });

  it.each(['<!--', '<![CDATA[', '<?'])('refuses unclosed %s instead of scanning each opener to the end', opener => {
    const valid = '<engine-database><engine-list><engine initWt="20" propWt="10"><data>'
      + '<eng-data t="0" f="0"/><eng-data t="1" f="1"/></data></engine></engine-list></engine-database>';
    expect(digestMotorFile(opener.repeat(1000) + valid, 'RockSim')).toEqual([]);
  });
});
