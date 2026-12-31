import { describe, expect, it } from 'vitest';
import { OrkRocket, type ComponentNode } from './orkEngine.js';

// Requires rebuilding the Java bridge into vendor/orkengine.mjs: a stale kernel must fail here.
//
// Ring walls and bores, transition shoulders and fin tabs clamp against a radius that depends
// on the parent, the part's station or its neighbour. The bridge used to set them while the
// tree was still being put together: a coupler at "bottom 0" of a nose cone flew at 0 g, and
// the shoulder of a transition with an automatic end was cut to the kernel's 25 mm default.
// The masses below were read from OpenRocket 24.12 itself, which loaded the same designs from
// .ork files (31 December 2026). They hold to 0.002 g.
const density = 680;
const node = (n: Record<string, unknown>) => ({ density, ...n }) as unknown as ComponentNode;
const part = (n: Record<string, unknown>) => node({ id: 'x', ...n });
const tube = (outerRadius: number, children: ComponentNode[] = []) =>
  node({ type: 'bodytube', length: 0.3, outerRadius, thickness: 0.001, children });
const nose = (child: ComponentNode) =>
  node({ type: 'nosecone', shape: 'ogive', length: 0.3, aftRadius: 0.05, thickness: 0.002, children: [child] });
const transition = (n: Record<string, unknown>) =>
  part({ type: 'transition', shape: 'conical', length: 0.05, thickness: 0.002, ...n });
const shoulder = (side: 'fore' | 'aft', radius: number, capped = false) => ({ [`${side}ShoulderRadius`]: radius,
  [`${side}ShoulderLength`]: 0.05, [`${side}ShoulderThickness`]: 0.002, [`${side}ShoulderCapped`]: capped });
const at = (method: string, offset: number) => ({ position: { method, offset } });
const fins = (n: Record<string, unknown>) => part({ type: 'freeformfinset', finCount: 3, thickness: 0.003,
  points: [[0, 0], [0.02, 0.05], [0.05, 0.05], [0.06, 0]], tabHeight: 0.02, tabLength: 0.03, tabOffset: 0, tabOffsetMethod: 'middle',
  ...at('bottom', 0), ...n });

function massG(components: ComponentNode[]): number {
  const rocket = OrkRocket.buildTree({ name: 'settled', components });
  try { return rocket.componentInfo('x').mass * 1000; } finally { rocket.release(); }
}
const stage = (...children: ComponentNode[]) => node({ type: 'stage', children });

describe('dimensions set once every part has its place', () => {
  it.each([
    ['coupler, automatic diameter, bottom of a nose cone', [nose(part({ type: 'tubecoupler', length: 0.1, thickness: 0.001, ...at('bottom', 0) }))], 17.978],
    ['engine block, bottom of a nose cone', [nose(part({ type: 'engineblock', length: 0.02, thickness: 0.002, ...at('bottom', 0) }))], 7.995],
    ['ring with a stated bore, bottom of a nose cone', [nose(part({ type: 'centeringring', length: 0.003, innerRadius: 0.012, ...at('bottom', 0) }))], 13.840],
    ['capped fore shoulder, automatic end', [tube(0.078), transition({ aftRadius: 0.03, ...shoulder('fore', 0.076, true) })], 86.602],
    ['aft shoulder, automatic end', [tube(0.03), transition({ foreRadius: 0.03, ...shoulder('aft', 0.076) }), tube(0.078)], 63.206],
    ['both ends automatic', [tube(0.06), transition({ ...shoulder('fore', 0.058), ...shoulder('aft', 0.037) }), tube(0.039)], 62.171],
    // Right before the change too: these must not move.
    ['coupler, middle of a nose cone', [nose(part({ type: 'tubecoupler', length: 0.05, thickness: 0.001, ...at('middle', 0.05) }))], 8.335],
    ['coupler in a body tube', [tube(0.05, [part({ type: 'tubecoupler', length: 0.1, thickness: 0.001, ...at('bottom', 0) })])], 20.722],
    ['fin tab on a body tube', [tube(0.03, [fins({})])], 17.442],
  ])('weighs like OpenRocket 24.12: %s', (_name, components, expected) => {
    expect(Math.abs(massG([stage(...components)]) - expected)).toBeLessThan(0.002);
  });

  it('takes an automatic end from the neighbouring stage', () => {
    const aft = [stage(tube(0.03), transition({ foreRadius: 0.03, ...shoulder('aft', 0.058) })), stage(tube(0.06))];
    const fore = [stage(tube(0.06)), stage(transition({ aftRadius: 0.03, ...shoulder('fore', 0.058) }), tube(0.03))];
    for (const design of [aft, fore]) expect(Math.abs(massG(design) - 46.194)).toBeLessThan(0.002);
  });

  it('does not cut a fin tab that fits at the fin\'s own station', () => {
    // A widening transition, 15 mm at the front and 50 mm at the back. The fin starts 30 mm behind the front.
    const host = (child: ComponentNode) => node({ type: 'transition', shape: 'conical', length: 0.1, thickness: 0.002,
      foreRadius: 0.015, aftRadius: 0.05, children: [child] });
    const top = massG([stage(host(fins({ ...at('top', 0.03), tabOffsetMethod: 'top' })))]);
    expect(Math.abs(top - 15.193)).toBeLessThan(0.002);
    // The same place, stated from the back.
    expect(massG([stage(host(fins({ ...at('bottom', -0.01), tabOffsetMethod: 'top' })))])).toBeCloseTo(top, 9);
  });

  it('weighs a transition with automatic ends like one with the same ends typed, wall and filled flag included', () => {
    const between = (n: Record<string, unknown>) => massG([stage(tube(0.078), transition(n), tube(0.078))]);
    for (const n of [{ thickness: 0.04 }, { thickness: 0.04, filled: true }, { ...shoulder('fore', 0.076), ...shoulder('aft', 0.07) }]) {
      expect(between(n)).toBeCloseTo(between({ ...n, foreRadius: 0.078, aftRadius: 0.078 }), 9);
    }
  });

  it('flies two automatic ends that face each other at the default radius of 25 mm', () => {
    // The kernel gives such ends no size (-1): the two bodies weighed 67 kg each, and a shoulder up to 107 kg more.
    const pair = (end: Record<string, unknown>, next: Record<string, unknown>, extra: Record<string, unknown> = {}) => massG([stage(tube(0.05),
      transition({ foreRadius: 0.05, ...end, ...extra }),
      node({ type: 'transition', shape: 'conical', length: 0.05, thickness: 0.002, aftRadius: 0.05, ...next }), tube(0.05))]);
    for (const extra of [{}, shoulder('aft', 0.076), { filled: true }, { thickness: 0.04 }]) {
      const automatic = pair({}, {}, extra);
      expect(automatic).toBeCloseTo(pair({ aftRadius: 0.025 }, { foreRadius: 0.025 }, extra), 9);
      expect(automatic).toBeLessThan(500);
    }
    // The second of the two, seen from its own side.
    const second = (end: Record<string, unknown>, own: Record<string, unknown>) => massG([stage(tube(0.05),
      node({ type: 'transition', shape: 'conical', length: 0.05, thickness: 0.002, foreRadius: 0.05, ...end }),
      transition({ aftRadius: 0.05, ...own }), tube(0.05))]);
    expect(second({}, {})).toBeCloseTo(second({ aftRadius: 0.025 }, { foreRadius: 0.025 }), 9);
  });

  it('cuts a tab on a clipped transition by the final size of its automatic end', () => {
    // "Bottom -0.3 m" puts the 10 cm pod ahead of the tube, so the transition ends at the tube's 40 mm. In the first
    // round of placing it still counts as flush, at 78 mm, and the transition kept that profile (review, 31 December 2026).
    const design = (aft: Record<string, unknown>) => massG([stage(
      node({ type: 'transition', shape: 'power', shapeParameter: 0.5, clipped: true, length: 0.1, thickness: 0.002,
        foreRadius: 0.025, ...aft, children: [part({ type: 'freeformfinset', finCount: 3, thickness: 0.003,
          points: [[0, 0], [0.01, 0.04], [0.04, 0.04], [0.05, 0]], tabHeight: 0.023, tabLength: 0.02, tabOffset: 0,
          tabOffsetMethod: 'top', ...at('top', 0.005) })] }),
      tube(0.04, [node({ type: 'podset', instanceCount: 1, radiusMethod: 'coaxial', ...at('bottom', -0.3),
        children: [node({ type: 'bodytube', length: 0.1, outerRadius: 0.078, thickness: 0.001 })] })]))]);
    expect(design({})).toBeCloseTo(design({ aftRadius: 0.04 }), 9);
  });

  it('gives a ring inside a coupler the coupler\'s own bore, without stages in the tree', () => {
    const coupler = (thickness: number) => [nose(node({ type: 'tubecoupler', length: 0.1, thickness, ...at('bottom', 0),
      children: [part({ type: 'centeringring', length: 0.003, innerRadius: 0.012, ...at('bottom', 0) })] }))];
    const thin = massG(coupler(0.001)), thick = massG(coupler(0.01));
    expect(thick).toBeGreaterThan(1);
    expect(thin - thick).toBeGreaterThan(1);
  });

  it('counts these masses in the rocket, not only in the part', () => {
    const total = (thickness: number) => {
      const rocket = OrkRocket.buildTree({ name: 'settled', components: [stage(
        nose(part({ type: 'tubecoupler', length: 0.1, thickness, ...at('bottom', 0) })))] });
      try { return [rocket.staticInfo().mass * 1000, rocket.componentInfo('x').mass * 1000] as const; } finally { rocket.release(); }
    };
    const [none] = total(0), [all, coupler] = total(0.001);
    expect(all - none).toBeCloseTo(coupler, 6);
  });
});
