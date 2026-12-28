// @vitest-environment node
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { describe, expect, it } from 'vitest';
import { chargeSource, openingHeight } from './chargeSource.js';
import type { RecoveryByStage } from './recoveryMass.js';

const main = { type: 'parachute', id: 'main', name: 'Main', deployEvent: 'altitude', deployAltitude: 150, packedLength: 0.05,
  position: { method: 'top', offset: 0.1 } } as unknown as ComponentNode;
const at = (sourceId: string, altitude: number | null) => ({ sourceId, altitude }) as never;

describe('RECOVERY-CHARGES-1 where the calculator reads its values', () => {
  it('takes the height from the matching flight, else from the altitude setting, else says why there is none', () => {
    expect(openingHeight(main, undefined)).toEqual({ heightM: 150, source: 'setting' });
    expect(openingHeight(main, { deployments: [at('other', 900), at('main', 148)] })).toEqual({ heightM: 148, source: 'flight' });
    expect(openingHeight(main, { deployments: [at('main', 90), at('main', 148)] })).toEqual({ heightM: 148, source: 'flight' });
    expect(openingHeight(main, { deployments: [], branches: [{ deployments: [at('main', 77)] }] as never })).toEqual({ heightM: 77, source: 'flight' });
    expect(openingHeight(main, { deployments: [at('main', null)] })).toEqual({ heightM: 150, source: 'setting' });
    const set = (deployEvent: string) => ({ ...main, deployEvent });
    expect(openingHeight(set('apogee'), undefined)).toEqual({ heightM: null, source: 'unknown' });
    expect(openingHeight(set('ejection'), { deployments: [at('other', 5)] })).toEqual({ heightM: null, source: 'not-opened' });
    expect(openingHeight(set('never'), undefined)).toEqual({ heightM: null, source: 'never' });
    expect(openingHeight({ type: 'parachute', deployEvent: 'apogee' }, { deployments: [{ altitude: 500 } as never] }).heightM).toBeNull();
  });

  const nose = { type: 'nosecone', id: 'nose', length: 0.3, aftRadius: 0.05, shoulderLength: 0.08, shoulderRadius: 0.048, thickness: 0.002 };
  const tube = (id: string, children: ComponentNode[]) => ({ type: 'bodytube', id, length: 0.6, outerRadius: 0.05, thickness: 0.001, children });
  const plate = { type: 'bulkhead', id: 'plate', length: 0.005, position: { method: 'top', offset: 0.4 } };
  const tree = { name: 'T', components: [
    { type: 'stage', id: 'top', children: [nose, tube('t1', [main, plate as unknown as ComponentNode])] },
    { type: 'stage', id: 'low', children: [tube('t2', [{ ...main, id: 'drogue' }])] },
  ] } as unknown as RocketTree;
  const groups = { state: 'ok', groups: [
    { stageIds: ['top'], stageNames: ['Top'], isSustainer: true, mass: { state: 'ok', mass: 2, multiStage: true } },
    { stageIds: ['low'], stageNames: ['Low'], isSustainer: false, mass: { state: 'ok', mass: 3, multiStage: true } },
  ] } as RecoveryByStage;
  const from = { tree, flightTree: tree, launch: { launchAltitudeM: 1200, temperatureC: 30, pressureHPa: null }, run: undefined,
    recoveryByStage: groups, motorLengthM: () => null, sectionMass: (node: ComponentNode) => node.id === 'nose' ? 0.4 : null };

  it('reads the bay, the air at the pad and the weights of the stage the device brings down', () => {
    const got = chargeSource(main, from as never);
    expect(got).toMatchObject({ siteAltitudeM: 1200, padTemperatureK: 303.15, wholeKg: 2, pushedKg: 0.4, travelM: 0.08,
      opening: { heightM: 150, source: 'setting' }, bay: { back: 'Bulkhead' } });
    expect(got.bay.lengthM).toBeCloseTo(0.4, 6);
    expect(got.bay.boreM).toBeCloseTo(0.098, 6);
    expect(chargeSource(tree.components[1]!.children![0]!.children![0]!, from as never)).toMatchObject({ wholeKg: 3, pushedKg: null, travelM: null });
  });

  it('follows the deployment that the active configuration flies', () => {
    const flown = structuredClone(tree);
    flown.components[0]!.children![1]!.children![0]!['deployAltitude'] = 300;
    expect(chargeSource(main, { ...from, flightTree: flown } as never).opening).toEqual({ heightM: 300, source: 'setting' });
    expect(chargeSource(main, { ...from, run: { deployments: [at('main', 290)] } } as never).opening).toEqual({ heightM: 290, source: 'flight' });
  });

  it('leaves the weights out when they are not known', () => {
    const weighed = structuredClone(tree);
    Object.assign(weighed.components[0]!, { overrideMass: 1, overrideSubcomponentsMass: true });
    expect(chargeSource(main, { ...from, tree: weighed } as never).pushedKg).toBeNull();
    expect(chargeSource(main, { ...from, recoveryByStage: { state: 'no-motor' } } as never).wholeKg).toBeNull();
  });
});
