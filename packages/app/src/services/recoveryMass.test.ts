// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ComponentNode, FlightResult, IgnitionEvent, MotorSpec, RocketTree } from '@online-openrocket/engine';
import {
  engineTree, hasParallelStage, hasSeparatingParallelStage, isSeparatingParallelStage, motorMounts, stageIndexOf,
  stages,
} from '../tree/treeModel.js';
import { importOrk } from './orkFile.js';
import { importCdx1 } from './rasaeroFile.js';
import { catalogueMotorMass } from './hardwareMass.js';
import {
  completedRecoveryEvents, motorBurnoutMass, motorLoadedMass, motorMassAt, motorPropellantMass, recoveryGroups, recoveryMass, recoveryMassByStage,
  recoveryMassTitle, sustainerScope,
} from './recoveryMass.js';
import type { RecoveryMass, RecoveryMassInput } from './recoveryMass.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): ArrayBuffer => {
  const buf = readFileSync(join(here, '__fixtures__', name));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
};

/**
 * An Estes C6-shaped curve: 21 g on the pad, 9 g of casing and clay left.
 * 12 g of that is propellant, and 12 g is the whole point of this file — it is
 * the difference between the mass on the pad and the mass under the chute.
 */
const C6 = (): MotorSpec => ({
  designation: 'C6',
  diameter: 0.018,
  length: 0.07,
  cgX: 0.035,
  ejectionDelay: 5,
  times: [0, 0.05, 0.1, 0.4, 1.0, 2.0, 2.5],
  thrusts: [0, 3.8, 11.75, 4.0, 3.2, 3.0, 0],
  masses: [0.021, 0.02, 0.019, 0.016, 0.012, 0.01, 0.009],
});

const PROPELLANT = 0.021 - 0.009;
const BURNOUT = 0.009;

it.each([undefined, 'never'])('S7f-b1 an empty stage with separation %s is ignored by Launch and Recovery', async separationEvent => {
  const tree = singleStage();
  tree.components.push({ type: 'stage', id: 'empty', name: 'Empty booster', separationEvent, children: [] });
  const { rocket, info, byStage } = await onKernel(tree, { m1: C6() }, { m1: 'automatic' });
  const { DEFAULT_CONDITIONS, kernelSimOptions } = await import('../components/LaunchPanel.js');
  const flight = rocket.simulate(kernelSimOptions(DEFAULT_CONDITIONS));
  expect(flight.events).toContainEqual(expect.objectContaining({ type: 'BURNOUT', motorMountId: 'm1' }));
  expect(byStage).toMatchObject({ state: 'ok', groups: [{ stageIds: ['s1'] }] });
  expect(groupMass(byStage, 'Sustainer')).toBeCloseTo(info.massEmpty + BURNOUT, 8);
}, 30_000);

it.each(['automatic', 'burnout'] as const)('does not estimate past an empty stage in the middle, upper motor on %s', async ignition => {
  const tree = twoStage();
  tree.components.splice(1, 0, { type: 'stage', id: 'empty', name: 'Empty', children: [] });
  const { byStage } = await onKernel(tree, { m1: C6(), m2: C6() }, { m1: ignition, m2: 'automatic' });
  expect(byStage).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('without parts lies between') });
}, 30_000);

const singleStage = (mount: Partial<ComponentNode> = {}): RocketTree => ({
  name: 'single',
  components: [{
    type: 'stage', id: 's1', name: 'Sustainer',
    children: [
      { type: 'nosecone', id: 'n1', length: 0.1, aftRadius: 0.025, thickness: 0.002 } as ComponentNode,
      {
        type: 'bodytube', id: 'b1', length: 0.4, outerRadius: 0.025, thickness: 0.0005, density: 950,
        children: [
          {
            type: 'trapezoidfinset', id: 'f1', finCount: 3, rootChord: 0.07, tipChord: 0.04,
            sweep: 0.03, height: 0.04, thickness: 0.003, position: { method: 'bottom', offset: 0 },
          } as ComponentNode,
          {
            type: 'innertube', id: 'm1', length: 0.08, outerRadius: 0.0095, thickness: 0.0005,
            motorMount: true, position: { method: 'bottom', offset: 0 }, ...mount,
          } as ComponentNode,
          { type: 'parachute', id: 'p1', diameter: 0.45 } as ComponentNode,
        ],
      } as ComponentNode,
    ],
  } as ComponentNode],
});

const twoStage = (): RocketTree => ({
  name: 'two',
  components: [
    singleStage().components[0]!,
    {
      type: 'stage', id: 's2', name: 'Booster',
      children: [{
        type: 'bodytube', id: 'b2', length: 0.5, outerRadius: 0.025, thickness: 0.0005, density: 950,
        children: [{
          type: 'innertube', id: 'm2', length: 0.08, outerRadius: 0.0095, thickness: 0.0005,
          motorMount: true, position: { method: 'bottom', offset: 0 },
        } as ComponentNode],
      } as ComponentNode],
    } as ComponentNode,
  ],
});

/**
 * Build a tree on the REAL kernel and answer through the real componentInfo.
 *
 * Every number in this file comes back through the shipped orkengine.mjs
 * rather than out of hand arithmetic: this repo has been bitten more than once
 * by a test that asserted a node field the kernel then ignored.
 */
async function onKernel(
  tree: RocketTree, motors: Record<string, MotorSpec>,
  ignition: Record<string, IgnitionEvent | readonly [IgnitionEvent, number]> = {},
  autoDelays: readonly string[] = [],
) {
  const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
  resetEngine();
  const rocket = OrkRocket.buildTree(engineTree(tree));
  for (const [id, spec] of Object.entries(motors)) rocket.setMotorById(id, spec);
  // The kernel and the input are handed the SAME ignition, as App hands both.
  const settings = Object.fromEntries(Object.entries(ignition).map(([id, value]) => {
    const [event, delay] = typeof value === 'string' ? [value, 0] : value;
    rocket.setMotorIgnitionById(id, event, delay);
    return [id, { event, delay }];
  }));
  const info = rocket.staticInfo();
  const sectionMass = (id: string): number | null => {
    try {
      const v = rocket.componentInfo(id).sectionMass;
      return Number.isFinite(v) ? v : null;
    } catch { return null; }
  };
  const input = {
    tree,
    info,
    motors: Object.keys(motors).map((id) => [id, {
      spec: motors[id]!, ...(settings[id] ? { ignition: settings[id] } : {}),
      meta: { autoDelay: autoDelays.includes(id) },
    }] as const),
    sectionMass,
  };
  const answer = recoveryMass(input);
  const byStage = recoveryMassByStage(input);
  return { rocket, info, sectionMass, answer, byStage, input };
}

/** The `ok` mass of the group whose top stage has this name, for terse assertions. */
const groupMass = (
  byStage: ReturnType<typeof recoveryMassByStage>, stageName: string,
): number | null => {
  if (byStage.state !== 'ok') return null;
  const g = byStage.groups.find((x) => x.stageNames[0] === stageName);
  return g && g.mass.state === 'ok' ? g.mass.mass : null;
};

describe('recovery weight — the kernel facts it rests on', () => {
  it('a stage carries NO mass of its own, but its sectionMass is its dry subtree', async () => {
    const { info, rocket } = await onKernel(twoStage(), { m1: C6(), m2: C6() });
    // Both of these are load-bearing: recoveryMass() would silently answer 0
    // for every booster if `mass` were used where `sectionMass` is.
    expect(rocket.componentInfo('s1').mass).toBe(0);
    expect(rocket.componentInfo('s2').mass).toBe(0);
    const s1 = rocket.componentInfo('s1').sectionMass;
    const s2 = rocket.componentInfo('s2').sectionMass;
    expect(s1).toBeGreaterThan(0);
    expect(s2).toBeGreaterThan(0);
    // The per-stage section masses sum to massEmpty to the last bit — that is
    // what lets the sustainer be derived as massEmpty − Σ(boosters).
    expect(s1 + s2).toBeCloseTo(info.massEmpty, 12);
    // …and they are DRY: the two C6s are the whole of the loaded/empty gap.
    expect(info.mass - info.massEmpty).toBeCloseTo(2 * 0.021, 12);
  });

  it('staticInfo.mass is cluster-aware, so the propellant subtracted must be too', async () => {
    const { info, answer } = await onKernel(singleStage({ cluster: '4-ring' }), { m1: C6() });
    expect(info.mass - info.massEmpty).toBeCloseTo(4 * 0.021, 12);
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    // Four casings come down, not one.
    expect(answer.mass).toBeCloseTo(info.massEmpty + 4 * BURNOUT, 12);
    expect(answer.mass).toBeCloseTo(info.mass - 4 * PROPELLANT, 12);
  });
});

describe('recovery weight — single stage', () => {
  it('is the dry rocket plus the SPENT casing, strictly between empty and loaded', async () => {
    const { info, answer } = await onKernel(singleStage(), { m1: C6() });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    expect(answer.multiStage).toBe(false);
    expect(answer.mass).toBeCloseTo(info.mass - PROPELLANT, 12);
    expect(answer.mass).toBeCloseTo(info.massEmpty + BURNOUT, 12);
    // The whole point: neither of the two masses the strip already showed.
    expect(answer.mass).toBeGreaterThan(info.massEmpty);
    expect(answer.mass).toBeLessThan(info.mass);
  });

  it('two mounts in one stage both give up their propellant', async () => {
    const tree = singleStage();
    // A second mount in the same body tube (a side-by-side pair).
    const body = tree.components[0]!.children![1]!;
    body.children!.push({
      type: 'innertube', id: 'm9', length: 0.08, outerRadius: 0.0095, thickness: 0.0005,
      motorMount: true, position: { method: 'bottom', offset: 0.09 },
    } as ComponentNode);
    const { info, answer } = await onKernel(tree, { m1: C6(), m9: C6() });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    expect(answer.mass).toBeCloseTo(info.mass - 2 * PROPELLANT, 12);
  });

  it('shows nothing at all until a motor is loaded', async () => {
    const { answer } = await onKernel(singleStage(), {});
    expect(answer.state).toBe('no-motor');
    expect(recoveryMassTitle(answer)).toMatch(/Load a motor/);
  });

  it('a design with NO recovery device still answers — that is when you are shopping for one', async () => {
    const tree = singleStage();
    const body = tree.components[0]!.children![1]!;
    body.children = body.children!.filter((c) => c.type !== 'parachute');
    const { info, answer } = await onKernel(tree, { m1: C6() });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    expect(answer.mass).toBeCloseTo(info.mass - PROPELLANT, 12);
  });
});

describe('recovery weight — serial multi-stage', () => {
  it('is the SUSTAINER alone, not the stack minus propellant', async () => {
    const { info, sectionMass, answer } = await onKernel(twoStage(), { m1: C6(), m2: C6() });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    expect(answer.multiStage).toBe(true);

    const sustainerDry = sectionMass('s1')!;
    expect(answer.mass).toBeCloseTo(sustainerDry + BURNOUT, 12);

    // The number we deliberately did NOT show: the whole stack less all its
    // propellant is the mass of no object that ever exists in the flight.
    const wholeStackMinusPropellant = info.mass - 2 * PROPELLANT;
    expect(answer.mass).toBeLessThan(wholeStackMinusPropellant - 0.02);
    // …and it is below the dry mass of the whole rocket, which is exactly what
    // "the booster is already on the ground" means.
    expect(answer.mass).toBeLessThan(info.massEmpty);
  });

  it('a booster motor is NOT counted — its casing lands with the booster', async () => {
    const both = await onKernel(twoStage(), { m1: C6(), m2: C6() });
    const heavierBooster = await onKernel(twoStage(), { m1: C6(), m2: { ...C6(), masses: C6().masses.map((m) => m + 0.01) } });
    expect(both.answer.state).toBe('ok');
    expect(heavierBooster.answer.state).toBe('ok');
    if (both.answer.state !== 'ok' || heavierBooster.answer.state !== 'ok') return;
    expect(both.answer.mass).toBeCloseTo(heavierBooster.answer.mass, 12);
  });

  it('is cluster-aware on the sustainer', async () => {
    const tree = twoStage();
    (tree.components[0]!.children![1]!.children![1] as ComponentNode)['cluster'] = '3-ring';
    const { sectionMass, answer } = await onKernel(tree, { m1: C6(), m2: C6() });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    expect(answer.mass).toBeCloseTo(sectionMass('s1')! + 3 * BURNOUT, 12);
  });

  it('refuses rather than guessing when a strap-on booster separates', async () => {
    const tree = twoStage();
    tree.components[0]!.children![1]!.children!.push({
      type: 'parallelstage', id: 'ps1', name: 'Strap-on', instanceCount: 2,
      radiusOffset: 0, radiusMethod: 'relative', angleOffset: 0,
      children: [{
        type: 'bodytube', id: 'pb1', length: 0.25, outerRadius: 0.012, thickness: 0.0005,
        density: 950,
      } as ComponentNode],
    } as ComponentNode);
    const { answer } = await onKernel(tree, { m1: C6() });
    expect(answer.state).toBe('unavailable');
    if (answer.state !== 'unavailable') return;
    expect(answer.reason).toMatch(/strap-on/i);
    expect(recoveryMassTitle(answer)).toMatch(/unavailable/i);
  });
});

/**
 * A MOTOR ON NEVER COMES DOWN LOADED (audit 2026-09-22). The motors tuple
 * carried no ignition, so the propellant of a motor set never to light was
 * subtracted anyway — on the "what if the sustainer fails to light" check,
 * exactly the flight where the canopy carries the most. Each case is checked
 * against the mass the kernel's own flight lands with.
 */
describe('recovery weight — a motor that never lights', () => {
  /** The mass the kernel's own flight lands with (kg). */
  const landingMass = async (rocket: Awaited<ReturnType<typeof onKernel>>['rocket']) => {
    const { DEFAULT_CONDITIONS, kernelSimOptions } = await import('../components/LaunchPanel.js');
    const flight = rocket.simulate(kernelSimOptions(DEFAULT_CONDITIONS));
    expect(flight.events.map((e) => e.type)).toContain('GROUND_HIT');
    return flight.series.mass[flight.series.mass.length - 1]!;
  };
  /** `twoStage` with fins on the booster too, so the stack flies to a landing. */
  const flyable = (): RocketTree => {
    const t = twoStage();
    t.components[1]!.children![0]!.children!.unshift({
      type: 'trapezoidfinset', id: 'f2', finCount: 3, rootChord: 0.07, tipChord: 0.04,
      sweep: 0.03, height: 0.04, thickness: 0.003, position: { method: 'bottom', offset: 0 },
    } as ComponentNode);
    return t;
  };

  it('a sustainer on Never is its dry stage plus the LOADED motor — the flight’s own landing mass', async () => {
    const { rocket, sectionMass, answer } = await onKernel(
      flyable(), { m1: C6(), m2: C6() }, { m1: 'never' });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    expect(answer.mass).toBeCloseTo(sectionMass('s1')! + 0.021, 12);
    expect(answer.mass).toBeCloseTo(await landingMass(rocket), 9);
    // What it used to show: the spent casing, 12 g light.
    expect(answer.mass - (sectionMass('s1')! + BURNOUT)).toBeCloseTo(PROPELLANT, 12);
    // Up to 1.5 s on the deploy runner (v0.138-v0.140): a kernel flight states
    // its budget, as the suite's other slow flights do (AUDIT row 528).
  }, 60000);

  it('the same sustainer lighting still loses its propellant, and lands as shown', async () => {
    const { rocket, sectionMass, answer } = await onKernel(flyable(), { m1: C6(), m2: C6() });
    expect(answer.state === 'ok' && answer.mass).toBeCloseTo(sectionMass('s1')! + BURNOUT, 12);
    expect(answer.state === 'ok' && answer.mass).toBeCloseTo(await landingMass(rocket), 9);
  });

  it('a single-stage mount on Never gives up nothing; the one that lights still does', async () => {
    const tree = singleStage();
    tree.components[0]!.children![1]!.children!.push({
      type: 'innertube', id: 'm2', length: 0.08, outerRadius: 0.0095, thickness: 0.0005,
      motorMount: true, position: { method: 'bottom', offset: 0 },
    } as ComponentNode);
    const { info, answer } = await onKernel(tree, { m1: C6(), m2: C6() }, { m2: 'never' });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    expect(answer.mass).toBeCloseTo(info.mass - PROPELLANT, 12);
  });

  it('a single-stage mount needs a launch trigger or Automatic to burn propellant', async () => {
    for (const event of [undefined, 'automatic', 'launch', 'burnout', 'ejectioncharge'] as const) {
      const { info, answer } = await onKernel(singleStage(), { m1: C6() }, event ? { m1: event } : {});
      const spent = event !== 'burnout' && event !== 'ejectioncharge';
      expect(answer.state === 'ok' && answer.mass, event).toBeCloseTo(info.mass - (spent ? PROPELLANT : 0), 12);
    }
  });
});

/**
 * A STRAP-ON ON NEVER IS STRUCTURE (audit 2026-09-22). `hasParallelStage`
 * counted it as separating, so the recovery weight was refused with "strap-on
 * boosters separate" — false for a booster that never leaves. It stays bolted
 * on, the kernel flies no branch for it, and it comes down with the core like
 * a pod set. Every case is checked against the kernel's own landing mass.
 */
describe('recovery weight — a strap-on that never separates', () => {
  const strapOn = (over: Partial<ComponentNode>, withMotor: boolean): ComponentNode => ({
    type: 'parallelstage', id: 'ps1', name: 'Strap-on', instanceCount: 2,
    radiusOffset: 0, radiusMethod: 'relative', angleOffset: 0, position: { method: 'bottom', offset: 0 },
    ...over,
    children: [
      { type: 'nosecone', id: 'pn', length: 0.05, aftRadius: 0.012, thickness: 0.002 } as ComponentNode,
      {
        type: 'bodytube', id: 'pb1', length: 0.25, outerRadius: 0.012, thickness: 0.0005, density: 950,
        children: withMotor ? [{
          type: 'innertube', id: 'pm', length: 0.08, outerRadius: 0.0095, thickness: 0.0005,
          motorMount: true, position: { method: 'bottom', offset: 0 },
        } as ComponentNode] : [],
      } as ComponentNode,
    ],
  } as ComponentNode);
  it.each(['ignition', 'burnout', 'ejection'])('W2I r3 S7b-g1: a strap-on cannot fire serial %s separation', async (trigger) => {
    const tree = twoStage();
    const booster = tree.components[1]!;
    booster['separationEvent'] = trigger;
    booster.children![0]!.children!.push(strapOn({ separationEvent: 'never' }, true));
    const { answer } = await onKernel(tree, { m2: C6(), pm: C6() }, { m2: 'never' });
    expect(answer).toMatchObject({ state: 'unavailable', reason: expect.stringContaining(trigger + ' separation cannot fire') });
  }, 60000);
  it.each([
    ['both core motors', { m1: C6(), m2: C6() }, { m1: 'ejectioncharge', m2: 'launch' }, ['m1', 'm2'], false],
    ['the sustainer alone', { m1: C6() }, { m1: 'launch' }, ['m1'], false],
    ['the strap-on alone', { pm: C6() }, { pm: 'launch' }, ['pm'], true],
  ] satisfies [string, Record<string, MotorSpec>, Record<string, IgnitionEvent>, string[], boolean][])(
    'W2I r4 S7b-g1: upper-stage ignition with an interleaved strap-on and %s firing',
    async (_case, motors, ignition, firedMounts, separates) => {
      const tree = twoStage();
      Object.assign(tree.components[1]!, { separationEvent: 'upperignition', separationDelay: 0.5 });
      tree.components[0]!.children![1]!.children!.push(strapOn({ instanceCount: 1, separationEvent: 'never' }, true));
      const { rocket, input, byStage } = await onKernel(tree, motors, ignition);
      const { DEFAULT_CONDITIONS, kernelSimOptions } = await import('../components/LaunchPanel.js');
      const options = kernelSimOptions(DEFAULT_CONDITIONS);
      // The separating case only needs the ignition and the 0.5 s separation event.
      const flight = rocket.simulate(separates ? { ...options, maxTime: 1 } : options);
      expect(flight.events.filter(e => e.type === 'IGNITION').map(e => e.motorMountId).sort()).toEqual(firedMounts);
      expect(flight.events.some(e => e.type === 'STAGE_SEPARATION' && e.sourceId === 's2')).toBe(separates);
      const expectedGroups = separates ? [['s1'], ['s2']] : [['s1', 's2']];
      if (!separates) {
        const flightEvents = completedRecoveryEvents(flight);
        expect(flightEvents).toBeDefined();
        const flown = recoveryMassByStage({ ...input, flightEvents });
        expect(flown.state === 'ok' && flown.groups.map(g => g.stageIds)).toEqual(expectedGroups);
        const groundHit = flight.events.find(e => e.type === 'GROUND_HIT')!;
        const landingMass = flight.series.mass[flight.series.time.findIndex(t => t >= groundHit.time - 1e-9)]!;
        expect(groupMass(flown, 'Sustainer')).toBeCloseTo(landingMass, 9);
        expect(groupMass(byStage, 'Sustainer')).toBeCloseTo(landingMass, 9);
        expect(byStage.state === 'ok' && byStage.groups[0]!.mass).toMatchObject({
          estimate: true, note: expect.stringContaining('Booster staying attached because the strap-on'),
        });
      }
      expect(byStage.state === 'ok' && byStage.groups.map(g => g.stageIds)).toEqual(expectedGroups);
    }, 60000);
  /** `singleStage` with a ring of strap-ons, and fins big enough to fly three C6s straight. */
  const withRing = (over: Partial<ComponentNode>, withMotor: boolean, pod = false): RocketTree => {
    const t = singleStage();
    const body = t.components[0]!.children![1]!;
    Object.assign(body.children![0]!, { rootChord: 0.1, tipChord: 0.05, sweep: 0.05, height: 0.08 });
    const ring = strapOn(over, withMotor);
    body.children!.push(pod ? ({ ...ring, type: 'podset', name: 'Pods' } as ComponentNode) : ring);
    return t;
  };
  const landing = async (rocket: Awaited<ReturnType<typeof onKernel>>['rocket']) => {
    const { DEFAULT_CONDITIONS, kernelSimOptions } = await import('../components/LaunchPanel.js');
    const flight = rocket.simulate(kernelSimOptions(DEFAULT_CONDITIONS));
    expect(flight.events.map((e) => e.type)).toContain('GROUND_HIT');
    return flight.series.mass[flight.series.mass.length - 1]!;
  };

  it('tells a strap-on on Never from one that leaves', () => {
    const never = withRing({ separationEvent: 'never' }, false);
    expect(hasParallelStage(never)).toBe(true);
    expect(hasSeparatingParallelStage(never)).toBe(false);
    // Absent is the kernel's default, ejection — it separates.
    expect(hasSeparatingParallelStage(withRing({}, false))).toBe(true);
    for (const ev of ['ejection', 'burnout', 'launch', 'apogee', 'altitude']) {
      expect(isSeparatingParallelStage(strapOn({ separationEvent: ev }, false)), ev).toBe(true);
    }
    // Only a parallel stage separates sideways; a pod set never does.
    expect(isSeparatingParallelStage({ type: 'podset' } as ComponentNode)).toBe(false);
  });

  it('weighs a design whose strap-ons never leave — what the flight lands with', async () => {
    const { rocket, info, answer } = await onKernel(withRing({ separationEvent: 'never' }, false), { m1: C6() });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    expect(answer.mass).toBeCloseTo(info.mass - PROPELLANT, 12);
    expect(answer.mass).toBeCloseTo(await landing(rocket), 9);
  });

  it('subtracts the propellant of EVERY strap-on instance — the count the kernel flies', async () => {
    // One C6 in the core, one in each of two strap-ons: three burn. Counting
    // the strap-on mount by its cluster alone subtracted two, reading 161.5 g
    // for a rocket that lands at 149.5 g.
    const { rocket, info, answer } = await onKernel(
      withRing({ separationEvent: 'never' }, true), { m1: C6(), pm: C6() });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    expect(info.mass - info.massEmpty).toBeCloseTo(3 * 0.021, 12);
    expect(answer.mass).toBeCloseTo(info.mass - 3 * PROPELLANT, 12);
    expect(answer.mass).toBeCloseTo(await landing(rocket), 9);
  });

  it('counts a pod set’s motors the same way', async () => {
    const { rocket, info, answer } = await onKernel(withRing({}, true, true), { m1: C6(), pm: C6() });
    expect(answer.state === 'ok' && answer.mass).toBeCloseTo(info.mass - 3 * PROPELLANT, 12);
    expect(answer.state === 'ok' && answer.mass).toBeCloseTo(await landing(rocket), 9);
  });

  it('still refuses a strap-on that leaves, whatever its trigger', async () => {
    for (const separationEvent of [undefined, 'burnout']) {
      const over = separationEvent ? { separationEvent } : {};
      const { answer } = await onKernel(withRing(over, false), { m1: C6() });
      expect(answer.state).toBe('unavailable');
      expect(answer.state === 'unavailable' && answer.reason).toMatch(/strap-on boosters separate/);
    }
  });

  /**
   * A RING ON A BOOSTER STAGE (audit 2026-09-22 review). Lifting the refusal
   * for a Never strap-on let it through on a booster too, where `sectionMass`
   * counts the ring ONCE: the booster read 96.1 g for a branch that lands at
   * 108.0 g — 11 % light, the unsafe way for its canopy — and the sustainer,
   * `massEmpty` less that once-counted ring, 93.2 g for 81.3 g. A pod set there
   * did the same before this row. Such a booster is refused, and the sustainer
   * is summed from its own stage instead. Checked against the kernel's branches.
   */
  describe('on a booster stage of a design that separates', () => {
    /** `twoStage`, finned to fly, with a two-instance ring on the booster body and optionally the core. */
    const staged = (type: 'parallelstage' | 'podset', onCore = false): RocketTree => {
      const t = twoStage();
      t.components[1]!.children![0]!.children!.unshift({
        type: 'trapezoidfinset', id: 'f2', finCount: 3, rootChord: 0.1, tipChord: 0.05,
        sweep: 0.05, height: 0.08, thickness: 0.003, position: { method: 'bottom', offset: 0 },
      } as ComponentNode);
      const ring = (suffix: string): ComponentNode => {
        const r = strapOn({ type, separationEvent: 'never' }, false);
        return {
          ...r, id: `ps${suffix}`,
          children: r.children!.map((c) => ({ ...c, id: `${c.id}${suffix}` })),
        } as ComponentNode;
      };
      t.components[1]!.children![0]!.children!.push(ring('B'));
      if (onCore) t.components[0]!.children![1]!.children!.push(ring('S'));
      return t;
    };
    /** Each branch's landing mass, sustainer first (kg). */
    const branchLandings = async (rocket: Awaited<ReturnType<typeof onKernel>>['rocket']) => {
      const { DEFAULT_CONDITIONS, kernelSimOptions } = await import('../components/LaunchPanel.js');
      const flight = rocket.simulate(kernelSimOptions(DEFAULT_CONDITIONS));
      return (flight.branches ?? []).map((b) => b.series.mass[b.series.mass.length - 1]!);
    };

    for (const type of ['parallelstage', 'podset'] as const) {
      it(`refuses the booster and sums the sustainer — a ${type} on the booster`, async () => {
        // The booster's charge fires at burnout, so the upper motor lights on the way up and both parts land.
        const { rocket, sectionMass, byStage } = await onKernel(staged(type), { m1: C6(), m2: { ...C6(), ejectionDelay: 0 } });
        const [sustainerLands, boosterLands] = await branchLandings(rocket);
        expect(byStage.state).toBe('ok');
        if (byStage.state !== 'ok') return;
        const [sustainer, booster] = byStage.groups;
        expect(sustainer!.mass.state === 'ok' && sustainer!.mass.mass).toBeCloseTo(sectionMass('s1')! + BURNOUT, 12);
        expect(sustainer!.mass.state === 'ok' && sustainer!.mass.mass).toBeCloseTo(sustainerLands!, 9);
        expect(booster!.mass.state).toBe('unavailable');
        expect(booster!.mass.state === 'unavailable' && booster!.mass.reason).toMatch(/counted once, not per pod/);
        // What the booster would have read: its once-counted section, light.
        expect(sectionMass('s2')! + BURNOUT).toBeLessThan(boosterLands! - 0.01);
      });
    }

    it('refuses both when the sustainer holds a ring of its own as well', async () => {
      const { byStage } = await onKernel(staged('podset', true), { m1: C6(), m2: C6() });
      expect(byStage.state).toBe('ok');
      if (byStage.state !== 'ok') return;
      expect(byStage.groups.map((g) => g.mass.state)).toEqual(['unavailable', 'unavailable']);
    });

    it('a ring on the sustainer alone is still weighed, both objects as they land', async () => {
      const t = staged('parallelstage');
      // Move the ring from the booster body to the core's.
      const ring = t.components[1]!.children![0]!.children!.pop()!;
      t.components[0]!.children![1]!.children!.push(ring);
      const { rocket, byStage } = await onKernel(t, { m1: C6(), m2: C6() });
      const lands = await branchLandings(rocket);
      expect(groupMass(byStage, 'Sustainer')).toBeCloseTo(lands[0]!, 9);
      expect(groupMass(byStage, 'Booster')).toBeCloseTo(lands[1]!, 9);
    });
  });
});

describe('recovery weight — degenerate motor curves', () => {
  it('a curve with no mass column falls back to the FULL motor (heavy, the safe way)', () => {
    // NOT run through the kernel on purpose: measured here, setMotorById on a
    // masses:[] spec dies inside the TeaVM Long conversion ("The number NaN
    // cannot be converted to a BigInt"), so this shape can never reach the
    // tile through the app. The guard exists so a future motor source that
    // slips one past does not produce a silently light rocket.
    const flat = { masses: [] as number[] };
    expect(motorPropellantMass(flat)).toBe(0);
    expect(motorBurnoutMass(flat)).toBeNull();
    const answer = recoveryMass({
      tree: singleStage(),
      info: { mass: 0.13, massEmpty: 0.109 },
      motors: [['m1', { spec: { ...C6(), masses: [] } }]],
      sectionMass: () => null,
    });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    // Nothing subtracted: the whole motor is assumed to come down.
    expect(answer.mass).toBeCloseTo(0.13, 12);
  });

  it('a constant mass column burns no propellant', async () => {
    const constant = { ...C6(), masses: C6().masses.map(() => 0.021) };
    expect(motorPropellantMass(constant)).toBe(0);
    expect(motorBurnoutMass(constant)).toBe(0.021);
    const { info, answer } = await onKernel(singleStage(), { m1: constant });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    expect(answer.mass).toBeCloseTo(info.mass, 12);
  });

  it('a non-finite mass sample is not allowed to poison the answer', () => {
    expect(motorPropellantMass({ masses: [NaN, 0.009] })).toBe(0);
    expect(motorBurnoutMass({ masses: [0.021, Infinity] })).toBeNull();
  });

  it('a loaded mass is the first sample only when that is a weight — one reader for pad and recovery', () => {
    // Audit 2026-09-30: hardwareMass.ts carried its own copy of this reader,
    // unclamped, beside this one clamped at zero, so the pad-mass hardware and
    // the recovery weight could read one motor two ways. A first sample below
    // zero is a malformed curve the engine refuses at setMotorById
    // (assertFiniteCurve), so no mount App hands either caller has one; handed
    // one anyway, both answer "unknown". Zero would lighten what comes down —
    // the unsafe way for a canopy — and the raw figure hands the motor's
    // weight to the pad-mass hardware.
    expect(motorLoadedMass(C6())).toBe(0.021);
    expect(motorLoadedMass({ masses: [] })).toBeNull();
    expect(motorLoadedMass({ masses: [NaN, 0.009] })).toBeNull();
    expect(motorLoadedMass({ masses: [0, 0.009] })).toBe(0); // what the kernel would fly
    const negative: MotorSpec = { ...C6(), masses: [-0.021, -0.009] };
    expect(motorLoadedMass(negative)).toBeNull();

    // Both callers, the same motors: a sustainer on Never with a booster.
    const tree = twoStage();
    const sustainer = (spec: MotorSpec) => {
      const r = recoveryMassByStage({
        tree, info: { mass: 0.2, massEmpty: 0.15 }, sectionMass: () => 0.05,
        motors: [['m1', { spec, ignition: { event: 'never' } }], ['m2', { spec: C6() }]],
      });
      return r.state === 'ok' ? r.groups.find((g) => g.isSustainer)!.mass : r;
    };
    // A sound curve: what the recovery weight adds for the motor that never
    // lights is exactly what the pad-mass sum subtracts for it.
    const sound = sustainer(C6());
    expect(sound.state).toBe('ok');
    if (sound.state !== 'ok') return;
    expect(sound.mass - (0.15 - 0.05)).toBeCloseTo(catalogueMotorMass(tree, [['m1', { spec: C6() }]])!, 12);
    // A negative one: unknown on both sides.
    expect(catalogueMotorMass(tree, [['m1', { spec: negative }]])).toBeNull();
    expect(sustainer(negative)).toEqual({ state: 'unavailable', reason: 'the sustainer motor carries no mass curve' });
  });

  it('refuses when componentInfo cannot answer for a booster stage', () => {
    const tree = twoStage();
    const answer = recoveryMass({
      tree,
      info: { mass: 0.2, massEmpty: 0.15 },
      motors: [['m1', { spec: C6() }]],
      sectionMass: () => null, // the kernel handle went away mid-render
    });
    expect(answer.state).toBe('unavailable');
  });

  it('refuses when a loaded motor is missing from the design mass', () => {
    // The shape of App's motorFailures case if it ever reached here: a motor
    // the kernel refused is not in `mass`, so subtracting its propellant would
    // report a rocket LIGHTER than its own dry structure.
    const answer = recoveryMass({
      tree: singleStage(),
      info: { mass: 0.11, massEmpty: 0.11 },
      motors: [['m1', { spec: C6() }]],
      sectionMass: () => null,
    });
    expect(answer.state).toBe('unavailable');
  });
});

/**
 * An M1500G-shaped reload: 5.049 kg on the pad, 2.362 kg of propellant, so
 * 2.687 kg of casing and closures stay in the rocket. The point of using a
 * high-power motor here is that the gap is 2.4 kg — the size of the error the
 * owner's Wildman hit when a drogue was sized against pad weight (11.7 kg)
 * instead of the mass that actually descends (8.786 kg).
 */
const M1500G = (): MotorSpec => ({
  designation: 'M1500G',
  diameter: 0.098,
  length: 0.732,
  cgX: 0.366,
  ejectionDelay: 0,
  times: [0, 0.1, 0.5, 1.0, 2.0, 3.0, 3.5],
  thrusts: [0, 1800, 1700, 1600, 1450, 900, 0],
  masses: [5.049, 4.98, 4.63, 4.24, 3.45, 2.85, 2.687],
});

describe('recovery weight — real corpus designs', () => {
  /**
   * lemiv-motors.ork is a real high-power design (the LEMIV flight the
   * validation work is anchored on), imported straight from the file rather
   * than built for this test.
   */
  it('lemiv-motors.ork on an M1500G loses the propellant and only the propellant', async () => {
    const imported = importOrk(fixture('lemiv-motors.ork'));
    expect(stages(imported.tree)).toHaveLength(1);
    const mountId = Object.keys(imported.motors)[0];
    expect(mountId).toBeTruthy();
    const { info, answer } = await onKernel(imported.tree, { [mountId!]: M1500G() });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;

    const propellant = 5.049 - 2.687;
    expect(info.mass - answer.mass).toBeCloseTo(propellant, 9);
    expect(answer.mass).toBeCloseTo(info.massEmpty + 2.687, 9);
    // Sizing a main on pad weight instead of this would be sizing it for a
    // rocket 2.36 kg heavier than the one on the chute.
    expect(info.mass - answer.mass).toBeGreaterThan(2);
  });

  /**
   * Complex.Two-Stage.CDX1 is a RASAero design with real serial staging, so
   * the sustainer-only rule is exercised on geometry nobody wrote for it.
   */
  it('Complex.Two-Stage.CDX1 reports the sustainer, not the stack', async () => {
    const imported = importCdx1(readFileSync(
      join(here, '__fixtures__', 'Complex.Two-Stage.CDX1'), 'utf8'));
    const stageList = stages(imported.tree);
    expect(stageList.length).toBeGreaterThan(1);
    const sustainerMount = motorMounts(imported.tree)
      .find((m) => stageIndexOf(imported.tree, m.id!) === 0);
    expect(sustainerMount).toBeTruthy();

    const { info, sectionMass, answer } = await onKernel(
      imported.tree, Object.fromEntries(motorMounts(imported.tree).map((m) => [m.id!, C6()])));
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    expect(answer.multiStage).toBe(true);
    expect(answer.mass).toBeCloseTo(sectionMass(stageList[0]!.id!)! + BURNOUT, 9);
    // The booster's structure is on the ground: this is BELOW the whole
    // rocket's dry mass, which pad weight never is.
    expect(answer.mass).toBeLessThan(info.massEmpty);
  });
});

/**
 * A two-stage tree whose booster is told never to separate — the case that
 * exists in real files. `LEM-IV.ork` declares `ejection` on the stage node and
 * then overrides SEVEN of its eight flight configurations to `never`; applying
 * one writes the value onto the stage node, which is what this builds.
 */
const twoStageNeverSeparating = (): RocketTree => {
  const t = twoStage();
  const booster = t.components[1] as ComponentNode;
  return {
    ...t,
    components: [t.components[0]!, { ...booster, separationEvent: 'never' } as ComponentNode],
  };
};

describe('what actually comes down — one weight per separating object', () => {
  it('an ordinary two-stage rocket is two objects, and they sum to the whole dry stack', async () => {
    const tree = twoStage();
    const { info, sectionMass, byStage } = await onKernel(tree, { m1: C6(), m2: C6() });
    expect(byStage.state).toBe('ok');
    if (byStage.state !== 'ok') return;

    expect(byStage.groups.map((g) => g.stageNames)).toEqual([['Sustainer'], ['Booster']]);
    expect(byStage.groups.map((g) => g.isSustainer)).toEqual([true, false]);

    const sustainer = groupMass(byStage, 'Sustainer')!;
    const booster = groupMass(byStage, 'Booster')!;

    // The booster is its own dry section plus its own spent casing — the
    // number a flyer buys the booster's canopy against, and the one the app
    // gave no way to see before.
    expect(booster).toBeCloseTo(sectionMass('s2')! + BURNOUT, 9);
    expect(sustainer).toBeCloseTo(info.massEmpty - sectionMass('s2')! + BURNOUT, 9);

    // Nothing is lost or double-counted: the two objects are the whole rocket
    // less the propellant that burned.
    expect(sustainer + booster).toBeCloseTo(info.mass - 2 * PROPELLANT, 9);
  });

  it('the sustainer entry is bit-identical to what recoveryMass has always returned', async () => {
    const { answer, byStage } = await onKernel(twoStage(), { m1: C6(), m2: C6() });
    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    // Same object, one number: the tile and the per-stage readout cannot
    // disagree about the same rocket.
    expect(groupMass(byStage, 'Sustainer')).toBe(answer.mass);
  });

  /**
   * THE `never` BUG, pinned. Before 2026-09-07 the multi-stage arm subtracted
   * every booster's sectionMass without ever reading `separationEvent`, so a
   * booster that stays bolted on was reported as gone — a recovery weight
   * LIGHTER than the object under the chute, which is the direction that
   * undersizes a canopy.
   */
  it('a booster set to Never comes down attached, and the weight includes it', async () => {
    const tree = twoStageNeverSeparating();
    const { info, sectionMass, answer, byStage } = await onKernel(tree, { m1: C6(), m2: C6() });

    expect(recoveryGroups(tree).map((g) => g.map((s) => s.name)))
      .toEqual([['Sustainer', 'Booster']]);
    expect(byStage.state).toBe('ok');
    if (byStage.state !== 'ok') return;
    // One object, so one weight to size: there is no second canopy to buy.
    expect(byStage.groups).toHaveLength(1);

    expect(answer.state).toBe('ok');
    if (answer.state !== 'ok') return;
    // The whole stack, less only what burned.
    expect(answer.mass).toBeCloseTo(info.mass - 2 * PROPELLANT, 9);
    expect(answer.mass).toBeGreaterThan(info.massEmpty);
    // ...and it is not the multi-stage wording, because nothing separated.
    expect(answer.multiStage).toBe(false);
    expect(recoveryMassTitle(answer)).toContain('the dry rocket plus the spent motor casing');

    // The size of the old error, stated: the booster's whole dry section.
    const wasReportedBefore = info.massEmpty - sectionMass('s2')! + BURNOUT;
    expect(answer.mass - wasReportedBefore).toBeCloseTo(sectionMass('s2')! + BURNOUT, 9);
    expect(answer.mass - wasReportedBefore).toBeGreaterThan(0);
  });

  it('a three-stage stack cuts only where something separates', () => {
    const base = twoStage();
    const third = {
      type: 'stage', id: 's3', name: 'Booster 2',
      children: [{
        type: 'bodytube', id: 'b3', length: 0.3, outerRadius: 0.025, thickness: 0.0005, density: 950,
      } as ComponentNode],
    } as ComponentNode;

    // Middle stage bolted on, bottom stage separating: the top two land
    // together and the bottom one lands alone.
    const tree: RocketTree = {
      ...base,
      components: [
        base.components[0]!,
        { ...(base.components[1] as ComponentNode), separationEvent: 'never' } as ComponentNode,
        third,
      ],
    };
    expect(recoveryGroups(tree).map((g) => g.map((s) => s.name)))
      .toEqual([['Sustainer', 'Booster'], ['Booster 2']]);
    expect(sustainerScope(tree).map((s) => s.name)).toEqual(['Sustainer', 'Booster']);
  });

  it('a booster whose motor has no mass curve does not blank the sustainer', async () => {
    // The kernel is given real motors — a spec with no mass column makes IT
    // throw while formatting, long before this file is reached — and the
    // curve-less spec is substituted only in the call under test.
    const tree = twoStage();
    const { info, sectionMass } = await onKernel(tree, { m1: C6(), m2: C6() });
    const noCurve: MotorSpec = { ...C6(), designation: 'D12', masses: [] };
    const byStage = recoveryMassByStage({
      tree, info, sectionMass, motors: [['m1', { spec: C6() }], ['m2', { spec: noCurve }]],
    });
    expect(byStage.state).toBe('ok');
    if (byStage.state !== 'ok') return;

    const sustainer = byStage.groups.find((g) => g.isSustainer)!;
    const booster = byStage.groups.find((g) => !g.isSustainer)!;
    // The number most users are reading survives a booster we cannot answer for.
    expect(sustainer.mass.state).toBe('ok');
    expect(booster.mass.state).toBe('unavailable');
    if (booster.mass.state !== 'unavailable') return;
    expect(booster.mass.reason).toContain('no mass curve');
  });

  it('a single-stage design is one group and its scope is the whole rocket', async () => {
    const tree = singleStage();
    expect(recoveryGroups(tree).map((g) => g.map((s) => s.name))).toEqual([['Sustainer']]);
    const { answer, byStage } = await onKernel(tree, { m1: C6() });
    expect(byStage.state).toBe('ok');
    if (byStage.state !== 'ok' || answer.state !== 'ok') return;
    expect(byStage.groups).toHaveLength(1);
    expect(byStage.groups[0]!.mass).toEqual(answer);
  });

  /**
   * The real corpus two-stage, so the per-stage arithmetic is exercised on
   * geometry nobody wrote for it.
   */
  it('Complex.Two-Stage.CDX1 gives the booster its own weight', async () => {
    const imported = importCdx1(readFileSync(
      join(here, '__fixtures__', 'Complex.Two-Stage.CDX1'), 'utf8'));
    const stageList = stages(imported.tree);
    expect(stageList.length).toBeGreaterThan(1);
    const { info, sectionMass, byStage } = await onKernel(
      imported.tree, Object.fromEntries(motorMounts(imported.tree).map((m) => [m.id!, C6()])));
    expect(byStage.state).toBe('ok');
    if (byStage.state !== 'ok') return;
    expect(byStage.groups.length).toBe(stageList.length);

    const booster = byStage.groups[1]!;
    expect(booster.isSustainer).toBe(false);
    expect(booster.mass.state).toBe('ok');
    if (booster.mass.state !== 'ok') return;
    // The loaded booster separates at burnout carrying its spent casing.
    expect(booster.mass.mass).toBeCloseTo(sectionMass(stageList[1]!.id!)! + BURNOUT, 9);
    expect(booster.mass.mass).toBeGreaterThan(0);
    expect(booster.mass.mass).toBeLessThan(info.massEmpty);
  });
});

it('Dec21:S7b-1 uses the attached mass when the stack splits on the ground', async () => {
  const tree = twoStage();
  const { info, sectionMass } = await onKernel(tree, { m1: C6(), m2: C6() });
  const split = { type: 'STAGE_SEPARATION', time: 60, sourceId: 's2' };
  const result = { events: [{ type: 'GROUND_HIT', time: 30 }, split], branches: [{ events: [split] }] } as FlightResult;
  const flightEvents = completedRecoveryEvents(result);
  expect(flightEvents).toEqual([]);
  const r = recoveryMass({ tree, info, sectionMass, flightEvents,
    motors: [['m1', { spec: C6() }], ['m2', { spec: C6() }]] });
  expect(r).toMatchObject({ state: 'ok', mass: expect.closeTo(info.mass, 10) });
  expect(r).not.toHaveProperty('estimate');
});

it.each(['ejection', 'ignition', 'burnout'])('S7b-1: refuses %s separation without a firing motor', async (trigger) => {
  const tree = twoStage();
  tree.components[1]!['separationEvent'] = trigger;
  for (const event of [undefined, 'never', 'burnout', 'ejectioncharge'] as const) {
    const { answer } = await onKernel(tree, event ? { m1: C6(), m2: C6() } : { m1: C6() },
      event ? { m2: event, m1: 'launch' } : { m1: 'launch' });
    expect(answer.state).toBe('unavailable');
    if (answer.state === 'unavailable') expect(answer.reason).toContain(trigger + ' separation cannot fire');
  }
}, 60000);

it('S7b-1: refuses a plugged ejection booster that the kernel lands still attached', async () => {
  const tree = twoStage();
  tree.components[1]!.children![0]!.children!.unshift({ type: 'trapezoidfinset', id: 'f2', finCount: 3,
    rootChord: 0.07, tipChord: 0.04, sweep: 0.03, height: 0.04, thickness: 0.003,
    position: { method: 'bottom', offset: 0 } } as ComponentNode);
  const { rocket, info, answer } = await onKernel(tree, { m1: C6(), m2: { ...C6(), ejectionDelay: Infinity } }, { m1: 'burnout' });
  const { DEFAULT_CONDITIONS, kernelSimOptions } = await import('../components/LaunchPanel.js');
  const flight = rocket.simulate(kernelSimOptions(DEFAULT_CONDITIONS));
  expect(flight.events.map((e) => e.type)).toContain('GROUND_HIT');
  expect(flight.events.map((e) => e.type)).not.toContain('STAGE_SEPARATION');
  expect(flight.series.mass.at(-1)).toBeCloseTo(info.mass - 2 * PROPELLANT, 9);
  expect(answer.state).toBe('unavailable');
  if (answer.state === 'unavailable') expect(answer.reason).toContain('ejection separation cannot fire');
}, 60000);

it.each([
  { event: 'ejectioncharge', lower: 'launch', consumed: PROPELLANT },
  { event: 'burnout', lower: 'never', consumed: 0 },
  { event: 'burnout', lower: 'launch', consumed: 2 * PROPELLANT },
] as const)('W2I r2 S7b-1: weighs an attached stack with $event over a plugged $lower motor', async ({ event, lower, consumed }) => {
  const tree = twoStage();
  tree.components[1]!['separationEvent'] = 'never';
  const { answer, byStage, info } = await onKernel(tree,
    { m1: C6(), m2: { ...C6(), ejectionDelay: Infinity } }, { m1: event, m2: lower });
  expect(answer).toMatchObject({ state: 'ok', mass: expect.closeTo(info.mass - consumed, 9) });
  expect(groupMass(byStage, 'Sustainer')).toBeCloseTo(info.mass - consumed, 9);
}, 60000);

it('W2I r2 S7b-1: weighs both groups when a motor remains unlit after separation', async () => {
  const tree = twoStage();
  tree.components[1]!['separationEvent'] = 'burnout';
  const { byStage, info, sectionMass } = await onKernel(tree,
    { m1: C6(), m2: { ...C6(), ejectionDelay: Infinity } }, { m1: 'ejectioncharge', m2: 'launch' });
  const boosterDry = sectionMass('s2')!;
  expect(groupMass(byStage, 'Sustainer')).toBeCloseTo(info.massEmpty - boosterDry + (BURNOUT + PROPELLANT), 9);
  expect(groupMass(byStage, 'Booster')).toBeCloseTo(boosterDry + BURNOUT, 9);
}, 60000);

it.each([
  ['two stages', 'burnout'], ['two stages', 'ignition'], ['two stages', 'launch'],
  ['three stages', 'ejection'], ['three stages', 'upperignition'],
] as const)('W2-i: recovery estimate after an early booster cut with %s and %s separation', async (stack, trigger) => {
  const tree = twoStage();
  const booster = tree.components[1]!;
  const body = booster.children![0]!;
  const fins = { type: 'trapezoidfinset', id: 'f2', finCount: 3, rootChord: 0.07, tipChord: 0.04,
    sweep: 0.03, height: 0.04, thickness: 0.003, position: { method: 'bottom', offset: 0 } } as ComponentNode;
  body.children!.unshift(fins);
  tree.components[0]!.children![1]!.children!.find(n => n.id === 'p1')!['deployEvent'] = 'apogee';
  const motors = { m1: C6(), m2: C6(), ...(stack === 'three stages' ? { m3: C6() } : {}) };
  if (stack === 'three stages') {
    booster['separationEvent'] = trigger;
    tree.components.push({ ...booster, id: 's3', name: 'Bottom booster', separationEvent: 'burnout', children: [
      { ...body, id: 'b3', children: [{ ...fins, id: 'f3' }, { ...body.children![1]!, id: 'm3' }] },
    ] });
  } else {
    Object.assign(booster, { separationEvent: trigger, separationDelay: 1 });
  }
  const { rocket, byStage, input } = await onKernel(tree, motors,
    { m1: 'ejectioncharge', ...(stack === 'three stages' ? { m2: 'ejectioncharge' } : {}) });
  const { DEFAULT_CONDITIONS, kernelSimOptions } = await import('../components/LaunchPanel.js');
  const flight = rocket.simulate(kernelSimOptions(DEFAULT_CONDITIONS));
  const flightEvents = completedRecoveryEvents(flight);
  if (!flightEvents) throw new Error('Expected every flight branch to complete');
  expect(new Set(flightEvents.filter(event => event.type === 'STAGE_SEPARATION').map(event => event.sourceId)))
    .toEqual(new Set([stack === 'three stages' ? 's3' : 's2']));
  expect(flight.events.some(event => event.type === 'IGNITION' && event.motorMountId === 'm1')).toBe(false);
  expect(flight.events.some(event => event.type === 'RECOVERY_DEVICE_DEPLOYMENT')).toBe(true);
  const landing = flight.events.find(event => event.type === 'GROUND_HIT')!.time;
  const landingMass = flight.series.mass[flight.series.time.findIndex(time => time >= landing - 1e-9)]!;
  const flown = recoveryMassByStage({ ...input, flightEvents });
  expect(groupMass(flown, 'Sustainer')).toBeCloseTo(landingMass, 9);
  expect(groupMass(byStage, 'Sustainer')).toBeCloseTo(landingMass, 9);
  expect(byStage).toMatchObject({ groups: [{ stageIds: stack === 'three stages' ? ['s1', 's2'] : ['s1'] }, {}] });
}, 60000);

it('W2-i: an independently scheduled cut wins an equal-time charge', async () => {
  const tree = twoStage();
  const booster = tree.components[1]!;
  Object.assign(booster, { separationEvent: 'burnout', separationDelay: 1 });
  const { answer, sectionMass } = await onKernel(tree,
    { m1: C6(), m2: { ...C6(), ejectionDelay: 1 } });
  expect(answer).toMatchObject({ state: 'ok', mass: expect.closeTo(sectionMass('s1')! + C6().masses[0]!, 9) });
}, 60000);

it('W2-i: an independently scheduled cut wins an equal-time burnout', async () => {
  const tree = twoStage();
  const motor = C6();
  Object.assign(tree.components[1]!, { separationEvent: 'launch', separationDelay: motor.times.at(-1) });
  const { answer, sectionMass } = await onKernel(tree, { m1: C6(), m2: motor }, { m1: 'burnout' });
  expect(answer).toMatchObject({ state: 'ok', mass: expect.closeTo(sectionMass('s1')! + C6().masses[0]!, 9) });
}, 60000);

it('W2-i: an unresolved Auto delay cannot prove the charge reaches the upper stage before a timed cut', async () => {
  const tree = twoStage();
  Object.assign(tree.components[1]!, { separationEvent: 'burnout', separationDelay: 1 });
  const { answer, sectionMass } = await onKernel(tree, { m1: C6(), m2: C6() }, {}, ['m2']);
  expect(answer).toMatchObject({ state: 'ok', mass: expect.closeTo(sectionMass('s1')! + C6().masses[0]!, 9) });
  expect(recoveryMassTitle(answer)).toContain('event timing cannot be determined');
}, 60000);

it.each(['missing burn time', 'unknown ignition event', 'unknown separation event'])('W2-i: retains the larger stack for %s', mode => {
  const tree = twoStage();
  tree.components[1]!['separationEvent'] = mode === 'unknown separation event' ? 'futureevent' : 'burnout';
  const lower = C6();
  if (mode === 'missing burn time') lower.times = [];
  const input: RecoveryMassInput = {
    tree, info: { mass: 0.342, massEmpty: 0.3 },
    motors: [['m1', { spec: C6(), ignition: { event: 'burnout' } }],
      ['m2', { spec: lower, ...(mode === 'unknown ignition event'
        ? { ignition: { event: 'futureevent' as IgnitionEvent } } : {}) }]],
    sectionMass: id => id === 's1' ? 0.2 : 0.1,
  };
  const result = recoveryMassByStage(input);
  expect(result.state === 'ok' && result.groups.map(group => group.stageIds)).toEqual([['s1', 's2']]);
  const expected = input.info.mass - (mode === 'unknown separation event' ? PROPELLANT : 0);
  expect(groupMass(result, 'Sustainer')).toBeCloseTo(expected, 9);
  expect(recoveryMassTitle(recoveryMass(input))).toContain('event timing cannot be determined');
});

const addStageMotor = (stage: ComponentNode, id: string): void => {
  const body = stage.children!.find(node => node.type === 'bodytube')!;
  const mount = body.children!.find(node => node['motorMount'] === true)!;
  body.children!.push({ ...mount, id, position: { method: 'bottom', offset: 0.01 } });
};

const recoveryTestStack = (threeStages = false): RocketTree => {
  const tree = twoStage();
  const booster = tree.components[1]!;
  const body = booster.children![0]!;
  const fins = { type: 'trapezoidfinset', id: 'f2', finCount: 3, rootChord: 0.07, tipChord: 0.04,
    sweep: 0.03, height: 0.04, thickness: 0.003, position: { method: 'bottom', offset: 0 } } as ComponentNode;
  body.children!.unshift(fins);
  tree.components[0]!.children![1]!.children!.find(node => node.id === 'p1')!['deployEvent'] = 'apogee';
  if (threeStages) {
    tree.components.push({ ...booster, id: 's3', name: 'Bottom booster', children: [
      { ...body, id: 'b3', children: [{ ...fins, id: 'f3' }, { ...body.children![1]!, id: 'm3' }] },
    ] });
  }
  return tree;
};

const expectRecoveryAtLanding = async (
  built: Awaited<ReturnType<typeof onKernel>>, groups: string[][], fired: string[],
) => {
  const { DEFAULT_CONDITIONS, kernelSimOptions } = await import('../components/LaunchPanel.js');
  const flight = built.rocket.simulate(kernelSimOptions(DEFAULT_CONDITIONS));
  const flightEvents = completedRecoveryEvents(flight);
  expect(flightEvents).toBeDefined();
  const litMounts = new Set(flight.events.filter(event => event.type === 'IGNITION').map(event => event.motorMountId));
  expect([...litMounts].sort()).toEqual(fired);
  expect(flight.events.some(event => event.type === 'RECOVERY_DEVICE_DEPLOYMENT')).toBe(true);
  const landing = flight.events.find(event => event.type === 'GROUND_HIT')!.time;
  const landingMass = flight.series.mass[flight.series.time.findIndex(time => time >= landing - 1e-9)]!;
  const flown = recoveryMassByStage({ ...built.input, flightEvents });
  expect(groupMass(flown, 'Sustainer')).toBeCloseTo(landingMass, 9);
  expect(groupMass(built.byStage, 'Sustainer')).toBeCloseTo(landingMass, 9);
  for (const result of [flown, built.byStage]) {
    expect(result.state === 'ok' && result.groups.map(group => group.stageIds)).toEqual(groups);
  }
  return flight;
};

const withBurnTime = (burnTime: number): MotorSpec => {
  const motor = C6();
  return { ...motor, times: motor.times.map(time => time * (burnTime / motor.times.at(-1)!)) };
};

it.each([
  { review: 'Codex', autoBurn: 0.75, autoDelay: 5, fixedDelay: 15, middleBurn: 8, middleDelay: 2.75, cutDelay: 3 },
  { review: 'agy', autoBurn: 0.4, autoDelay: 0, fixedDelay: 10, middleBurn: 2.5, middleDelay: 1.5, cutDelay: 2 },
])('W2-i r3 $review: an Auto charge can beat a fixed charge and advance the middle cut', async scenario => {
  const tree = recoveryTestStack(true);
  const [, middle, bottom] = tree.components;
  Object.assign(middle!, { separationEvent: 'burnout', separationDelay: scenario.cutDelay });
  bottom!['separationEvent'] = 'never';
  addStageMotor(middle!, 'm4');
  addStageMotor(bottom!, 'm5');
  const autoMotor = { ...withBurnTime(scenario.autoBurn), ejectionDelay: scenario.autoDelay };
  const built = await onKernel(tree, {
    m1: C6(), m2: { ...withBurnTime(scenario.middleBurn), ejectionDelay: scenario.middleDelay },
    m3: { ...C6(), ejectionDelay: scenario.fixedDelay }, m4: { ...withBurnTime(0.5), ejectionDelay: Infinity }, m5: autoMotor,
  }, { m1: 'ejectioncharge', m2: 'launch', m4: 'ejectioncharge' }, ['m5']);
  // Replay the review's resolved Auto delay in the kernel; preflight sees only Auto.
  const flight = await expectRecoveryAtLanding(built, [['s1'], ['s2', 's3']], ['m2', 'm3', 'm4', 'm5']);
  const autoCharge = scenario.autoBurn + scenario.autoDelay;
  expect(flight.events.find(event => event.type === 'IGNITION' && event.motorMountId === 'm4')?.time)
    .toBeCloseTo(autoCharge, 9);
  expect(flight.events.find(event => event.type === 'STAGE_SEPARATION' && event.sourceId === 's2')?.time)
    .toBeCloseTo(autoCharge + 0.5 + scenario.cutDelay, 9);
  expect(recoveryMassTitle(built.answer)).toContain('event timing cannot be determined');
  expect(built.byStage.state === 'ok' && recoveryMassTitle(built.byStage.groups[1]!.mass))
    .not.toContain('event timing cannot be determined');
}, 60000);

it.each([
  ['burnout', 'burnout'], ['ejection', 'ejectioncharge'],
] as const)('W2-i r3: a zero-delay %s cut follows the signal that queues it', async (trigger, ignition) => {
  const tree = recoveryTestStack();
  tree.components[1]!['separationEvent'] = trigger;
  const built = await onKernel(tree, { m1: C6(), m2: { ...C6(), ejectionDelay: 0 } }, { m1: ignition });
  await expectRecoveryAtLanding(built, [['s1'], ['s2']], ['m1', 'm2']);
}, 60000);

it('W2-i r3: burnout reaches the sustainer before its own Auto ejection cut', async () => {
  const tree = recoveryTestStack();
  const built = await onKernel(tree, { m1: C6(), m2: C6() }, { m1: 'burnout' }, ['m2']);
  await expectRecoveryAtLanding(built, [['s1'], ['s2']], ['m1', 'm2']);
  expect(recoveryMassTitle(built.answer)).not.toContain('event timing cannot be determined');
}, 60000);

it.each(['ejection', 'upperignition'] as const)('W2-i r3: Auto and fixed %s candidates keep the booster sizing group', async trigger => {
  const tree = recoveryTestStack();
  const [upper, lower] = tree.components;
  lower!['separationEvent'] = trigger;
  if (trigger === 'upperignition') {
    addStageMotor(upper!, 'm3');
  } else {
    addStageMotor(lower!, 'm3');
  }
  const autoDelay = trigger === 'upperignition' ? C6().ejectionDelay : 0;
  const built = await onKernel(tree, { m1: C6(), m2: { ...C6(), ejectionDelay: autoDelay }, m3: C6() },
    trigger === 'upperignition' ? { m3: ['launch', 3] } : {}, ['m2']);
  await expectRecoveryAtLanding(built, [['s1'], ['s2']], trigger === 'upperignition' ? ['m2', 'm3'] : ['m1', 'm2', 'm3']);
  const title = recoveryMassTitle(built.answer);
  if (trigger === 'upperignition') expect(title).toContain('event timing cannot be determined');
  else expect(title).not.toContain('event timing cannot be determined');
}, 60000);

it('W2-i r3: an unused Auto source adds no uncertainty to either recovery group', async () => {
  const tree = recoveryTestStack();
  Object.assign(tree.components[1]!, { separationEvent: 'burnout', separationDelay: 0.5 });
  const built = await onKernel(tree, { m1: C6(), m2: C6() }, { m1: 'burnout' }, ['m2']);
  await expectRecoveryAtLanding(built, [['s1'], ['s2']], ['m1', 'm2']);
  if (built.byStage.state !== 'ok') throw new Error('Expected both recovery groups');
  for (const group of built.byStage.groups) {
    expect(recoveryMassTitle(group.mass)).not.toContain('event timing cannot be determined');
  }
}, 60000);

it('W2-i: compares ignition clocks before the middle booster cuts a later charge', async () => {
  const tree = recoveryTestStack(true);
  const middle = tree.components[1]!;
  Object.assign(middle, { separationEvent: 'burnout', separationDelay: 0.25 });
  Object.assign(tree.components[2]!, { separationEvent: 'burnout', separationDelay: 0.25 });
  addStageMotor(middle, 'm4');
  const short = C6();
  short.times = short.times.map(time => time * 0.2);
  const built = await onKernel(tree, { m1: C6(), m2: { ...C6(), ejectionDelay: 0 }, m3: C6(), m4: short },
    { m1: 'ejectioncharge', m2: ['launch', 2], m4: 'burnout' });
  await expectRecoveryAtLanding(built, [['s1'], ['s2'], ['s3']], ['m2', 'm3', 'm4']);
}, 60000);

it('W2-i: a detached burnout cannot replace a detached charge', async () => {
  const tree = recoveryTestStack(true);
  const middle = tree.components[1]!;
  middle['separationEvent'] = 'burnout';
  Object.assign(tree.components[2]!, { separationEvent: 'ignition', separationDelay: 1 });
  addStageMotor(middle, 'm4');
  const built = await onKernel(tree, { m1: C6(), m2: C6(), m3: C6(), m4: C6() },
    { m1: 'ejectioncharge', m2: 'ejectioncharge', m4: 'burnout' });
  await expectRecoveryAtLanding(built, [['s1', 's2'], ['s3']], ['m3']);
}, 60000);

it.each(['ignition', 'launch'])('W2-i: %s separation can cut off the sustainer burnout trigger', async trigger => {
  const tree = recoveryTestStack();
  Object.assign(tree.components[1]!, { separationEvent: trigger, separationDelay: 1 });
  const built = await onKernel(tree, { m1: C6(), m2: C6() }, { m1: 'burnout' });
  await expectRecoveryAtLanding(built, [['s1'], ['s2']], ['m2']);
  expect(recoveryMassTitle(built.answer)).toContain('retained motors');
  expect(recoveryMassTitle(built.answer)).toContain('full loaded mass');
}, 60000);

it('W2-i: upper ignition triggered by a short motor cuts a longer motor’s charge', async () => {
  const tree = recoveryTestStack();
  const [upper, lower] = tree.components;
  Object.assign(lower!, { separationEvent: 'upperignition', separationDelay: 0.5 });
  addStageMotor(upper!, 'm4');
  addStageMotor(lower!, 'm3');
  const short = C6();
  short.times = short.times.map(time => time * 0.4);
  const long = C6();
  long.times = long.times.map(time => time * 1.2);
  const built = await onKernel(tree,
    { m1: C6(), m2: { ...short, ejectionDelay: Infinity }, m3: { ...long, ejectionDelay: 0 }, m4: C6() },
    { m1: 'burnout', m4: 'ejectioncharge' });
  await expectRecoveryAtLanding(built, [['s1'], ['s2']], ['m1', 'm2', 'm3']);
}, 60000);

it('W2-i: a delayed booster ignition moves its charge past the cut', async () => {
  const tree = recoveryTestStack();
  const lower = tree.components[1]!;
  Object.assign(lower, { separationEvent: 'burnout', separationDelay: 0.5 });
  addStageMotor(lower, 'm3');
  const built = await onKernel(tree,
    { m1: C6(), m2: { ...C6(), ejectionDelay: Infinity }, m3: { ...C6(), ejectionDelay: 0.25 } },
    { m3: ['launch', 0.75] });
  await expectRecoveryAtLanding(built, [['s1'], ['s2']], ['m2', 'm3']);
}, 60000);

it('W2-i: a later-listed detached charge cannot replace a viable charge', async () => {
  const tree = recoveryTestStack();
  const lower = tree.components[1]!;
  Object.assign(lower, { separationEvent: 'burnout', separationDelay: 1 });
  addStageMotor(lower, 'm3');
  const built = await onKernel(tree, { m1: C6(), m2: { ...C6(), ejectionDelay: 0.25 }, m3: C6() });
  await expectRecoveryAtLanding(built, [['s1'], ['s2']], ['m1', 'm2', 'm3']);
}, 60000);

it('W2-i: the first burnout can cut a charge with a shorter delay on another mount', async () => {
  const tree = twoStage();
  const booster = tree.components[1]!;
  booster['separationEvent'] = 'burnout';
  const mounts = booster.children![0]!.children!;
  mounts.push({ ...mounts[0]!, id: 'm3' });
  const longer = C6();
  longer.times = longer.times.map(time => time * 2);
  const { answer, sectionMass } = await onKernel(tree,
    { m1: C6(), m2: C6(), m3: { ...longer, ejectionDelay: 0 } });
  expect(answer).toMatchObject({ state: 'ok', mass: expect.closeTo(sectionMass('s1')! + C6().masses[0]!, 9) });
}, 60000);

it.each(['launch', 'burnout'] as const)('W2-i: upper ignition on %s can cut off a charge for another upper motor', async event => {
  const tree = twoStage();
  Object.assign(tree.components[1]!, { separationEvent: 'upperignition', separationDelay: 1 });
  const mounts = tree.components[0]!.children![1]!.children!;
  mounts.push({ ...mounts.find(node => node.id === 'm1')!, id: 'm3' });
  const { answer, sectionMass } = await onKernel(tree, { m1: C6(), m2: C6(), m3: C6() }, { m1: event });
  expect(answer).toMatchObject({ state: 'ok', mass: expect.closeTo(sectionMass('s1')! + BURNOUT + C6().masses[0]!, 9) });
}, 60000);

it('W2I r2 S7b-1: one lower motor that can fire a charge is enough', async () => {
  const tree = twoStage();
  tree.components[1]!['separationEvent'] = 'never';
  const mounts = tree.components[1]!.children![0]!.children!;
  mounts.push({ ...mounts[0]!, id: 'm3' });
  const { answer, info } = await onKernel(tree,
    { m1: C6(), m2: { ...C6(), ejectionDelay: Infinity }, m3: C6() },
    { m1: 'ejectioncharge', m2: 'launch', m3: 'launch' });
  expect(answer).toMatchObject({ state: 'ok', mass: expect.closeTo(info.mass - 3 * PROPELLANT, 9) });
}, 60000);

it('W2I r2 S7b-g1: refuses upperignition when the upper motor waits on a plugged charge', async () => {
  const tree = twoStage();
  tree.components[1]!['separationEvent'] = 'upperignition';
  const { answer } = await onKernel(tree,
    { m1: C6(), m2: { ...C6(), ejectionDelay: Infinity } }, { m1: 'ejectioncharge', m2: 'launch' });
  expect(answer).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('upperignition separation cannot fire') });
}, 60000);

it.each([
  ['automatic', 'never'], ['automatic', 'burnout'], ['automatic', 'upperignition'],
  [undefined, 'never'], [undefined, 'burnout'], [undefined, 'upperignition'],
] as const)('W2I r3 S7b-1 and S7b-g1: resolves %s ignition over a fixed plugged booster with %s separation', async (event, trigger) => {
  const tree = twoStage();
  tree.components[1]!['separationEvent'] = trigger;
  const { answer, byStage, info, sectionMass } = await onKernel(tree,
    { m1: C6(), m2: { ...C6(), ejectionDelay: Infinity } }, event ? { m1: event } : undefined);
  if (trigger === 'upperignition') {
    expect(answer).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('upperignition separation cannot fire') });
  } else if (trigger === 'burnout') {
    const boosterDry = sectionMass('s2')!;
    expect(groupMass(byStage, 'Sustainer')).toBeCloseTo(info.massEmpty - boosterDry + (BURNOUT + PROPELLANT), 9);
    expect(groupMass(byStage, 'Booster')).toBeCloseTo(boosterDry + BURNOUT, 9);
  } else {
    expect(groupMass(byStage, 'Sustainer')).toBeCloseTo(info.mass - PROPELLANT, 9);
  }
}, 60000);

it.each(['never', 'ejection'] as const)('W2I r3 S7b-1 and S7b-g1: Auto delay supplies a charge with %s separation and stored Infinity', async (trigger) => {
  const tree = twoStage();
  tree.components[1]!['separationEvent'] = trigger;
  const { answer, info, sectionMass } = await onKernel(tree,
    { m1: C6(), m2: { ...C6(), ejectionDelay: Infinity } }, { m1: 'ejectioncharge' }, ['m2']);
  const expected = trigger === 'never' ? info.mass - 2 * PROPELLANT : info.massEmpty - sectionMass('s2')! + BURNOUT;
  expect(answer).toMatchObject({ state: 'ok', mass: expect.closeTo(expected, 9) });
}, 60000);

it.each(['altitudeascending', 'altitudedescending'])('ROUND2 S7b-1: retains the static estimate for %s separation', async (trigger) => {
  const tree = twoStage();
  Object.assign(tree.components[1]!, { separationEvent: trigger, separationAltitude: 100000 });
  const { answer, byStage, info, sectionMass } = await onKernel(tree, { m1: C6(), m2: C6() });
  expect(answer.state).toBe('ok');
  expect(groupMass(byStage, 'Sustainer')).toBeCloseTo(info.massEmpty - sectionMass('s2')! + C6().masses[0]!, 9);
  expect(groupMass(byStage, 'Booster')).toBeCloseTo(sectionMass('s2')! + BURNOUT, 9);
  expect(recoveryMassTitle(answer)).toContain('event timing cannot be determined');
}, 60000);

it.each(['empty', 'never', 'launch'] as const)('ROUND2 S7b-1: upperignition uses the upper motor (%s)', async (upper) => {
  const tree = twoStage();
  tree.components[1]!['separationEvent'] = 'upperignition';
  // The booster's lit motor must not stand in for a missing upper ignition.
  const motors: Record<string, MotorSpec> = upper === 'empty' ? { m2: C6() } : { m1: { ...C6(), ejectionDelay: Infinity }, m2: C6() };
  const { answer } = await onKernel(tree, motors, upper === 'empty' ? {} : { m1: upper });
  expect(answer.state).toBe(upper === 'launch' ? 'ok' : 'unavailable');
  if (answer.state === 'unavailable') expect(answer.reason).toContain('upperignition separation cannot fire');
}, 60000);

it('ROUND2 S7b-1: upperignition does not need a motor on the separating stage', async () => {
  const tree = twoStage();
  tree.components[1]!['separationEvent'] = 'upperignition';
  const { answer } = await onKernel(tree, { m1: C6() }, { m1: 'launch' });
  expect(answer.state).toBe('ok');
}, 60000);


describe('R2 missing-burnout disclosure', () => {
  // Synthetic completed-flight evidence tests disclosure and unchanged kg
  // arithmetic; no ignition or partial consumption is inferred from absence.
  const input = (): RecoveryMassInput => ({
    tree: singleStage(), info: { mass: 0.221, massEmpty: 0.2 },
    motors: [['m1', { spec: C6() }]], sectionMass: () => 0.2,
  });
  const disclosed = (r: RecoveryMass) => {
    expect(r).toMatchObject({ state: 'ok', loadedWithoutBurnout: true });
    if (r.state !== 'ok') return;
    expect(r.note).toContain('The app counts each retained motor that did not light before landing at its full loaded mass.');
    expect(r).not.toHaveProperty('estimate');
    expect(recoveryMassTitle(r)).toContain(r.note);
    expect(recoveryMassTitle(r)).not.toMatch(/spent|gone by apogee|casing at burnout|partly|partially|unburned/);
    expect(recoveryMassTitle(r)).toContain('not on pad weight');
  };

  it.each(['motorMountId', 'sourceId'])('keeps normal burnout guidance with a recorded %s', (key) => {
    const r = recoveryMass({ ...input(), flightEvents: [{ type: 'BURNOUT', time: 2, [key]: 'm1' }] });
    expect(r).toMatchObject({ state: 'ok', mass: expect.closeTo(0.209, 12) });
    expect(r).not.toHaveProperty('note');
    expect(r).not.toHaveProperty('loadedWithoutBurnout');
    expect(recoveryMassTitle(r)).toContain('the propellant is gone by apogee');
  });

  it.each(['automatic', 'never'] as const)('discloses missing burnout for %s ignition without claiming a partial burn', (event) => {
    const i = input();
    i.motors = [['m1', { spec: C6(), ignition: { event } }]];
    const r = recoveryMass({ ...i, flightEvents: [] });
    expect(r).toMatchObject({ state: 'ok', mass: expect.closeTo(0.221, 12) });
    disclosed(r);
  });

  it.each(['automatic', 'never'] as const)('does not claim missing flight evidence for an unflown %s motor', (event) => {
    const r = recoveryMass({ ...input(), motors: [['m1', { spec: C6(), ignition: { event } }]] });
    expect(r).toMatchObject({ state: 'ok', mass: expect.closeTo(event === 'never' ? 0.221 : 0.209, 12) });
    if (event === 'never') {
      expect(r).toMatchObject({ loadedWithoutBurnout: true });
      expect(recoveryMassTitle(r)).toContain('its retained motors');
      expect(recoveryMassTitle(r)).toContain('The estimate counts retained motors');
    } else {
      expect(r).not.toHaveProperty('note');
      expect(r).not.toHaveProperty('loadedWithoutBurnout');
      expect(recoveryMassTitle(r)).toContain('the propellant is gone by apogee');
    }
    expect(recoveryMassTitle(r)).not.toContain('did not light before landing');
  });

  it('discloses a loaded cluster alongside a burned mount without changing either mass', () => {
    const i = input();
    i.tree = singleStage({ cluster: '3-ring' });
    i.tree.components[0]!.children![1]!.children!.push({ type: 'innertube', id: 'm2', motorMount: true } as ComponentNode);
    i.motors = [...i.motors, ['m2', { spec: C6() }]];
    i.info = { mass: 0.284, massEmpty: 0.2 }; // Three loaded C6s and one burned C6.
    const r = recoveryMass({ ...i, flightEvents: [{ type: 'BURNOUT', time: 2, motorMountId: 'm2' }] });
    expect(r).toMatchObject({ state: 'ok', mass: expect.closeTo(0.272, 12) });
    disclosed(r);
  });

  it.each(['m1', 'm2'])('limits disclosure to the separated group retaining %s without burnout', (missing) => {
    const i: RecoveryMassInput = { ...input(), tree: twoStage(),
      info: { mass: 0.342, massEmpty: 0.3 },
      motors: [['m1', { spec: C6() }], ['m2', { spec: C6() }]],
      sectionMass: (id) => id === 's1' ? 0.2 : 0.1,
      flightEvents: [{ type: 'STAGE_SEPARATION', time: 3, sourceId: 's2' },
        { type: 'BURNOUT', time: 2, motorMountId: missing === 'm1' ? 'm2' : 'm1' }],
    };
    const r = recoveryMassByStage(i);
    expect(r.state).toBe('ok');
    if (r.state !== 'ok') return;
    expect(r.groups.map((g) => g.stageIds)).toEqual([['s1'], ['s2']]);
    for (const [index, group] of r.groups.entries()) {
      const affected = missing === `m${index + 1}`;
      expect(group.mass).toMatchObject({ state: 'ok',
        mass: expect.closeTo((index === 0 ? 0.2 : 0.1) + (affected ? 0.021 : BURNOUT), 12) });
      if (affected) disclosed(group.mass);
      else {
        expect(group.mass).not.toHaveProperty('loadedWithoutBurnout');
        expect(recoveryMassTitle(group.mass)).toContain('motor casing at burnout');
        expect(recoveryMassTitle(group.mass)).not.toContain('full loaded mass');
      }
      expect(recoveryMassTitle(group.mass)).toContain('Uses the separations and motor burnouts recorded');
      expect(recoveryMassTitle(group.mass)).toContain('size those separately');
    }
    expect(recoveryMass(i)).toEqual(r.groups[0]!.mass);
  });
});

describe('K1 matching flight recovery', () => {
  const input = () => ({ tree: twoStage(), info: { mass: 0.342, massEmpty: 0.3 },
    motors: [['m1', { spec: C6() }], ['m2', { spec: C6() }]] as const,
    sectionMass: (id: string) => id === 's1' ? 0.2 : 0.1 });
  it.each(['', '   '])('Dec21:S7b-11 gives a blank booster name %j a Stage 2 recovery heading', name => {
    const i = input();
    Object.assign(i.tree.components[1]!, { name, separationEvent: 'ejection' });
    expect(recoveryMassByStage(i)).toMatchObject({
      state: 'ok', groups: [expect.anything(), { stageIds: ['s2'], stageNames: ['Stage 2'] }],
    });
  });
  it.each([
    ['', 'booster', 'Booster'],
    ['   ', 'booster', 'Booster'],
    ['Side\u202e', 'Side[U+202E]', 'Side[U+202E]'],
  ])('S7b-g7 names a booster safely in all static separation notes (%j)', (name, reasonName, noteName) => {
    const i = input();
    const booster = i.tree.components[1]!;
    booster.name = name;
    booster['separationEvent'] = 'ejection';
    const plugged = { ...i, motors: [i.motors[0], ['m2', { spec: { ...C6(), ejectionDelay: Infinity } }]] as const };
    expect.soft(recoveryMassByStage(plugged)).toMatchObject({
      state: 'unavailable', reason: expect.stringContaining(`the ${reasonName} ejection separation cannot fire`),
    });
    expect.soft(recoveryMassTitle(recoveryMass(i))).toContain(`${noteName} separation on its configured trigger and delay`);
    Object.assign(booster, { separationEvent: 'altitudeascending', separationAltitude: 200 });
    expect.soft(recoveryMassTitle(recoveryMass(i))).toContain(`${noteName} separation at 200 m`);
    Object.assign(booster, { separationEvent: 'burnout', separationDelay: NaN });
    expect(recoveryMassTitle(recoveryMass(i))).toContain(`${noteName} staying attached because`);
  });
  const burned = [{ type: 'BURNOUT', time: 2, motorMountId: 'm2' },
    { type: 'BURNOUT', time: 4, motorMountId: 'm1' }];

  it('uses reached separation events and keeps unreached altitude stages attached', () => {
    const i = input();
    Object.assign(i.tree.components[1]!, { separationEvent: 'altitudeascending', separationAltitude: 200 });
    const reached = recoveryMassByStage({ ...i, flightEvents: [...burned,
      { type: 'STAGE_SEPARATION', time: 3, sourceId: 's2' }] });
    expect(groupMass(reached, 'Sustainer')).toBeCloseTo(0.209, 10);
    const missed = recoveryMassByStage({ ...i, flightEvents: burned });
    expect(missed.state).toBe('ok');
    if (missed.state !== 'ok') return;
    expect(missed.groups.map((g) => g.stageIds)).toEqual([['s1', 's2']]);
    expect(missed.groups[0]!.mass).toMatchObject({ mass: expect.closeTo(0.318, 10) });
  });

  it('keeps automatic ignition failures loaded and delayed separation attached', () => {
    const i = input();
    Object.assign(i.tree.components[1]!, { separationEvent: 'burnout', separationDelay: 1000 });
    i.motors[1][1].spec.ejectionDelay = Infinity;
    const r = recoveryMass({ ...i, flightEvents: [burned[0]!] });
    expect(r).toMatchObject({ state: 'ok', mass: expect.closeTo(0.33, 10), multiStage: false });
  });

  it('states altitude assumptions and Launch to confirm when no flight exists', () => {
    const i = input();
    Object.assign(i.tree.components[1]!, { separationEvent: 'altitudedescending', separationAltitude: 1234 });
    const r = recoveryMass(i);
    expect(recoveryMassTitle(r).replaceAll(',', '')).toContain('1234 m (4048.6 ft) above the pad (descending)');
    expect(recoveryMassTitle(r)).toContain('Launch to confirm');
    expect(r).toMatchObject({ estimate: true });
  });

  it('ROUND2 formats separation altitude using the preferred distance unit', () => {
    const i = input();
    Object.assign(i.tree.components[1]!, { separationEvent: 'altitudeascending', separationAltitude: 376.1232 });
    const title = recoveryMassTitle(recoveryMass({ ...i, distanceUnit: 'ft' }));
    expect(title.replaceAll(',', '')).toContain('1234 ft (376.1 m) above the pad');
    expect(title).not.toContain('376.1232');
  });

  it.each(['single', 'never'])('ROUND2 keeps flown %s object guidance without a separation hint', (kind) => {
    const i = input();
    if (kind === 'single') i.tree.components.pop();
    else i.tree.components[1]!['separationEvent'] = 'never';
    const r = recoveryMass({ ...i, motors: [i.motors[0]], flightEvents: [burned[1]!] });
    expect(r).toMatchObject({ state: 'ok' });
    expect(r).not.toHaveProperty('note');
    expect(r).not.toHaveProperty('estimate');
    expect(recoveryMassTitle(r)).toContain('not on pad weight');
    expect(recoveryMassTitle(r)).not.toContain('separations');
  });

  it('ROUND2 appends flight evidence to multistage sizing guidance', () => {
    const r = recoveryMass({ ...input(), flightEvents: [...burned,
      { type: 'STAGE_SEPARATION', time: 3, sourceId: 's2' }] });
    const title = recoveryMassTitle(r);
    expect(title).toContain('not on pad weight');
    expect(title).toContain('size those separately');
    expect(title).toContain('Uses the separations and motor burnouts recorded');
    expect(r).not.toHaveProperty('estimate');
  });

  it.each([1, 100000])('matches a real completed flight with altitude trigger %s m', async (altitude) => {
    const tree = twoStage();
    Object.assign(tree.components[1]!, { separationEvent: 'altitudeascending', separationAltitude: altitude });
    tree.components[1]!.children![0]!.children!.push({ type: 'trapezoidfinset', id: 'bf', finCount: 3,
      rootChord: 0.1, tipChord: 0.05, height: 0.05, thickness: 0.003 } as ComponentNode);
    const { rocket, info, sectionMass } = await onKernel(tree, { m1: C6(), m2: C6() }, { m1: 'launch' });
    const { DEFAULT_CONDITIONS, kernelSimOptions } = await import('../components/LaunchPanel.js');
    const { completedRecoveryEvents } = await import('./recoveryMass.js');
    const result = rocket.simulate(kernelSimOptions(DEFAULT_CONDITIONS));
    const flightEvents = completedRecoveryEvents(result);
    expect(flightEvents).toBeDefined();
    expect(flightEvents!.some((e) => e.type === 'STAGE_SEPARATION')).toBe(altitude === 1);
    const r = recoveryMass({ tree, info, sectionMass, flightEvents,
      motors: [['m1', { spec: C6() }], ['m2', { spec: C6() }]] });
    expect(r.state).toBe('ok');
    if (r.state === 'ok') expect(r.mass).toBeCloseTo(result.series.mass.at(-1)!, 8);
  }, 60000);
});

/**
 * R2 — A MOTOR WITH NO BURNOUT BEFORE LANDING, measured against the kernel's
 * own mass series rather than synthetic events. The kernel queues a lit
 * motor's BURNOUT at ignition and keeps running after the ground hit until it
 * fires, so in a completed flight a motor with no BURNOUT at all never lit and
 * flies loaded throughout. A motor that lights late — under the canopy or on
 * the ground — has its BURNOUT recorded only AFTER the landing, and used to be
 * counted burned: lighter than anything that came down.
 */
describe('R2 a motor that does not burn out before landing, against the kernel', () => {
  const NOTE = 'The app counts each retained motor that did not light before landing at its full loaded mass.';
  const fly = async (tree: RocketTree, ignition: Record<string, readonly [IgnitionEvent, number]>) => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { DEFAULT_CONDITIONS, kernelSimOptions } = await import('../components/LaunchPanel.js');
    const { completedRecoveryEvents } = await import('./recoveryMass.js');
    const { buildSimRun } = await import('./simReport.js');
    resetEngine();
    const rocket = OrkRocket.buildTree(engineTree(tree));
    const mountIds = motorMounts(tree).map((m) => m.id!);
    for (const id of mountIds) rocket.setMotorById(id, C6());
    for (const [id, [event, delay]] of Object.entries(ignition)) rocket.setMotorIgnitionById(id, event, delay);
    const info = rocket.staticInfo();
    const result = rocket.simulate(kernelSimOptions(DEFAULT_CONDITIONS));
    const run = buildSimRun({ result, info, motor: C6(), launch: DEFAULT_CONDITIONS, rocketName: 'r2', execMs: 0 });
    const flightEvents = completedRecoveryEvents(result);
    const sectionMass = (id: string): number | null => {
      try { return rocket.componentInfo(id).sectionMass; } catch { return null; }
    };
    const massInput = { tree, info, sectionMass,
      motors: mountIds.map((id) => [id, { spec: C6(), ...(ignition[id] ? { ignition: { event: ignition[id][0], delay: ignition[id][1] } } : {}) }] as const) };
    const preflight = recoveryMass(massInput);
    const r = recoveryMass({ ...massInput, flightEvents });
    /** The kernel's own mass in the sustainer branch at an event's time. */
    const massAt = (type: string): number => {
      const t = result.events.find((e) => e.type === type)!.time;
      const i = result.series.time.findIndex((x) => x >= t - 1e-9);
      return result.series.mass[i]!;
    };
    const at = (type: string, mount?: string) =>
      result.events.find((e) => e.type === type && (!mount || e.motorMountId === mount))?.time;
    return { result, run, flightEvents, preflight, r, massAt, at };
  };
  /** One stage, two C6 mounts, so one motor can light while the other flies the rocket. */
  const twoMounts = (): RocketTree => {
    const t = singleStage();
    t.components[0]!.children![1]!.children!.push({ type: 'innertube', id: 'm2', length: 0.08, outerRadius: 0.0095,
      thickness: 0.0005, motorMount: true, position: { method: 'bottom', offset: 0.01 } } as ComponentNode);
    return t;
  };
  const okMass = (r: RecoveryMass): number => {
    expect(r.state).toBe('ok');
    return r.state === 'ok' ? r.mass : NaN;
  };

  it.each(['burnout', 'ejectioncharge'] as const)('a motor on %s without a lower stage counts loaded before and after launch', async event => {
    // Upper-stage ignition on a single stage: there is no stage below to burn out.
    const { flightEvents, r, preflight, massAt, at } = await fly(twoMounts(), { m2: [event, 0] });
    expect(flightEvents).toBeDefined();
    expect(at('IGNITION', 'm2')).toBeUndefined();
    expect(at('BURNOUT', 'm2')).toBeUndefined();
    expect(okMass(r)).toBeCloseTo(massAt('GROUND_HIT'), 9);
    expect(okMass(preflight)).toBeCloseTo(massAt('GROUND_HIT'), 9);
    expect(r).toMatchObject({ loadedWithoutBurnout: true, note: NOTE });
  }, 30000);

  it('a motor that lights after landing comes down loaded, in Design and in Results', async () => {
    const { result, run, flightEvents, r, preflight, massAt, at } = await fly(twoMounts(), { m2: ['launch', 1000] });
    expect(preflight).toMatchObject({ estimate: true, note: expect.stringContaining('ignition delay happens before landing') });
    expect(okMass(r) - okMass(preflight)).toBeCloseTo(0.012, 8);
    // The kernel still records its burnout — after the ground hit.
    expect(at('BURNOUT', 'm2')).toBeGreaterThan(at('GROUND_HIT')!);
    expect(flightEvents).toBeDefined();
    expect(flightEvents!.some((e) => e.type === 'BURNOUT' && e.motorMountId === 'm2')).toBe(false);
    expect(okMass(r)).toBeCloseTo(massAt('GROUND_HIT'), 9);
    expect(okMass(r)).toBeGreaterThan(result.series.mass.at(-1)! + 0.01); // Not the casing it burned to later.
    expect(r).toMatchObject({ loadedWithoutBurnout: true, note: NOTE });
    expect(run.burnoutMass).toBeCloseTo(massAt('GROUND_HIT'), 9);
  }, 30000);

  it('a motor still burning at touchdown weighs its curve mass at touchdown, as the kernel lands it', async () => {
    const { run, flightEvents, r, massAt, at } = await fly(twoMounts(), { m2: ['launch', 41.5] });
    // The premise, from the kernel: it lit under the canopy and was mid-burn when it landed.
    expect(at('IGNITION', 'm2')).toBeGreaterThan(at('RECOVERY_DEVICE_DEPLOYMENT')!);
    expect(at('IGNITION', 'm2')).toBeLessThan(at('GROUND_HIT')!);
    expect(at('BURNOUT', 'm2')).toBeGreaterThan(at('GROUND_HIT')!);
    const deployed = massAt('RECOVERY_DEVICE_DEPLOYMENT');
    const touchdown = massAt('GROUND_HIT');
    expect(touchdown).toBeLessThan(deployed - 1e-3); // Partly burned on the kernel's own curve.
    expect(touchdown).toBeGreaterThan(deployed - PROPELLANT + 1e-3);
    expect(flightEvents!.find((e) => e.type === 'BURNOUT' && e.motorMountId === 'm2')?.burningAtLandingS)
      .toBeCloseTo(at('GROUND_HIT')! - at('IGNITION', 'm2')!, 9);
    // The curve read and the kernel's own interpolation agree to well under a milligram.
    expect(Math.abs(okMass(r) - touchdown)).toBeLessThan(1e-6);
    expect(run.burnoutMass).toBeCloseTo(touchdown, 9);
    expect(r).toMatchObject({ burningAtLanding: true });
    expect(r).not.toHaveProperty('loadedWithoutBurnout');
    expect(r.state === 'ok' && r.note).toBe('A retained motor still burning at landing is counted at its mass on landing, read from its curve.');
    expect(recoveryMassTitle(r)).not.toContain('gone by apogee');
  }, 30000);

  it('a sustainer that lights after it lands counts loaded in its own group', async () => {
    const t = twoStage();
    t.components[1]!.children![0]!.children!.unshift({
      type: 'trapezoidfinset', id: 'f2', finCount: 3, rootChord: 0.07, tipChord: 0.04,
      sweep: 0.03, height: 0.04, thickness: 0.003, position: { method: 'bottom', offset: 0 },
    } as ComponentNode);
    const { flightEvents, r, preflight, massAt, at } = await fly(t, { m1: ['burnout', 300] });
    expect(preflight).toMatchObject({ estimate: true, note: expect.stringContaining('ignition delay happens before landing') });
    expect(okMass(r) - okMass(preflight)).toBeCloseTo(0.012, 8);
    expect(at('STAGE_SEPARATION')).toBeDefined();
    expect(at('BURNOUT', 'm1')).toBeGreaterThan(at('GROUND_HIT')!);
    expect(flightEvents).toBeDefined();
    expect(okMass(r)).toBeCloseTo(massAt('GROUND_HIT'), 9);
    expect(r).toMatchObject({ multiStage: true, loadedWithoutBurnout: true });
  }, 30000);
});

describe('R2 motor mass at landing from its curve', () => {
  it('reads the C6 curve linearly, loaded before ignition and casing after burnout', () => {
    expect(motorMassAt(C6(), -1)).toBe(0.021);
    expect(motorMassAt(C6(), 0)).toBe(0.021);
    expect(motorMassAt(C6(), 1.5)).toBeCloseTo(0.011, 12);
    expect(motorMassAt(C6(), 2.5)).toBeCloseTo(0.009, 12);
    expect(motorMassAt(C6(), 99)).toBe(0.009);
    expect(motorMassAt({ times: [0, 1], masses: [] }, 0.5)).toBeNull();
  });

  it('subtracts only what had burned by landing on a single object', () => {
    const tree = singleStage;
    const expected = 0.2 + 0.011;
    const flightEvents = [{ type: 'BURNOUT', time: 50, motorMountId: 'm1', burningAtLandingS: 1.5 }];
    const r = recoveryMass({ tree: tree(), info: { mass: 0.221, massEmpty: 0.2 }, sectionMass: () => 0.2,
      motors: [['m1', { spec: C6() }]], flightEvents });
    expect(r).toMatchObject({ state: 'ok', mass: expect.closeTo(expected, 12), burningAtLanding: true });
  });

  it.each(['x', -1, 0, null])('Dec21:S7b-b12 reads malformed elapsed burn %s as burned out', burningAtLandingS => {
    const bad = recoveryMass({ tree: singleStage(), info: { mass: 0.221, massEmpty: 0.2 }, sectionMass: () => 0.2,
      motors: [['m1', { spec: C6() }]],
      flightEvents: [{ type: 'BURNOUT', time: 50, motorMountId: 'm1', burningAtLandingS: burningAtLandingS as never }] });
    expect(bad).toMatchObject({ state: 'ok', mass: expect.closeTo(0.209, 12) });
    expect(bad).not.toHaveProperty('burningAtLanding');
  });

  it('weighs a separated group motor at its landing mass, and only that group says so', () => {
    const r = recoveryMassByStage({ tree: twoStage(), info: { mass: 0.342, massEmpty: 0.3 },
      motors: [['m1', { spec: C6() }], ['m2', { spec: C6() }]],
      sectionMass: (id) => id === 's1' ? 0.2 : 0.1,
      flightEvents: [{ type: 'BURNOUT', time: 2, motorMountId: 'm2' },
        { type: 'STAGE_SEPARATION', time: 3, sourceId: 's2' },
        { type: 'BURNOUT', time: 60, motorMountId: 'm1', burningAtLandingS: 1.5 }] });
    expect(r.state).toBe('ok');
    if (r.state !== 'ok') return;
    expect(r.groups[0]!.mass).toMatchObject({ mass: expect.closeTo(0.2 + 0.011, 12), burningAtLanding: true });
    expect(r.groups[1]!.mass).toMatchObject({ mass: expect.closeTo(0.1 + BURNOUT, 12) });
    expect(r.groups[1]!.mass).not.toHaveProperty('burningAtLanding');
  });
});
