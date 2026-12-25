import { describe, expect, it } from 'vitest';
import {
  OrkRocket, takeKernelWorkCounters, type ComponentNode, type ComponentPosition, type MotorSpec, type RocketTree,
} from './orkEngine.js';

const HOST_R = 0.05;
const CAN_R = 0.055;
const TAIL_R = 0.04;
const HOST = 1;
const CAN = 0.2;
const SHOULDER = 0.03;
const TAIL = 0.1;
const INSET = 0.1;
const MACHS = [0.3, 0.9, 2];

const fins: ComponentNode = {
  type: 'freeformfinset', finCount: 3, points: [[0, 0], [0.05, 0.08], [0.1, 0.08], [0.15, 0]],
  thickness: 0.003, crossSection: 'rounded',
};
const nose = (aftRadius = HOST_R, length = 0.3): ComponentNode =>
  ({ type: 'nosecone', shape: 'ogive', length, aftRadius, thickness: 0.002 });
const tube = (length: number, outerRadius = HOST_R, children: ComponentNode[] = []): ComponentNode =>
  ({ type: 'bodytube', length, outerRadius, children, thickness: 0.002 });
const transition = (length: number, foreRadius: number, aftRadius: number): ComponentNode =>
  ({ type: 'transition', length, foreRadius, aftRadius, thickness: 0.002, shape: 'conical' });
const pod = (position: ComponentPosition, children: ComponentNode[], radiusMethod = 'free'): ComponentNode =>
  ({ type: 'podset', instanceCount: 1, radiusOffset: 0, radiusMethod, angleOffset: 0, position, children });
const stage = (children: ComponentNode[]): ComponentNode => ({ type: 'stage', children });
const single = (...body: ComponentNode[]): RocketTree => ({ components: [stage([nose(), ...body])] });
const stack = (body: ComponentNode[], boosterRadius: number): RocketTree =>
  ({ components: [stage([nose(), ...body]), stage([tube(0.5, boosterRadius, [fins])])] });

const boatTail = (foreRadius = HOST_R) => transition(TAIL, foreRadius, TAIL_R);
const tailPod = (foreRadius = HOST_R) =>
  pod({ method: 'top', offset: HOST }, [boatTail(foreRadius)]);
const can = (...children: ComponentNode[]) =>
  [transition(SHOULDER, HOST_R, CAN_R), tube(CAN, CAN_R, [fins, ...children])];
const canPod = (offset = 0, ...children: ComponentNode[]) =>
  pod({ method: 'bottom', offset }, can(...children), 'coaxial');
const steppedCan = (inset = 0) => [tube(HOST - CAN - SHOULDER - inset), ...can()];

const pairs = [
  { name: 'A2 single-stage boat-tail pod', pod: single(tube(HOST, HOST_R, [fins, tailPod()])),
    twin: single(tube(HOST, HOST_R, [fins]), boatTail()) },
  { name: 'B1 flush fin-can pod', pod: single(tube(HOST, HOST_R, [canPod()])),
    twin: single(...steppedCan()) },
  { name: 'C1 fin-can pod followed by a boat tail', pod: single(tube(HOST, HOST_R, [canPod()]), boatTail(CAN_R)),
    twin: single(...steppedCan(), boatTail(CAN_R)) },
  { name: 'D1 fin-can pod ending ahead of the host base', pod: single(tube(HOST, HOST_R, [canPod(-INSET)])),
    twin: single(...steppedCan(INSET), tube(INSET)) },
  { name: 'E1 recessed boat-tail pod above a booster', pod: stack([tube(HOST, HOST_R, [tailPod()])], HOST_R),
    twin: stack([tube(HOST)], HOST_R) },
  { name: 'F1 fin-can and recessed boat-tail pods above a booster',
    pod: stack([tube(HOST, HOST_R, [canPod(), tailPod(CAN_R)])], CAN_R),
    twin: stack(steppedCan(), CAN_R) },
  { name: 'Show-off shape with an equal-diameter tube aft of the can',
    pod: single(tube(HOST, HOST_R, [canPod()]), tube(0.3, CAN_R)),
    twin: single(...steppedCan(), tube(0.3, CAN_R)) },
];

type Model = 'classic' | 'kbf' | 'supersonic';
const models: Model[] = ['classic', 'kbf', 'supersonic'];

function sweep(tree: RocketTree, model: Model, mach: number) {
  const rocket = OrkRocket.buildTree(tree);
  try {
    rocket.setRogersModifiedBarrowman(model === 'kbf');
    rocket.setSupersonicAero(model === 'supersonic');
    return rocket.dragSweep({ machMin: mach, machMax: mach, machStep: 1 });
  } finally {
    rocket.release();
  }
}

const subsonicBase = (mach: number) => 0.12 + 0.13 * mach * mach;

describe('in-line pod base exposure', () => {
  it.each(pairs)('$name matches its exposed-area twin in all three models', ({ pod: podded, twin }) => {
    takeKernelWorkCounters();
    for (const model of models) {
      for (const mach of MACHS) {
        const actual = sweep(podded, model, mach).powerOff.base[0]!;
        const expected = sweep(twin, model, mach).powerOff.base[0]!;
        expect(Math.abs(actual - expected), `${model} at Mach ${mach}`).toBeLessThanOrEqual(1e-12);
      }
    }
    expect(takeKernelWorkCounters().inlinePodBaseCovers).toBeGreaterThan(0);
  });

  it.each([
    { name: 'reference rocket', tree: single(tube(HOST, HOST_R, [fins])) },
    { name: 'two-copy pod', tree: single(tube(HOST, HOST_R, [fins, { ...tailPod(), instanceCount: 2 }])) },
    { name: 'parallel stage', tree: single(tube(HOST, HOST_R, [fins, {
      ...tailPod(), type: 'parallelstage', instanceCount: 2, radiusMethod: 'relative',
    }])) },
    { name: 'one-copy relative pod', tree: single(tube(HOST, HOST_R, [fins, { ...tailPod(), radiusMethod: 'relative' }])) },
    { name: 'one-copy free pod with a radial offset', tree: single(tube(HOST, HOST_R, [fins, {
      ...tailPod(), radiusOffset: 0.1,
    }])) },
  ])('skips the geometric rule for a $name', ({ tree }) => {
    takeKernelWorkCounters();
    sweep(tree, 'kbf', 0.3);
    expect(takeKernelWorkCounters().inlinePodBaseCovers).toBe(0);
  });

  it('charges one base when an equal-radius phantom tube ends with its host', () => {
    const phantom = pod({ method: 'top', offset: HOST }, [tube(0)], 'coaxial');
    const mach = 0.3;
    const tree = single(tube(HOST, HOST_R, [phantom]));
    const drag = sweep(tree, 'classic', mach);
    expect(Math.abs(drag.powerOff.base[0]! - subsonicBase(mach))).toBeLessThanOrEqual(1e-12);
  });

  it('credits the zero-length transition that owns the stage base', () => {
    const diskRadius = 0.06;
    const nozzleExitDiameter = 0.04;
    const mach = 0.3;
    const disk = pod({ method: 'top', offset: HOST }, [transition(0, diskRadius, 0.03)], 'coaxial');
    const tree = { components: [
      { ...stage([nose(), tube(HOST, HOST_R, [disk])]), nozzleExitDiameter },
    ] };
    const drag = sweep(tree, 'kbf', mach);
    const base = subsonicBase(mach);
    const expectedCredit = base * (nozzleExitDiameter / 2 / diskRadius) ** 2;
    expect(Math.abs(drag.powerOff.base[0]! - base)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(drag.powerOff.base[0]! - drag.powerOn.base[0]! - expectedCredit))
      .toBeLessThanOrEqual(1e-12);
  });

  it('keeps nozzle credit on the motor pod within each parallel-stage instance', () => {
    const mach = 0.3;
    const podRadius = 0.015;
    const mount: ComponentNode = { type: 'innertube', length: 0.07, outerRadius: 0.0095,
      thickness: 0.0005, motorMount: true };
    const motorPod = pod({ method: 'top', offset: 0.5 }, [tube(0.1, podRadius, [mount])], 'coaxial');
    const booster: ComponentNode = {
      type: 'parallelstage', instanceCount: 2, radiusMethod: 'relative', radiusOffset: 0,
      position: { method: 'bottom', offset: 0 }, nozzleExitDiameter: 0.04,
      children: [{ ...tube(0.5, 0.025, [motorPod]), overrideCD: 0 }],
    };
    takeKernelWorkCounters();
    const drag = sweep(single(tube(HOST, HOST_R, [booster])), 'kbf', mach);
    const expectedCredit = 2 * subsonicBase(mach) * (podRadius / HOST_R) ** 2;
    expect(takeKernelWorkCounters().inlinePodBaseCovers).toBe(0);
    expect(Math.abs(drag.powerOff.base[0]! - drag.powerOn.base[0]! - expectedCredit))
      .toBeLessThanOrEqual(1e-12);
  });

  it('applies the Kbf nozzle exit once at the exposed aftmost base', () => {
    const nozzleExitDiameter = 0.06;
    const mount: ComponentNode = { type: 'innertube', length: 0.07, outerRadius: 0.0095,
      thickness: 0.0005, motorMount: true };
    const cases = [
      // The overridden host cannot take the credit. The pod's tail is the aft base.
      { tree: single({ ...tube(HOST, HOST_R, [fins, tailPod()]), overrideCD: 0 }), referenceRadius: HOST_R },
      // The mount is in an in-line can ahead of the host's end. Its small
      // annular base cannot supply the full credit if treated as a pod-only loadout.
      { tree: single(tube(HOST, HOST_R, [canPod(-INSET, mount)])), referenceRadius: CAN_R },
    ];
    for (const { tree, referenceRadius } of cases) {
      tree.components[0]!['nozzleExitDiameter'] = nozzleExitDiameter;
      const drag = sweep(tree, 'kbf', 0.3);
      const oneCredit = subsonicBase(0.3) * (nozzleExitDiameter / 2 / referenceRadius) ** 2;
      expect(Math.abs(drag.powerOff.base[0]! - drag.powerOn.base[0]! - oneCredit)).toBeLessThanOrEqual(1e-12);
    }
  });
});

const FLIGHT_R = 0.012;
const FLIGHT_TAIL_R = 0.010;
const motor: MotorSpec = {
  designation: 'C6', diameter: 0.018, length: 0.07, cgX: 0.035, ejectionDelay: 5,
  times: [0, 0.1, 0.3, 0.5, 1, 1.5, 1.85, 2],
  thrusts: [0, 12, 6, 5.1, 4.9, 4.8, 4.5, 0],
  masses: [0.024, 0.0231, 0.0215, 0.0202, 0.0174, 0.0147, 0.0133, 0.0132],
};

it('exposes the recessed tail only after stage separation in flight', () => {
  const flightFins: ComponentNode = {
    type: 'trapezoidfinset', finCount: 3, rootChord: 0.05, tipChord: 0.03, sweep: 0.02,
    height: 0.025, thickness: 0.003, crossSection: 'airfoil',
  };
  const flightTube = (length: number, id: string, attachments: ComponentNode[] = []): ComponentNode => ({
    ...tube(length, FLIGHT_R, [flightFins, {
      type: 'innertube', id, length: 0.07, outerRadius: 0.0095, thickness: 0.0005,
      motorMount: true, position: { method: 'bottom', offset: 0 },
    }, ...attachments]), thickness: 0.0003, density: 950,
  });
  const rocket = OrkRocket.buildTree({ components: [
    stage([nose(FLIGHT_R, 0.07), flightTube(0.3, 'sustainer-mount', [
      pod({ method: 'top', offset: 0.3 }, [{ ...transition(0.035, FLIGHT_R, FLIGHT_TAIL_R), thickness: 0.0003 }]),
    ])]),
    { ...stage([flightTube(0.12, 'booster-mount')]), separationEvent: 'burnout' },
  ] });
  try {
    rocket.setMotorById('sustainer-mount', motor);
    rocket.setMotorById('booster-mount', { ...motor, ejectionDelay: 0 });
    rocket.setMotorIgnitionById('sustainer-mount', 'burnout', 0.5);
    const { events, series } = rocket.simulate({ launchRodLength: 1, series: 'full', randomSeed: 7 });
    const separation = events.find(e => e.type === 'STAGE_SEPARATION');
    const ignition = events.find(e => e.type === 'IGNITION' && e.motorMountId === 'sustainer-mount');
    expect(separation).toBeDefined();
    expect(ignition).toBeDefined();
    const cdb = series['Cdb']!;
    const powered = series.time.findIndex((t, i) => t > 0.5 && t < separation!.time - 0.1
      && series.thrust[i]! > 0 && Number.isFinite(cdb[i]));
    const coast = series.time.findIndex((t, i) => t > separation!.time + 0.05 && t < ignition!.time - 0.05
      && series.thrust[i] === 0 && Number.isFinite(cdb[i]));
    expect(powered).toBeGreaterThanOrEqual(0);
    expect(coast).toBeGreaterThanOrEqual(0);
    expect(series.mach[powered]).toBeLessThan(1);
    expect(series.mach[coast]).toBeLessThan(1);
    expect(Math.abs(cdb[powered]! - subsonicBase(series.mach[powered]!))).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(cdb[coast]! - subsonicBase(series.mach[coast]!) * (FLIGHT_TAIL_R / FLIGHT_R) ** 2))
      .toBeLessThanOrEqual(1e-12);
  } finally {
    rocket.release();
  }
});

// KL2-1 (docs/AUDIT.md): when a recovery device opens before apogee, the kernel
// flies a copy of the rocket to find the best delay. The copy keeps the original's
// modification IDs, so it used the original's in-line pod index and its base
// got no nozzle credit.
it('finds the same best delay for an in-line boat-tail pod and its plain twin', () => {
  const flightFins: ComponentNode = {
    type: 'trapezoidfinset', finCount: 3, rootChord: 0.05, tipChord: 0.03, sweep: 0.02,
    height: 0.025, thickness: 0.003, crossSection: 'airfoil',
  };
  const tail = (): ComponentNode => ({ ...transition(0.035, FLIGHT_R, FLIGHT_TAIL_R), thickness: 0.0003 });
  const body = (deploy: Partial<ComponentNode>, attachments: ComponentNode[] = []): ComponentNode => ({
    ...tube(0.3, FLIGHT_R, [flightFins,
      { type: 'innertube', id: 'mount', length: 0.07, outerRadius: 0.0095, thickness: 0.0005,
        motorMount: true, position: { method: 'bottom', offset: 0 } },
      { type: 'parachute', diameter: 0.3, cd: 0.8, ...deploy },
      ...attachments]),
    thickness: 0.0003, density: 950,
  });
  const bestDelay = (parts: ComponentNode[], ejectionDelay: number) => {
    const rocket = OrkRocket.buildTree({ components: [
      { ...stage([nose(FLIGHT_R, 0.07), ...parts]), nozzleExitDiameter: 0.016 },
    ] });
    try {
      rocket.setRogersModifiedBarrowman(true);
      rocket.setMotorById('mount', { ...motor, ejectionDelay });
      return rocket.simulate({ launchRodLength: 1, randomSeed: 7 }).summary.optimumDelay!;
    } finally {
      rocket.release();
    }
  };
  const ejection = { deployEvent: 'ejection', deployDelay: 0 };
  // Late charge: no copy is flown. Early charge, or an early timer from launch: it is.
  for (const { name, delay, deploy } of [
    { name: 'charge after 30 s', delay: 30, deploy: ejection },
    { name: 'charge after 1 s', delay: 1, deploy: ejection },
    { name: 'plugged motor, chute 4 s after launch', delay: Infinity, deploy: { deployEvent: 'launch', deployDelay: 4 } },
  ]) {
    const expected = bestDelay([body(deploy), tail()], delay);
    expect(expected).toBeGreaterThan(1);
    const podded = [body(deploy, [pod({ method: 'top', offset: 0.3 }, [tail()])])];
    expect(Math.abs(bestDelay(podded, delay) - expected), name).toBeLessThan(1e-6);
  }
}, 30_000); // six flights: 1 to 2 s here, over 5 s on a loaded CI runner
