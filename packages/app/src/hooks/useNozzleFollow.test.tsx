// @vitest-environment happy-dom
import { act, useMemo, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import type { MountMotor } from '../model/design.js';
import { withFlownNozzles } from '../services/flownNozzles.js';
import { stageMotors, type StageMotors } from '../services/nozzleFollow.js';
import { applyStageNozzles, motorMounts } from '../tree/treeModel.js';
import { useNozzleFollow, type NozzleCleared, type NozzleLookup } from './useNozzleFollow.js';
import { HISTORY_COALESCE_MS, useTreeHistory, type TreeHistory } from './useTreeHistory.js';
import { addExMotors, deleteExMotor, exToMotorSpec, parseEng, parseRse } from '../services/exMotors.js';
import { nozzleForMountedEx, nozzleForMotorId } from '../services/nozzleDb.js';
import { flightDesignFingerprint } from '../services/designFingerprint.js';

/**
 * The nozzle-follow rule as App runs it (Eric, 2026-09-13): the stage's exit
 * diameter follows the MOTOR, so a loadout change replaces it with the new
 * motors' published figure or clears it — and a stage seen for the first time
 * (an open, a session restored at load) is seeded and left alone. Moved out
 * of App.tsx in the 2026-09-22 audit; the pure decision is
 * nozzleFollow.test.ts's, this is the bookkeeping around it that no test could
 * reach.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tree = (nozzle?: number): RocketTree => ({
  name: 'r',
  components: [{ type: 'stage', id: 's1', name: 'Sustainer',
    ...(nozzle !== undefined ? { nozzleExitDiameter: nozzle } : {}) } as ComponentNode],
});

const loadout = (...motorIds: string[]): StageMotors[] => [{
  stageId: 's1', stageName: 'Sustainer',
  motors: motorIds.map((motorId, i) => ({ mountId: `m${i}`, motorId, count: 1, label: `${motorId}-label` })),
}];

/** Published exits by motor id; anything else has none. */
const PUBLISHED: Record<string, number> = { J1: 0.012, K1: 0.016 };
const lookup: NozzleLookup = async (id) => (id && PUBLISHED[id] ? { exitDiameterM: PUBLISHED[id]! } : null);

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

/** The hook under a harness whose tree lives in a plain ref, like App's mirror. */
function harness(initial: RocketTree, look: NozzleLookup = lookup) {
  const treeRef = { current: initial };
  const writes: RocketTree[] = [];
  const writeTree = (t: RocketTree) => { treeRef.current = t; writes.push(t); };
  const out = {
    cleared: {} as Record<string, NozzleCleared>,
    pending: false,
    seed: (() => {}) as (s: readonly StageMotors[]) => void,
    recordManualExit: (() => {}) as (stageId: string, next: RocketTree) => void,
  };
  function Probe({ l }: { l: StageMotors[] }) {
    const nf = useNozzleFollow({ loadout: l, treeRef, writeTree, lookup: look });
    out.cleared = nf.cleared;
    out.pending = nf.pending;
    out.seed = nf.seed;
    out.recordManualExit = nf.recordManualExit;
    return null;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const show = async (l: StageMotors[]) => {
    await act(async () => { root!.render(<Probe l={l} />); });
  };
  return { treeRef, writes, out, show };
}

const exitOf = (t: RocketTree) => t.components[0]!['nozzleExitDiameter'];

it('J23N r6 forgets a cleared caution when an unchanged EX loadout gains an automatic exit', async () => {
  localStorage.clear();
  const ex = parseEng('G100 38 150 P 0.1 0.2 Home\n0 0\n0.5 200\n1 0')[0]!;
  addExMotors([ex]);
  const h = harness(tree(0.012), nozzleForMotorId);
  await h.show(loadout('C6-5'));
  await h.show(loadout(ex.motorId));
  expect(exitOf(h.treeRef.current)).toBeUndefined();
  expect(h.out.cleared.s1?.previousM).toBe(0.012);
  const writes = h.writes.length;
  await act(async () => { addExMotors([{ ...ex, exitDiameterM: 0.009 }]); });
  expect(h.out.cleared).toEqual({});
  expect(h.out.pending).toBe(false);
  expect(h.writes).toHaveLength(writes);
  expect(exitOf(h.treeRef.current)).toBeUndefined();
  // Removing the library figure alone must not create another cleared note.
  await act(async () => { addExMotors([ex]); });
  expect(h.out.cleared).toEqual({});
  expect(h.writes).toHaveLength(writes);
});

it.each([0.008, undefined])('J23N r5 App lookup keeps typed 12 mm across library-only reimport from %s', async exitDiameterM => {
  localStorage.clear();
  const ex = { ...parseEng('G100 38 150 P 0.1 0.2 Home\n0 0\n0.5 200\n1 0')[0]!, exitDiameterM };
  addExMotors([ex]);
  const motors: MountMotor[] = [{ spec: exToMotorSpec(ex, 5), label: 'EX', meta: { label: 'EX', exMotorId: ex.motorId }, ignition: { event: 'launch', delay: 0 } }];
  // Keep the loaded motor's own nozzle while the library is edited.
  const look: NozzleLookup = id => id?.startsWith('ex:')
    ? Promise.resolve(nozzleForMountedEx(id, motors[0]?.spec)) : nozzleForMotorId(id);
  const h = harness(tree(0.012), look);
  await h.show(loadout(ex.motorId));
  await act(async () => { addExMotors([{ ...ex, exitDiameterM: 0.018 }]); });
  expect(exitOf(h.treeRef.current)).toBe(0.012);
  expect(h.writes).toHaveLength(0);
  expect(h.out.cleared).toEqual({});
  expect(h.out.pending).toBe(false);
  const four = loadout(ex.motorId); four[0]!.motors[0]!.count = 4;
  await h.show(four);
  expect(exitOf(h.treeRef.current)).toBeUndefined();
  expect(h.out.cleared).toEqual(exitDiameterM === undefined
    ? { s1: { previousLabel: `${ex.motorId}-label`, previousM: 0.012 } } : {});
});

it('J4 S7e-b1 caches a first-sight EX exit for deletion followed by clustering', async () => {
  localStorage.clear();
  const ex = { ...parseEng('G100 38 150 P 0.1 0.2 Home\n0 0\n0.5 200\n1 0')[0]!, exitDiameterM: 0.015 };
  addExMotors([ex]);
  const h = harness(tree(0.019), nozzleForMotorId);
  await h.show(loadout(ex.motorId));
  expect(h.writes).toHaveLength(0);
  await act(async () => { deleteExMotor(ex.motorId); });
  const four = loadout(ex.motorId); four[0]!.motors[0]!.count = 4;
  await h.show(four);
  expect(exitOf(h.treeRef.current)).toBeUndefined();
  expect(h.out.cleared).toEqual({});
});

it('J4 S7e-g1 prunes cleared cautions on seed, manual entry and stage removal', async () => {
  const h = harness(tree(0.012));
  await h.show(loadout('J1'));
  await h.show(loadout('unknown'));
  expect(h.out.cleared.s1).toBeDefined();
  await act(async () => { h.out.seed(loadout('unknown')); });
  expect(h.out.cleared.s1).toBeUndefined();
  await h.show(loadout('J1'));
  await h.show(loadout('unknown'));
  h.treeRef.current = tree(0.024);
  await h.show(loadout('unknown'));
  h.treeRef.current = tree();
  await h.show(loadout('unknown'));
  expect(h.out.cleared.s1).toBeUndefined();
  await h.show(loadout('J1'));
  h.treeRef.current = tree(0.024);
  await h.show(loadout('unknown'));
  expect(h.out.cleared.s1).toBeDefined();
  await h.show([]);
  expect(h.out.cleared.s1).toBeUndefined();
});

it('J4 S7e-g2 names all mounts and cluster counts in a cleared equivalent exit', async () => {
  const h = harness(tree(0.03));
  const loaded = loadout('J1', 'K1'); loaded[0]!.motors[0]!.count = 4;
  await h.show(loaded);
  await h.show(loadout('unknown'));
  expect(h.out.cleared.s1?.previousLabel).toBe('4 × J1-label + K1-label');
});

it.each(['constructor', 'toString', '__proto__'])('has no inherited cleared-nozzle caution for %s', async id => {
  const t = tree();
  t.components[0]!.id = id;
  const h = harness(t);
  const l = loadout().map(s => ({ ...s, stageId: id }));
  await h.show(l);
  expect(h.out.cleared[id]).toBeUndefined();
  h.treeRef.current = applyStageNozzles(h.treeRef.current, { [id]: 0.012 });
  await h.show(loadout('J1').map(s => ({ ...s, stageId: id })));
  await h.show(loadout('unknown').map(s => ({ ...s, stageId: id })));
  expect(Object.hasOwn(h.out.cleared, id)).toBe(true);
  for (const other of ['constructor', 'toString', '__proto__'].filter(key => key !== id)) {
    expect(h.out.cleared[other]).toBeUndefined();
  }
});

it('keeps a prototype-key stage update as an own nozzle entry', async () => {
  const t = tree(0.012);
  t.components[0]!.id = '__proto__';
  const h = harness(t);
  const first = loadout('J1').map(s => ({ ...s, stageId: '__proto__' }));
  const second = loadout('K1').map(s => ({ ...s, stageId: '__proto__' }));
  await h.show(first);
  await h.show(second);
  expect(exitOf(h.treeRef.current)).toBeUndefined();
});

describe('useNozzleFollow', () => {
  it.each(['__proto__', 'constructor', 'toString'])('follows a motor change on stage id %s', async stageId => {
    const initial = tree(0.012); initial.components[0]!.id = stageId;
    const h = harness(initial);
    const set = (id: string) => loadout(id).map(stage => ({ ...stage, stageId }));
    await h.show(set('J1'));
    await h.show(set('K1'));
    expect(exitOf(h.treeRef.current)).toBeUndefined();
  });

  it.each(['constructor', 'toString', '__proto__'])('follows and clears published exits for stage %s', async id => {
    const initial = tree(0.012);
    initial.components[0]!.id = id;
    const h = harness(initial);
    const stages = (motorId: string) => loadout(motorId).map(s => ({ ...s, stageId: id }));
    await h.show(stages('J1'));
    await h.show(stages('K1'));
    expect(exitOf(h.treeRef.current)).toBeUndefined();
    h.treeRef.current = applyStageNozzles(h.treeRef.current, { [id]: 0.016 });
    await h.show(stages('unknown'));
    expect(exitOf(h.treeRef.current)).toBeUndefined();
    expect(Object.hasOwn(h.out.cleared, id)).toBe(true);
    expect(h.out.cleared[id]).toEqual({ previousLabel: 'K1-label', previousM: 0.016 });
  });
  it('S3c-2 refreshes the cached exit when seeding an inactive re-import before deletion and clustering', async () => {
    const ex = { ...parseEng('G100 38 150 P 0.1 0.2 Home\n0 0\n0.5 200\n1 0')[0]!, exitDiameterM: 0.015 };
    addExMotors([ex]);
    const h = harness(tree(0.015), nozzleForMotorId);
    await h.show(loadout(ex.motorId));
    await act(async () => { addExMotors([{ ...ex, exitDiameterM: 0.018 }]); });
    expect(exitOf(h.treeRef.current)).toBe(0.015);
    await h.show(loadout());
    await act(async () => { addExMotors([{ ...ex, exitDiameterM: 0.020 }]); });

    h.out.seed(loadout(ex.motorId));
    h.treeRef.current = tree(0.025); // The configuration's own figure must survive seeding.
    const writesBeforeSeed = h.writes.length;
    await h.show(loadout(ex.motorId));
    await act(async () => { deleteExMotor(ex.motorId); });
    expect(exitOf(h.treeRef.current)).toBe(0.025);
    expect(h.writes).toHaveLength(writesBeforeSeed);
    expect(h.out.pending).toBe(false);

    const four = loadout(ex.motorId);
    four[0]!.motors[0]!.count = 4;
    await h.show(four);
    expect(exitOf(h.treeRef.current)).toBeUndefined();
    expect(h.out.pending).toBe(false);
    expect(h.out.cleared).toEqual({});
  });

  it('S3c-2 keeps the mounted nozzle after library deletion, then keeps typed data across a corrected re-import', async () => {
    const ex = { ...parseEng('G100 38 150 P 0.1 0.2 Home\n0 0\n0.5 200\n1 0')[0]!, exitDiameterM: 0.015 };
    addExMotors([ex]);
    const h = harness(tree(0.015), nozzleForMotorId);
    await h.show(loadout(ex.motorId));
    await act(async () => { deleteExMotor(ex.motorId); });
    await h.show(loadout(ex.motorId)); // An unrelated render must not clear it either.
    expect(exitOf(h.treeRef.current)).toBe(0.015);
    expect(h.writes).toHaveLength(0);
    expect(h.out.pending).toBe(false);
    expect(h.out.cleared).toEqual({});
    await act(async () => { addExMotors([{ ...ex, exitDiameterM: 0.018 }]); });
    expect(exitOf(h.treeRef.current)).toBe(0.015);
    await act(async () => { deleteExMotor(ex.motorId); });
    expect(exitOf(h.treeRef.current)).toBe(0.015);
    await act(async () => { addExMotors([{ ...ex, exitDiameterM: undefined }]); });
    expect(exitOf(h.treeRef.current)).toBe(0.015);
    expect(h.out.pending).toBe(false);
  });

  it('S3c-2 ignores a superseded lookup when two same-id re-imports overlap', async () => {
    const ex = { ...parseEng('G100 38 150 P 0.1 0.2 Home\n0 0\n0.5 200\n1 0')[0]!, exitDiameterM: 0.015 };
    addExMotors([ex]);
    const releases: (() => void)[] = [];
    const delayed: NozzleLookup = async id => {
      const answer = await nozzleForMotorId(id);
      await new Promise<void>(resolve => { releases.push(resolve); });
      return answer;
    };
    const h = harness(tree(0.015), delayed);
    await h.show(loadout(ex.motorId));
    await act(async () => { addExMotors([{ ...ex, exitDiameterM: 0.018 }]); });
    await act(async () => { addExMotors([{ ...ex, exitDiameterM: 0.02 }]); });
    await act(async () => { releases[0]!(); });
    expect(exitOf(h.treeRef.current)).toBe(0.015);
    expect(h.out.pending).toBe(true);
    await act(async () => { releases[1]!(); });
    expect(exitOf(h.treeRef.current)).toBe(0.015);
    expect(h.out.pending).toBe(false);
  });

  it.each([0.015, 0])('S3c-2 preserves typed and OFF values across a same-id re-import from %s m', async initial => {
    const ex = parseRse('<engine-database><engine code="G100" mfg="Home" dia="38" len="150" initWt="200" propWt="100" exitDia="15"><data><eng-data t="0" f="0"/><eng-data t="0.5" f="200"/><eng-data t="1" f="0"/></data></engine></engine-database>')[0]!;
    addExMotors([ex]);
    const h = harness(tree(initial), nozzleForMotorId);
    await h.show(loadout(ex.motorId));
    expect(h.writes).toHaveLength(0);
    await act(async () => { addExMotors([{ ...ex, exitDiameterM: 0.018 }]); });
    expect(exitOf(h.treeRef.current)).toBe(initial);
    expect(h.out.pending).toBe(false);
    await act(async () => { addExMotors([{ ...ex, exitDiameterM: undefined }]); });
    expect(exitOf(h.treeRef.current)).toBe(initial);
  });

  it('keeps the current nozzle decision pending across edits and superseded lookups', async () => {
    const releases = new Map<string, () => void>();
    const slow: NozzleLookup = async (id) => {
      await new Promise<void>((r) => releases.set(id!, r));
      return lookup(id);
    };
    const h = harness(tree(0.012), slow);
    await h.show(loadout('J1'));
    expect(h.out.pending).toBe(false);
    await h.show(loadout('K1'));
    expect(h.out.pending).toBe(true);
    await h.show(loadout('K1'));
    expect(h.out.pending).toBe(true);
    await h.show(loadout('X9'));
    await act(async () => { releases.get('K1')!(); });
    expect(h.out.pending).toBe(true);
    await act(async () => { releases.get('X9')!(); });
    expect(h.out.pending).toBe(false);
    expect(exitOf(h.treeRef.current)).toBeUndefined();
  });

  it('keeps the typed exit when ignition alone changes and clears it when an unlit motor is replaced', async () => {
    const h = harness(tree(0.024));
    const both = loadout('J1', 'K1')[0]!;
    const never = { ...both, motors: [both.motors[0]!], unlitMotors: [both.motors[1]!] };
    await h.show([both]);
    await h.show([never]);
    expect(h.out.pending).toBe(false);
    expect(exitOf(h.treeRef.current)).toBe(0.024);
    await h.show([{ ...never, unlitMotors: [{ ...both.motors[1]!, motorId: 'X9' }] }]);
    expect(exitOf(h.treeRef.current)).toBeUndefined();
  });

  it('S13a-14-1 clears the typed exit when the last Never motor is unloaded', async () => {
    const h = harness(tree(0.024));
    const both = loadout('J1', 'K1')[0]!;
    const firing = { ...both, motors: [both.motors[0]!] };
    await h.show([{ ...firing, unlitMotors: [both.motors[1]!] }]);
    expect(exitOf(h.treeRef.current)).toBe(0.024);
    await h.show([firing]);
    expect(exitOf(h.treeRef.current)).toBeUndefined();
    expect(h.out.pending).toBe(false);
  });

  it.each([0.012, 0.018])('keeps a positive exit committed for the new motor during a pending lookup (%s m)', async measured => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const h = harness(tree(0.012), async id => { await gate; return lookup(id); });
    await h.show(loadout('J1'));
    await h.show(loadout('K1'));
    expect(h.out.pending).toBe(true);
    const next = tree(measured);
    await act(async () => {
      h.treeRef.current = next;
      h.out.recordManualExit('s1', next);
      release();
    });
    expect(exitOf(h.treeRef.current)).toBe(measured);
    expect(h.out.cleared).toEqual({});
    expect(h.out.pending).toBe(false);
  });

  it('uses the previous-motor fallback when a restored cluster has a blank label', async () => {
    const h = harness(tree(0.012));
    const old = loadout('J1')[0]!;
    await h.show([{ ...old, motors: [{ ...old.motors[0]!, label: ' ', count: 4 }] }]);
    await h.show(loadout('X9'));
    expect(h.out.cleared.s1).toEqual({ previousLabel: 'the previous motor', previousM: 0.012 });
  });

  it('preserves explicit OFF across swaps, unloads and a pending lookup', async () => {
    const h = harness(tree(0));
    await h.show(loadout('J1'));
    await h.show(loadout('K1'));
    await h.show(loadout());
    expect(exitOf(h.treeRef.current)).toBe(0);
    expect(h.writes).toEqual([]);

    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    // Reuse this harness; a late lookup must consult the current tree's OFF.
    const slow: NozzleLookup = async (id) => { await gate; return lookup(id); };
    act(() => root!.unmount());
    host?.remove();
    const pending = harness(tree(0.012), slow);
    await pending.show(loadout('J1'));
    await pending.show(loadout('K1'));
    pending.treeRef.current = tree(0);
    await act(async () => { release(); await gate; });
    expect(exitOf(pending.treeRef.current)).toBe(0);
    expect(pending.writes).toEqual([]);
  });

  it('follows a parallel loadout per instance and respects configuration seeding', async () => {
    const nested = (d: number): RocketTree => ({ name: 'r', components: [{ type: 'stage', children: [
      { type: 'parallelstage', id: 's1', nozzleExitDiameter: d, instanceCount: 3 },
    ] }] });
    const h = harness(nested(0.03));
    await h.show(loadout('J1'));
    expect(h.writes).toHaveLength(0);
    const four = loadout('K1'); four[0]!.motors[0]!.count = 4;
    await h.show(four);
    expect(h.treeRef.current.components[0]!.children![0]!['nozzleExitDiameter']).toBeUndefined();
    h.out.seed(loadout('J1'));
    h.treeRef.current = nested(0);
    await h.show(loadout('J1'));
    expect(h.treeRef.current.components[0]!.children![0]!['nozzleExitDiameter']).toBe(0);
    await h.show(loadout());
    expect(h.treeRef.current.components[0]!.children![0]!['nozzleExitDiameter']).toBe(0);
  });
  it('seeds a stage it has not seen — an opened file keeps its own nozzle', async () => {
    const h = harness(tree(0.02));
    await h.show(loadout('J1'));
    expect(h.writes).toHaveLength(0);
    expect(exitOf(h.treeRef.current)).toBe(0.02);
  });

  it('clears the previous typed exit to automatic when the loadout changes', async () => {
    const h = harness(tree(0.012));
    await h.show(loadout('J1'));
    await h.show(loadout('K1'));
    expect(exitOf(h.treeRef.current)).toBeUndefined();
  });

  it('clears a nozzle that belonged to the previous motor, and says whose it was', async () => {
    const h = harness(tree(0.012));
    await h.show(loadout('J1'));
    await h.show(loadout('X9'));
    expect(exitOf(h.treeRef.current)).toBeUndefined();
    expect(h.out.cleared['s1']).toEqual({ previousLabel: 'J1-label', previousM: 0.012 });
  });

  /**
   * A LOOK-UP THAT FAILS (audit 2026-09-30). nozzles.json is a lazy chunk:
   * offline before the service worker cached it, or in a tab older than the
   * deploy that replaced it, its import rejects. The record of what was seen
   * already held K1, so the rejection dropped the decision with nothing left to
   * make it again, and K1 flew J1's 12 mm with no note — until the motors
   * changed once more. A figure that cannot be loaded is not known, and an
   * unknown figure is what the rule clears, saying whose the number was.
   */
  it('clears the previous motor’s exit when the new motor’s figure cannot be loaded', async () => {
    const offline: NozzleLookup = async () => {
      throw new TypeError('Failed to fetch dynamically imported module: https://example.test/assets/nozzles-x.js');
    };
    const h = harness(tree(0.012), offline);
    await h.show(loadout('J1'));
    await h.show(loadout('K1'));
    expect(exitOf(h.treeRef.current)).toBeUndefined();
    expect(h.out.cleared['s1']).toEqual({ previousLabel: 'J1-label', previousM: 0.012 });
  });

  it('does nothing when the loadout did not change', async () => {
    const h = harness(tree(0.03));
    await h.show(loadout('J1'));
    await h.show(loadout('J1'));
    expect(h.writes).toHaveLength(0);
  });

  /**
   * A typed exit covers every INSTALLED motor, lit or not (W2A S7e-5): turning
   * the same installed motor from Never to a firing event is not a motor
   * change, so the typed exit stays; replacing the unlit motor is one.
   */
  const unlitOnly = (motorId: string): StageMotors[] => [{
    stageId: 's1', stageName: 'Sustainer', motors: [],
    unlitMotors: [{ mountId: 'm0', motorId, count: 1, label: `${motorId}-label` }],
  }];
  it('keeps a typed exit when the same installed motor goes from Never to firing', async () => {
    const h = harness(tree(0.02));
    await h.show(unlitOnly('X9'));
    await h.show(loadout('X9'));
    expect(exitOf(h.treeRef.current)).toBe(0.02);
    expect(h.out.cleared['s1']).toBeUndefined();
    expect(h.out.pending).toBe(false);
  });
  it('clears a typed exit when the installed Never motor is replaced', async () => {
    const h = harness(tree(0.02));
    await h.show(unlitOnly('X9'));
    await h.show(unlitOnly('X8'));
    expect(exitOf(h.treeRef.current)).toBeUndefined();
    expect(h.out.cleared['s1']).toEqual({ previousLabel: 'X9-label', previousM: 0.02 });
  });

  /**
   * THE RACE THE 2026-09-22 HANDOFF LEFT UNVERIFIED — real. The record of what
   * was seen is written BEFORE the await (so a second render cannot act on the
   * same change twice), and the old effect dropped its pending decision
   * whenever it re-ran. It re-runs on ANY new loadout array, and the loadout is
   * recomputed from `tree` — so a rename, a keystroke in any field or a motor
   * change on another stage, landing while the first lookup was still loading
   * (the lazy 354 kB nozzles.json chunk on a first visit), re-ran it with
   * nothing left to act on: the new motor flew the PREVIOUS motor's exit, which
   * is the exact outcome the rule exists to prevent.
   */
  it('still acts on a motor change when an unrelated edit lands while its lookup is loading', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const slow: NozzleLookup = async (id) => { await gate; return lookup(id); };
    const h = harness(tree(0.012), slow);
    await h.show(loadout('J1'));
    await h.show(loadout('K1'));         // the motor change: the lookup is now pending
    h.treeRef.current = { ...h.treeRef.current, name: 'renamed' };
    await h.show(loadout('K1'));         // an unrelated edit: same loadout, new array
    await act(async () => { release(); await gate; });
    expect(exitOf(h.treeRef.current)).toBeUndefined();
    expect(h.treeRef.current.name).toBe('renamed');
  });

  it('leaves a stale decision to the newer loadout when the motors change twice mid-lookup', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const slow: NozzleLookup = async (id) => { await gate; return lookup(id); };
    const h = harness(tree(0.012), slow);
    await h.show(loadout('J1'));
    await h.show(loadout('K1'));
    await h.show(loadout('X9'));         // no published exit: this one decides
    await act(async () => { release(); await gate; });
    expect(exitOf(h.treeRef.current)).toBeUndefined();
    // Written once, by the newest loadout's decision - K1's never lands.
    expect(h.writes.map(exitOf)).toEqual([undefined]);
  });

  /**
   * WHAT THE NOZZLE IN THE TREE WAS DECIDED FOR (audit 2026-09-30). The
   * decision read "the motors before" off the record of what was SEEN, which,
   * while an earlier look-up is still pending (the first nozzles.json import),
   * names a loadout that never got a decision. The tree's nozzle still belongs
   * to the one before it.
   */
  describe('while an earlier look-up is still pending', () => {
    const gated = () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => { release = r; });
      const slow: NozzleLookup = async (id) => { await gate; return lookup(id); };
      return { slow, open: async () => { await act(async () => { release(); await gate; }); } };
    };

    it('keeps a value typed with no motor loaded when two motors are picked in a row', async () => {
      // The case `hadMotorsBefore` exists for: the 20 mm was never a motor's.
      const g = gated();
      const h = harness(tree(0.02), g.slow);
      await h.show(loadout());
      await h.show(loadout('J1'));
      await h.show(loadout('K1'));       // before J1's look-up has landed
      await g.open();
      expect(exitOf(h.treeRef.current)).toBe(0.02);
      expect(h.writes).toEqual([]);
    });

    it('names the motor a cleared exit belonged to, not the one picked and replaced meanwhile', async () => {
      const g = gated();
      const h = harness(tree(0.012), g.slow);
      await h.show(loadout('J1'));
      await h.show(loadout('K1'));
      await h.show(loadout('X9'));       // no published exit: this one decides
      await g.open();
      expect(exitOf(h.treeRef.current)).toBeUndefined();
      // The 12 mm was J1's: K1 never got a decision, so it never had a nozzle.
      expect(h.out.cleared['s1']).toEqual({ previousLabel: 'J1-label', previousM: 0.012 });
    });

    it('leaves a configuration’s stated nozzle alone when the switch lands on the loadout being looked up', async () => {
      // The switch seeds K1 and writes the nozzle its configuration states;
      // the motor change's look-up then lands for the very same K1. The tree's
      // nozzle was decided for K1 by the configuration, so there is no change.
      const g = gated();
      const h = harness(tree(0.012), g.slow);
      await h.show(loadout('J1'));
      await h.show(loadout('K1'));       // a motor change: its look-up is pending
      h.out.seed(loadout('K1'));         // the switch, onto K1...
      h.treeRef.current = tree(0.02);    // ...writing the nozzle it states
      await h.show(loadout('K1'));
      await g.open();
      expect(exitOf(h.treeRef.current)).toBe(0.02);
      expect(h.writes).toEqual([]);
      expect(h.out.cleared).toEqual({});
    });
  });

  /**
   * The configuration-switch seed (audit 2026-09-22): a loadout recorded
   * before it is written is not a change, so a nozzle the configuration states
   * for it is left where the switch put it.
   */
  it('r3 preserves a switched nozzle when the build refuses a planned motor', async () => {
    const h = harness(tree(0.012), lookup);
    await h.show(loadout('J1'));
    h.out.seed(loadout('K1'));
    h.treeRef.current = tree(0.0254);
    await h.show(loadout('K1').map(s => ({ ...s, motors: [] })));
    expect(exitOf(h.treeRef.current)).toBe(0.0254);
    expect(h.writes).toEqual([]);
  });

  it('leaves a seeded loadout alone', async () => {
    const h = harness(tree(0.012));
    await h.show(loadout('J1'));
    h.treeRef.current = tree(0.02);   // the switch writes the configuration's nozzle...
    h.out.seed(loadout('X9'));        // ...having seeded its loadout first
    await h.show(loadout('X9'));
    expect(exitOf(h.treeRef.current)).toBe(0.02);
    expect(h.out.cleared).toEqual({});
  });
});

/**
 * UNDO AFTER A MOTOR CHANGE (audit 2026-09-22, from review). The undo stack
 * holds the tree alone, and the nozzle is the one field in it that follows the
 * MOTOR. The follow effect writes a motor change's exit without an undo step,
 * so every state recorded before the change still carries the PREVIOUS motor's
 * exit — and Ctrl+Z on any earlier edit (a rename, say) put it back under the
 * motor now loaded, where the effect never corrected it because the loadout had
 * not changed. The review's probe: J1's 12 mm restored under K1. The same state
 * Eric's 2026-09-13 rule exists to prevent, and the same mechanism the audit
 * measured at +2.2 % apogee on the configuration-switch path.
 *
 * Driven here through App's three pieces — the history hook, the motors and
 * the follow hook — with `restoring` wired into `onRestore` the way App wires
 * it (and once without, to show what that wiring is for).
 */
describe('useNozzleFollow under the undo history', () => {
  const MOUNT = 'mmt';
  const withMount = (nozzle?: number, name = 'r'): RocketTree => ({
    name,
    components: [{ type: 'stage', id: 's1', name: 'Sustainer',
      ...(nozzle !== undefined ? { nozzleExitDiameter: nozzle } : {}),
      children: [{ type: 'bodytube', id: 'bt', length: 0.5, outerRadius: 0.03, thickness: 0.001, children: [
        { type: 'innertube', id: MOUNT, length: 0.2, outerRadius: 0.015, thickness: 0.0005, motorMount: true },
      ] }] } as ComponentNode],
  });
  const withoutMount = (t: RocketTree): RocketTree => ({
    ...t,
    components: [{ ...t.components[0]!, children: [{ ...t.components[0]!.children![0]!, children: [] }] }],
  });
  const record = (motorId: string): MountMotor => ({
    label: `${motorId}-label`,
    spec: { designation: motorId, diameter: 0.029, length: 0.2, cgX: 0.1, ejectionDelay: Infinity,
      times: [0, 1], thrusts: [0, 0], masses: [0.2, 0.1] },
    meta: { label: motorId, manufacturer: 'AeroTech', motorId },
    ignition: { event: 'automatic', delay: 0 },
  });

  interface Mini {
    h: TreeHistory;
    setMotor: (id: string, statedNozzleExitM?: number) => void;
    flownTree: () => RocketTree;
    cleared: Record<string, NozzleCleared>;
    pending: boolean;
  }
  let miniRoot: Root | null = null;
  let miniHost: HTMLElement | null = null;
  // Only the clock the history's coalescing reads; the lookups' promises run as usual.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }); });
  afterEach(() => {
    if (miniRoot) act(() => miniRoot!.unmount());
    miniHost?.remove();
    miniRoot = null;
    miniHost = null;
    vi.useRealTimers();
  });

  function mountMini(initial: RocketTree, motorId: string, opts: { wire?: boolean; look?: NozzleLookup; statedNozzleExitM?: number } = {}) {
    const out = { current: undefined as unknown as Mini };
    const restoring: { current: (t: RocketTree) => void } = { current: () => {} };
    function MiniApp() {
      const h = useTreeHistory(initial, {
        onRestore: (t) => { if (opts.wire !== false) restoring.current(t); return t; },
      });
      const [motor, setMotor] = useState(() => ({ ...record(motorId),
        meta: { ...record(motorId).meta, statedNozzleExitM: opts.statedNozzleExitM } }));
      const loadout = useMemo(() => {
        const ids = new Set(motorMounts(h.tree).map((n) => n.id));
        return stageMotors(h.tree, [[MOUNT, motor] as const].filter(([id]) => ids.has(id)));
      }, [h.tree, motor]);
      const nf = useNozzleFollow({ loadout, treeRef: h.treeRef, writeTree: h.writeTree, lookup: opts.look ?? lookup });
      restoring.current = nf.restoring;
      out.current = { h, setMotor: (id, statedNozzleExitM) => {
        const replacement = record(id);
        setMotor({ ...replacement, meta: { ...replacement.meta, statedNozzleExitM } });
      }, flownTree: () => withFlownNozzles(h.tree, loadout, id => PUBLISHED[id] ?? null).tree,
      cleared: nf.cleared, pending: nf.pending };
      return null;
    }
    miniHost = document.createElement('div');
    document.body.appendChild(miniHost);
    miniRoot = createRoot(miniHost);
    act(() => miniRoot!.render(<MiniApp />));
    return out;
  }
  /** Let the follow effect's lookups resolve. */
  const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); }); };
  /** An edit far enough from the last that it is its own undo step. */
  const edit = async (m: { current: Mini }, next: (t: RocketTree) => RocketTree) => {
    await act(async () => { m.current.h.setTree(next(m.current.h.treeRef.current)); });
    await settle();
    vi.advanceTimersByTime(HISTORY_COALESCE_MS + 1);
  };
  const swap = async (m: { current: Mini }, motorId: string) => {
    await act(async () => { m.current.setMotor(motorId); });
    await settle();
  };
  const undo = async (m: { current: Mini }) => { await act(async () => { m.current.h.undo(); }); await settle(); };
  const redo = async (m: { current: Mini }) => { await act(async () => { m.current.h.redo(); }); await settle(); };

  it('ORK111-EXIT follows a changed stated exit on the same motor through undo and redo', async () => {
    const look = vi.fn(lookup);
    const m = mountMini(withMount(undefined), 'J1', { look, statedNozzleExitM: 0.008 });
    await settle();
    await edit(m, t => ({ ...t, name: 'Edited' }));
    expect(exitOf(m.current.flownTree())).toBe(0.008);
    await swap(m, 'J1');
    expect(exitOf(m.current.h.tree)).toBeUndefined();
    expect(exitOf(m.current.flownTree())).toBe(0.012);
    await undo(m);
    expect(m.current.h.tree.name).toBe('r');
    expect(exitOf(m.current.h.tree)).toBeUndefined();
    expect(exitOf(m.current.flownTree())).toBe(0.012);
    await redo(m);
    expect(m.current.h.tree.name).toBe('Edited');
    expect(exitOf(m.current.flownTree())).toBe(0.012);
    look.mockClear();
    await act(async () => { m.current.setMotor('J1', 0.008); });
    await settle();
    expect(look).not.toHaveBeenCalled();
    expect(exitOf(m.current.flownTree())).toBe(0.008);
  });

  it('ORK111-EXIT keeps a typed exit while the same motor stays, whether or not its configuration states one', async () => {
    const m = mountMini(withMount(0.025), 'J1', { statedNozzleExitM: 0.02 });
    await settle();
    for (const stated of [undefined, 0.02, undefined]) {
      await act(async () => { m.current.setMotor('J1', stated); });
      await settle();
      expect(exitOf(m.current.h.tree)).toBe(0.025);
      expect(exitOf(m.current.flownTree())).toBe(0.025);
      expect(m.current.cleared).toEqual({});
    }
    await swap(m, 'K1');
    expect(exitOf(m.current.h.tree)).toBeUndefined();
  });

  it('S3c-2 keeps the resolved EX nozzle through re-import, deletion and undo of an earlier rename', async () => {
    const ex = { ...parseEng('G100 38 150 P 0.1 0.2 Home\n0 0\n0.5 200\n1 0')[0]!, exitDiameterM: 0.015 };
    addExMotors([ex]);
    const m = mountMini(withMount(0.015), ex.motorId, { look: nozzleForMotorId });
    await settle();
    await edit(m, (t) => ({ ...t, name: 'renamed' }));
    await act(async () => { addExMotors([{ ...ex, exitDiameterM: 0.018 }]); });
    expect(exitOf(m.current.h.treeRef.current)).toBe(0.015);
    await act(async () => { deleteExMotor(ex.motorId); });
    expect(exitOf(m.current.h.treeRef.current)).toBe(0.015);
    await undo(m);
    expect(m.current.h.treeRef.current.name).toBe('r');
    expect(exitOf(m.current.h.treeRef.current)).toBe(0.015);
    expect(m.current.pending).toBe(false);
    expect(m.current.cleared).toEqual({});
    await redo(m);
    expect(m.current.h.treeRef.current.name).toBe('renamed');
    expect(exitOf(m.current.h.treeRef.current)).toBe(0.015);

    // Library changes never erase the typed 15 mm, including across undo.
    await act(async () => { addExMotors([{ ...ex, exitDiameterM: undefined }]); });
    expect(exitOf(m.current.h.treeRef.current)).toBe(0.015);
    await act(async () => { deleteExMotor(ex.motorId); });
    await undo(m);
    expect(m.current.h.treeRef.current.name).toBe('r');
    expect(exitOf(m.current.h.treeRef.current)).toBe(0.015);
    expect(m.current.pending).toBe(false);
  });

  it('restores explicit OFF on undo and redo even after a motor swap', async () => {
    const m = mountMini(withMount(0), 'J1');
    await settle();
    await edit(m, (t) => ({ ...t, name: 'renamed' }));
    await swap(m, 'K1');
    await undo(m);
    expect(exitOf(m.current.h.treeRef.current)).toBe(0);
    await redo(m);
    expect(exitOf(m.current.h.treeRef.current)).toBe(0);
  });

  it('Ctrl+Z on an edit made before a motor change keeps the loaded motor’s exit', async () => {
    const m = mountMini(withMount(0.012), 'J1');
    await settle();
    await edit(m, (t) => ({ ...t, name: 'renamed' }));
    await swap(m, 'K1');
    expect(exitOf(m.current.h.treeRef.current)).toBeUndefined();
    await undo(m);
    expect(m.current.h.treeRef.current.name).toBe('r');     // the rename came off...
    expect(exitOf(m.current.h.treeRef.current)).toBeUndefined(); // ...and K1 still flies automatically
    await redo(m);
    expect(m.current.h.treeRef.current.name).toBe('renamed');
    expect(exitOf(m.current.h.treeRef.current)).toBeUndefined();
    expect(m.current.cleared).toEqual({});
  });

  it('(the defect, reproduced) without the onRestore wiring J1’s 12 mm comes back under K1', async () => {
    const m = mountMini(withMount(0.012), 'J1', { wire: false });
    await settle();
    await edit(m, (t) => ({ ...t, name: 'renamed' }));
    await swap(m, 'K1');
    await undo(m);
    expect(exitOf(m.current.h.treeRef.current)).toBe(0.012);
  });

  it('clears a restored exit when the motor loaded now has none, and says whose it was', async () => {
    const m = mountMini(withMount(0.012), 'J1');
    await settle();
    await edit(m, (t) => ({ ...t, name: 'renamed' }));
    await swap(m, 'X9');
    expect(exitOf(m.current.h.treeRef.current)).toBeUndefined();
    await undo(m);
    expect(exitOf(m.current.h.treeRef.current)).toBeUndefined();
    expect(m.current.cleared['s1']?.previousLabel).toBe('J1-label');
  });

  it('an edit that landed while the new motor’s lookup was loading is undone to the new motor’s exit', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const slow: NozzleLookup = async (id) => { await gate; return lookup(id); };
    const m = mountMini(withMount(0.012), 'J1', { look: slow });
    const fingerprint = async () => {
      const value = await flightDesignFingerprint({ tree: m.current.h.treeRef.current, savedConfigs: [], activeConfigId: null,
        mountMotors: { [MOUNT]: record('K1') }, measured: { massKg: null, cgM: null } });
      expect(value).toMatch(/^fp1:[a-f0-9]{64}$/);
      return value;
    };
    await settle();
    await swap(m, 'K1');                                 // pending: the tree still holds J1's 12 mm
    expect(m.current.pending).toBe(true);
    const pending = await fingerprint();
    await edit(m, (t) => ({ ...t, name: 'renamed' }));   // pushes that 12 mm state
    await act(async () => { release(); await gate; });
    await settle();
    expect(m.current.pending).toBe(false);
    expect(exitOf(m.current.h.treeRef.current)).toBeUndefined();
    const settled = await fingerprint();
    expect(settled).not.toBe(pending);
    await undo(m);
    expect(m.current.h.treeRef.current.name).toBe('r');
    expect(exitOf(m.current.h.treeRef.current)).toBeUndefined();
    expect(await fingerprint()).toBe(settled);
  });

  it('undoing a nozzle typed for the motor still loaded puts back the value before it', async () => {
    const m = mountMini(withMount(0.012), 'J1');
    await settle();
    await edit(m, (t) => applyStageNozzles(t, { s1: 0.013 }));
    await undo(m);
    expect(exitOf(m.current.h.treeRef.current)).toBe(0.012);
    await redo(m);
    expect(exitOf(m.current.h.treeRef.current)).toBe(0.013);
  });

  it('undoing a deleted motor mount brings its motor’s exit back with it', async () => {
    const m = mountMini(withMount(0.016), 'K1');
    await settle();
    await edit(m, withoutMount);          // the stage loses its motor: the follow clears the exit
    expect(exitOf(m.current.h.treeRef.current)).toBeUndefined();
    await undo(m);
    // The mount and K1 are back, and so is the exit that was decided for them.
    expect(exitOf(m.current.h.treeRef.current)).toBe(0.016);
  });
});
