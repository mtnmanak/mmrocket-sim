import { expect, it } from 'vitest';
import type { RocketTree } from '@online-openrocket/engine';
import { cantedRootY, flatMount } from './finRoot.js';
import { buildPieces } from './pieces.js';

it.each([[0.2, 15], [0.6, 5], [0.2, 14.4]])('seats the inboard root of a %s m fin at %s degrees on both sides of the pivot', (root, degrees) => {
  const radius = 0.025;
  const mount = flatMount(radius, root + 0.1);
  const cant = degrees * Math.PI / 180;
  for (const dx of [-root / 3, root / 3]) {
    const y = radius + cantedRootY(mount, 0, root / 2, cant, root / 2 + dx, 0);
    expect(Math.hypot(y, dx * Math.sin(cant))).toBeCloseTo(radius, 12);
  }
  for (const x of [0, root]) {
    const y = cantedRootY(mount, 0, root / 2, cant, x, 0);
    if (degrees === 14.4) {
      expect(Math.hypot(radius + y, (x - root / 2) * Math.sin(cant))).toBeCloseTo(radius, 12);
    } else {
      // The rotated corner is outside the tube's radial reach at any height.
      expect(Math.abs((x - root / 2) * Math.sin(cant))).toBeGreaterThan(radius);
      expect(y).toBe(0);
    }
  }
});

it.each(['rounded', 'airfoil'])('S4b-3 seats %s freeform root corners at both cant signs', (crossSection) => {
  for (const cant of [-Math.PI / 12, Math.PI / 12, 3 * Math.PI / 180]) {
    const tree: RocketTree = { components: [{ type: 'bodytube', length: 0.3, outerRadius: 0.027,
      children: [{ type: 'freeformfinset', points: [[0, 0], [0.02, 0.04], [0.08, 0.04], [0.1, 0]],
        thickness: 0.002, finCount: 1, crossSection, cant, position: { method: 'top', offset: 0.1 } }] }] };
    const built = buildPieces(tree);
    const pos = built.pieces.find(p => p.key.startsWith('fin'))!.geometry.getAttribute('position');
    const ys = Array.from({ length: pos.count }, (_, i) => pos.getY(i));
    const surface = Math.sqrt(0.027 ** 2 - (0.05 * Math.sin(cant)) ** 2);
    expect(Math.min(...ys)).toBeCloseTo(surface, 7); // Float32 metres: <0.1 micrometre.
    expect(Math.max(...ys)).toBeCloseTo(0.067, 7); // The tips are not lowered.
    built.pieces.forEach(p => p.geometry.dispose());
  }
});
