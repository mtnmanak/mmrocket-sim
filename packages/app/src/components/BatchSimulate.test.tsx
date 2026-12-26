// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { IgnitionEvent, MotorSpec, RocketTree } from '@online-openrocket/engine';
import { AERO_NAME, PrefsProvider, type AeroChoice } from '../prefs/PrefsContext.js';
import { MOTOR_DB, filterMotors, sortMotors } from '../services/motorDb.js';
import { DEFAULT_CONDITIONS, type LaunchConditions } from './LaunchPanel.js';
import { BatchSimulate } from './BatchSimulate.js';
import * as catalogue from './useCatalogue.js';
import { labelMotor } from '../services/motorLabels.testSupport.js';
import { loadExMotors, parseEng } from '../services/exMotors.js';
import { batchEstimate, batchSummary, batchUnavailableReason } from '../services/batchCriteria.js';
import * as batchSweep from '../services/batchSweep.js';
import {
  batchFlownSpec, candidateIdentity, isWeighedCandidate, mixedComboCount,
  type BatchMountOption, type BatchWeighed, batchStageExit,
} from '../services/batchSweep.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A motor that burns for `burn` seconds and carries a 5 s ejection delay. */
const motor = (burn: number): MotorSpec => ({
  designation: `X${burn}`, diameter: 0.024, length: 0.07,
  times: [0, burn / 2, burn], thrusts: [0, 100, 0], masses: [0.1, 0.05, 0.02],
  cgX: 0.035, ejectionDelay: 5,
});

/** Single-stage design with a 4-ring cluster mount — the combo-mode shape. */
const TREE: RocketTree = {
  name: 'Cluster bird',
  components: [{
    type: 'stage', id: 'st0', name: 'Sustainer',
    children: [{
      type: 'bodytube', id: 'bt', length: 0.6,
      children: [{ type: 'innertube', id: 'mount', cluster: '4-ring', length: 0.07 }],
    }],
  }],
};

describe('mixedComboCount', () => {
  // The one definition of "how many mixed rows a split adds" — it must agree
  // with what the comboAssignments odometer in services/batchSweep.ts
  // actually yields: multisets of group assignments minus the all-same ones.
  it('matches a brute-force multiset enumeration for both split shapes', () => {
    const brute = (n: number, groups: number): number => {
      let count = 0;
      const walk = (depth: number, min: number, allSame: boolean, first: number) => {
        if (depth === groups) { if (!allSame) count++; return; }
        for (let v = min; v < n; v++) {
          walk(depth + 1, v, depth === 0 ? true : allSame && v === first, depth === 0 ? v : first);
        }
      };
      walk(0, 0, true, -1);
      return count;
    };
    for (const n of [1, 2, 3, 5, 8]) {
      expect(mixedComboCount(n, 2)).toBe(brute(n, 2));
      expect(mixedComboCount(n, 3)).toBe(brute(n, 3));
    }
  });
});

/**
 * v0.118: the weighed pad mass is carried on the ONE motor it was weighed
 * with. The batch has to recognise that motor among its candidates by the
 * same identity App's records use — EX library id when pinned, else
 * manufacturer/designation — and shift only that row, on that mount.
 */
describe('the weighed motor in a batch', () => {
  const catalogue = { motorId: '5f4294d20002310000000031', manufacturerAbbrev: 'AeroTech', designation: 'E18W' };
  const ex = { motorId: 'ex:e18w-1', manufacturerAbbrev: 'EX', designation: 'E18W' };
  const weighed: BatchWeighed = {
    mountId: 'mount', identity: 'AeroTech/E18W', pinned: false, name: 'E18W',
    perMotorShiftKg: 0.0455, deltaKg: 0.182,
  };

  it('candidateIdentity spells an EX entry by its ex: id and a catalogue entry manufacturer/designation', () => {
    expect(candidateIdentity(ex)).toBe('ex:e18w-1');
    expect(candidateIdentity(catalogue)).toBe('AeroTech/E18W');
  });

  it('isWeighedCandidate matches an unpinned EX record by EX/designation and a pinned one only by its ex: id', () => {
    // A record from before exMotorId existed, or a quick-pick reuse, spells
    // an EX motor 'EX/<designation>' — the EX candidate must still match it.
    const unpinned: BatchWeighed = { ...weighed, identity: 'EX/E18W', pinned: false };
    expect(isWeighedCandidate(ex, unpinned)).toBe(true);
    expect(isWeighedCandidate(catalogue, unpinned)).toBe(false);
    // Pinned to a library id: that id and nothing else, not even another EX
    // entry with the same designation.
    const pinned: BatchWeighed = { ...weighed, identity: 'ex:e18w-1', pinned: true };
    expect(isWeighedCandidate(ex, pinned)).toBe(true);
    expect(isWeighedCandidate({ ...ex, motorId: 'ex:e18w-2' }, pinned)).toBe(false);
    expect(isWeighedCandidate(catalogue, pinned)).toBe(false);
    // And a catalogue record matches its catalogue candidate, not the EX one.
    expect(isWeighedCandidate(catalogue, weighed)).toBe(true);
    expect(isWeighedCandidate(ex, weighed)).toBe(false);
  });

  it('batchFlownSpec shifts only the weighed identity on the weighed mount: same motor on another mount and a different motor on the weighed mount stay catalogue; a different delay of the weighed motor is still shifted', () => {
    const spec = motor(2);
    const shifted = batchFlownSpec(catalogue, spec, 'mount', weighed);
    expect(shifted).not.toBe(spec);
    expect(shifted.masses).toEqual(spec.masses.map((m) => m + 0.0455));
    // The catalogue spec is handed back BY IDENTITY when nothing applies.
    expect(batchFlownSpec(catalogue, spec, 'other', weighed)).toBe(spec);
    expect(batchFlownSpec({ ...catalogue, motorId: 'x', designation: 'E28T' }, spec, 'mount', weighed)).toBe(spec);
    expect(batchFlownSpec(catalogue, spec, 'mount', undefined)).toBe(spec);
    // Delay is not part of the identity: the weighed motor at another delay
    // is still the weighed motor.
    const other = { ...spec, ejectionDelay: 7 };
    const shiftedOther = batchFlownSpec(catalogue, other, 'mount', weighed);
    expect(shiftedOther.masses).toEqual(other.masses.map((m) => m + 0.0455));
    expect(shiftedOther.ejectionDelay).toBe(7);
  });
});

describe('the batch dialog', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
    host.remove();
    localStorage.clear();
  });

  const MOUNTS: BatchMountOption[] = [
    { id: 'mount', label: '24 mm cluster', diameterMm: 24, motorCount: 4, maxMotorLengthM: null },
  ];

  function mount(launchOver: Partial<LaunchConditions> = {},
    extra: {
      weighed?: BatchWeighed; mounts?: BatchMountOption[]; tree?: RocketTree;
      assignedMotors?: Record<string, MotorSpec>;
      assignedAutoDelays?: Record<string, boolean>;
      refusedMountIds?: string[];
      assignedIgnitions?: Record<string, { event: IgnitionEvent; delay: number }>;
      unmatchedRefs?: React.ComponentProps<typeof BatchSimulate>['unmatchedRefs'];
    } = {}) {
    act(() => root.render(
      <PrefsProvider>
        <BatchSimulate
          tree={extra.tree ?? TREE}
          info={{} as never}
          mounts={extra.mounts ?? MOUNTS}
          initialMountId="mount"
          assignedMountMotors={{}} assignedMotors={extra.assignedMotors ?? {}} assignedMotorIds={{}}
          assignedIgnitions={extra.assignedIgnitions ?? {}}
          assignedAutoDelays={extra.assignedAutoDelays}
          unmatchedRefs={extra.unmatchedRefs}
          refusedMountIds={extra.refusedMountIds}
          weighed={extra.weighed}
          launch={{ ...DEFAULT_CONDITIONS, ...launchOver }}
          rocketName="Cluster bird"
          onRunsChange={() => {}}
          onClose={() => {}}
        />
      </PrefsProvider>,
    ));
  }

  const separateMounts = (bores = [75, 75, 75, 75]) => {
    const tree = structuredClone(TREE);
    tree.components[0]!.children![0]!.children = bores.map((bore, i) => ({
      type: 'innertube', id: i ? `side${i}` : 'mount', name: `MMT ${i + 1}`, motorMount: true,
      outerRadius: bore / 2000 + 0.001, thickness: 0.001, length: 0.3,
    }));
    const mounts = bores.map((diameterMm, i) => ({ ...MOUNTS[0]!, id: i ? `side${i}` : 'mount',
      label: `MMT ${i + 1}`, diameterMm, motorCount: 1 }));
    return { tree, mounts };
  };
  it('Dec21:BL-4 announces the filtered Batch candidate count', () => {
    vi.useFakeTimers();
    try {
      mount();
      const statuses = [...host.querySelectorAll('[role="status"]')];
      act(() => { vi.advanceTimersByTime(300); });
      const status = statuses.find(region => /candidate motors/.test(region.textContent ?? ''));
      expect(status?.textContent).toMatch(/^\d+ candidate motors/);
      const before = status!.textContent;
      const filter = host.querySelector<HTMLButtonElement>('[aria-label="Manufacturers"] button[aria-pressed]');
      expect(filter).not.toBeNull();
      act(() => filter!.click());
      expect(status!.textContent).toBe(before);
      act(() => { vi.advanceTimersByTime(300); });
      expect(status!.textContent).not.toBe(before);
    } finally { vi.useRealTimers(); }
  });

  it('Dec21:BL-4 announces settled matches in Edit my motors separately from Batch candidates', () => {
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([labelMotor('E25'), labelMotor('E30')]);
    vi.useFakeTimers();
    try {
      mount();
      const statuses = [...host.querySelectorAll('[role="status"]')];
      const edit = [...host.querySelectorAll('button')].find(button => button.textContent === 'Edit my motors')!;
      act(() => edit.click());
      const panel = host.querySelector('[role="group"][aria-label="My motors"]')!;
      const region = panel.previousElementSibling;
      expect(statuses).toContain(region);
      expect(region?.textContent).toBe('');
      const search = panel.querySelector<HTMLInputElement>('input[type="search"]')!;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      const type = (value: string) => act(() => {
        setValue.call(search, value);
        search.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => { vi.advanceTimersByTime(300); });
      expect(region?.textContent).toBe('2 entries match.');
      const candidates = statuses.find(status => status.textContent === '2 candidate motors.');
      expect(candidates).toBeDefined();

      type('E2');
      act(() => { vi.advanceTimersByTime(200); });
      type('E25');
      act(() => { vi.advanceTimersByTime(100); });
      expect(region?.textContent).toBe('2 entries match.');
      act(() => { vi.advanceTimersByTime(200); });
      expect(region?.textContent).toBe('1 entry matches.');
      type('no-such-motor');
      act(() => { vi.advanceTimersByTime(300); });
      expect(region?.textContent).toBe('No motors match this search.');
      expect(candidates?.textContent).toBe('2 candidate motors.');
    } finally { vi.useRealTimers(); }
  });

  it('S1c-12 shows an unreadable EX library caution by the candidate count', () => {
    const key = 'online-openrocket.ex-motors.v1';
    const unreadable = '{}';
    localStorage.setItem(key, unreadable);
    mount();

    const countRow = host.querySelector('.motor-load-row');
    expect(countRow?.textContent).toContain('candidate motors');
    const caution = countRow?.nextElementSibling;
    expect(caution?.classList.contains('message-caution')).toBe(true);
    expect(caution?.textContent).toContain('The stored motor library could not be read. Its data was left in this browser.');
    expect(localStorage.getItem(key)).toBe(unreadable);
  });

  it('shows an unseen EX ID repair by the candidate count', () => {
    const [motor] = parseEng('F67C 29 127 6 0.043 0.112 AeroTech\n0 0\n0.1 80\n2 0');
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([motor, motor]));
    loadExMotors();
    const currentCatalogue = vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([]);
    mount();
    expect(host.querySelector('.motor-load-row + .message-caution')?.textContent).toContain('shared ID');
    const notes: string[] = [];
    loadExMotors(notes);
    expect(notes).toEqual([]);
    currentCatalogue.mockReturnValue([labelMotor('E25')]);
    mount();
    expect(host.querySelector('.motor-load-row + .message-caution')?.textContent).toContain('shared ID');
  });

  it('returns focus to the active Batch maker chip when its all button disappears', () => {
    mount();
    const group = host.querySelector('[aria-label="Manufacturers"]')!;
    const chip = group.querySelector<HTMLButtonElement>('button[aria-pressed]')!;
    act(() => chip.click());
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    const all = Array.from(group.querySelectorAll('button')).find(b => b.textContent === 'all')!;
    act(() => { all.focus(); all.click(); });

    expect(chip.getAttribute('aria-pressed')).toBe('false');
    expect(all.isConnected).toBe(false);
    expect(document.activeElement).toBe(chip);
  });
  it.each([false, true])('S8-b2 filters the Batch catalogue only for a measured bore (assumed=%s)', boreAssumed => {
    const setup = separateMounts([36]);
    Object.assign(setup.tree.components[0]!.children![0]!.children![0]!, { outerRadius: 0.02, thickness: 0.002 });
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([
      { ...labelMotor('E19'), delays: '5,7' },
      { ...labelMotor('G80'), diameter: 38, delays: '5,7,9' },
    ]);
    mount({}, { ...setup, mounts: [{ ...setup.mounts[0]!, boreAssumed }] });
    expect(host.textContent).toContain(`${boreAssumed ? 5 : 2} candidate motors`);
    expect(host.textContent?.includes('estimated bore')).toBe(boreAssumed);
  });
  it.each(['never', 'burnout', 'ejectioncharge'] as const)(
    'A25:4-3 / A25:6-3 discloses a single unlit cluster with %s ignition', event => {
      mount({}, { assignedIgnitions: { mount: { event, delay: 0 } } });
      expect(host.textContent).toContain('on this mount; 0 can fire');
      expect(host.textContent).toContain('(never ignites) only.');
      const note = [...host.querySelectorAll('p')].find(p => p.textContent?.includes('no candidate motor will burn'))!;
      expect(note.classList.contains('message-caution')).toBe(true);
      if (event === 'never') expect(note.textContent).toContain('keeps its own ignition setting (Never)');
    });
  it('A25:4-3 discloses a single mount timer and leaves ordinary launch ignition quiet', () => {
    mount({}, { assignedIgnitions: { mount: { event: 'launch', delay: 1.5 } } });
    expect(host.textContent).toContain('(ignition: Launch + delay (timer), delay 1.5 s) only.');
    expect(host.textContent).toContain('on this mount; 4 can fire');
    expect([...host.querySelectorAll('p')].find(p => p.textContent?.includes('Candidates fly'))?.className).toBe('');
    mount({}, { assignedIgnitions: { mount: { event: 'launch', delay: 0 } } });
    expect(host.textContent).not.toContain('Candidates fly');
  });
  it('A25:6-3 counts inherited Never ignition for a single target', () => {
    const tree = { ...structuredClone(TREE), ignitionDefaults: { mount: { event: 'never' as const, delay: 0 } } };
    mount({}, { tree });
    expect(host.textContent).toContain('on this mount; 0 can fire');
    expect(host.textContent).toContain('(never ignites) only.');
  });
  it('A25:4-3 names event ignition with a source stage as Information', () => {
    const tree = structuredClone(TREE);
    tree.components.push({ type: 'stage', id: 'lower', name: 'Booster' });
    mount({}, { tree, assignedIgnitions: { mount: { event: 'burnout', delay: 0 } } });
    const note = [...host.querySelectorAll('p')].find(p => p.textContent?.includes('Candidates fly'))!;
    expect(note.textContent).toContain('(ignition: Lower stage burnout + delay (electronics)) only.');
    expect(note.className).toBe('');
  });
  it('A25:6-3 shows delay probes for a kept Auto motor with a Never target', () => {
    mount({}, { ...separateMounts([24, 38]), assignedMotors: { side1: motor(2) },
      assignedIgnitions: { mount: { event: 'never', delay: 0 } }, assignedAutoDelays: { side1: true } });
    const toggle = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
      .find(input => input.closest('label')?.textContent?.includes('optimal delay per motor'))!;
    act(() => toggle.click());
    expect(toggle.checked).toBe(false);
    expect(host.textContent).toContain('Every flight searches for a delay (probe count varies)');
    mount({}, { ...separateMounts([24, 38]),
      assignedIgnitions: { mount: { event: 'never', delay: 0 } }, assignedAutoDelays: { side1: true } });
    expect(host.textContent).not.toContain('for a delay (probe count varies)');
  });
  it('i1 neither announces nor prices probes when every target is Never', () => {
    const extra = separateMounts([75, 75]);
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(Array.from({ length: 150 }, (_, i) => ({
      ...labelMotor(`F${i + 1}`), delays: '5,7',
    })));
    mount({}, { ...extra, assignedIgnitions: { mount: { event: 'never', delay: 0 }, side1: { event: 'never', delay: 0 } } });
    expect(host.textContent).not.toContain('for a delay (probe count varies)');
    const count = 300;
    const primary = [...host.querySelectorAll('button')].find(b => b.textContent?.trim().startsWith('Simulate '))!;
    expect(primary.textContent).toContain(batchEstimate({ flights: count, solverFlights: 0 }));
    expect(batchEstimate({ flights: count, solverFlights: 0 })).not.toBe(batchEstimate({ flights: count, solverFlights: count }));
  });
  it('S7a-b1 does not count delay probes for an unlit kept Auto motor', () => {
    const setup = separateMounts([24, 38]);
    mount({}, { ...setup, assignedMotors: { side1: motor(2) }, assignedAutoDelays: { side1: true },
      assignedIgnitions: { mount: { event: 'never', delay: 0 }, side1: { event: 'never', delay: 0 } } });
    expect(host.textContent).not.toContain('delay probe + final');
  });
  it.each([false, true])('DP1 excludes refused and missing kept Auto mounts from probes and time estimates, target Never=%s', never => {
    const setup = separateMounts([24, 38]);
    const assignedIgnitions: Record<string, { event: IgnitionEvent; delay: number }> = never
      ? { mount: { event: 'never', delay: 0 } } : {};
    const toggleOff = () => {
      const toggle = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
        .find(input => input.closest('label')?.textContent?.includes('optimal delay per motor'))!;
      if (toggle.checked) act(() => toggle.click());
      expect(toggle.checked).toBe(false);
    };
    const buttonText = () => [...host.querySelectorAll('button')]
      .find(b => b.textContent?.trim().startsWith('Simulate '))!.textContent;
    mount({}, { ...setup, assignedIgnitions });
    toggleOff();
    const fixedEstimate = buttonText();
    // The 24 mm catalogue has enough candidates for a visible duration estimate.
    expect(fixedEstimate).toContain('about');
    for (const id of ['side1', 'removed']) {
      mount({}, { ...setup, assignedIgnitions, assignedMotors: { [id]: motor(2) },
        assignedAutoDelays: { [id]: true }, refusedMountIds: id === 'side1' ? [id] : [] });
      toggleOff();
      expect(host.textContent).not.toContain('for a delay (probe count varies)');
      expect(buttonText()).toBe(fixedEstimate);
    }
  });
  it('i1 gives all unlit matching mounts a Caution and the consequence', () => {
    mount({}, { ...separateMounts([75, 75]),
      assignedIgnitions: { mount: { event: 'never', delay: 0 }, side1: { event: 'never', delay: 0 } } });
    const note = [...host.querySelectorAll('p')].find(p => p.textContent?.includes('Candidates fly in'))!;
    expect(note.textContent).toContain('MMT 1 (never ignites) and MMT 2 (never ignites)');
    expect(note.textContent).toContain('so no candidate motor will burn in these flights.');
    expect(note.classList.contains('message-caution')).toBe(true);
  });
  it('discloses four matching mounts with Caution, and updates on picker changes', () => {
    const extra = separateMounts();
    mount({}, { ...extra, assignedMotors: { side1: motor(1), side2: motor(1), side3: motor(1) } });
    const line = [...host.querySelectorAll('p')].find(p => p.textContent?.includes('Candidates fly in'))!;
    expect(line.textContent).toContain('Candidates fly in MMT 1 only. MMT 2, MMT 3 and MMT 4 keep X1 for every flight.');
    expect(line.classList.contains('message-caution')).toBe(true);
    expect(line.textContent).toContain('Each row is that mix, not the candidate in every tube.');
    expect(host.textContent).toContain('MMT 1 is a single tube, so each candidate flies in it alone.');
    const picker = host.querySelector<HTMLSelectElement>('select')!;
    const mountPicker = [...host.querySelectorAll<HTMLSelectElement>('select')].find(s => [...s.options].some(o => o.value === 'side1')) ?? picker;
    act(() => { mountPicker.value = 'side1'; mountPicker.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(host.textContent).toContain('Candidates fly in MMT 2 only.');
    expect(host.textContent).toContain('MMT 1 stays empty.');
  });
  it.each([75, 38].flatMap(bore => ['-5', 'K'.repeat(1025)].map(designation => ({ bore, designation }))))(
    'Round 7 omits the disclosure Note for an unusable motor name (%#. case)', ({ bore, designation }) => {
      mount({}, { ...separateMounts([75, bore]), assignedMotors: { side1: { ...motor(1), designation } } });
      expect(host.querySelector('p.message-caution')).toBeNull();
      expect([...host.querySelectorAll('p')].every(p => p.textContent?.trim())).toBe(true);
    });
  it('uses information for different bores and names kept-never motors and empty mounts', () => {
    mount({}, { ...separateMounts([75, 38, 29]), assignedMotors: { side1: motor(2) },
      assignedIgnitions: { side1: { event: 'never', delay: 0 } } });
    const line = [...host.querySelectorAll('p')].find(p => p.textContent?.includes('Candidates fly in'))!;
    expect(line.textContent).toBe('Next sweep: Candidates fly in MMT 1 only. MMT 2 keeps X2 (never ignites) for every flight. MMT 3 stays empty.');
    expect(line.classList.contains('message-caution')).toBe(false);
  });
  it('Round 2 numbers duplicate tree names consistently without picker size labels', () => {
    const extra = separateMounts();
    for (const m of extra.tree.components[0]!.children![0]!.children!) m.name = 'Inner Tube';
    extra.mounts.forEach(m => { m.label = 'Inner Tube (⌀ 75 mm)'; });
    mount({}, { ...extra, assignedMotors: { side1: motor(1), side2: motor(1), side3: motor(1) } });
    const line = [...host.querySelectorAll('p')].find(p => p.textContent?.includes('Candidates fly in'))!;
    expect(line.textContent).toContain('Candidates fly in Inner Tube 1 only. Inner Tube 2, Inner Tube 3 and Inner Tube 4 keep X1 for every flight.');
    expect(line.textContent).not.toContain('⌀');
    expect(line.classList.contains('message-caution')).toBe(true);
    expect(host.textContent).toContain('Inner Tube 1 is a single tube');
    expect(host.querySelector('option[value="side1"]')?.textContent).toBe('Inner Tube (⌀ 75 mm)');
  });
  it('explains unavailable mixed batches for 3-ring and single layouts, and leaves supported mounts clear', () => {
    const tree = structuredClone(TREE);
    tree.components[0]!.children![0]!.children![0]!.cluster = '3-ring';
    mount({}, { tree });
    expect(host.textContent).toContain("Mixed batches (2+2, 3+3) need a 4-ring or 6-ring cluster; this mount's layout is 3-ring (3 motors).");
    expect(host.textContent).not.toContain('Candidates fly in');
    mount();
    expect(host.textContent).toContain('mixed 2+2');
    expect(host.textContent).not.toContain('Mixed batches (2+2, 3+3) need');
    tree.components[0]!.children![0]!.children![0]!.cluster = 'single';
    mount({}, { tree, mounts: [{ ...MOUNTS[0]!, motorCount: 1 }] });
    expect(host.textContent).not.toContain('Candidates fly in');
    expect(host.textContent).toContain('Mixed batches (2+2, 3+3) need a 4-ring or 6-ring cluster');
  });

  it('keeps batch criteria free of motor-browser bound sizing', () => {
    mount();
    const row = host.querySelector('#batch-rod')!.closest('.motor-filter-row')!;
    const fields = row.querySelectorAll<HTMLElement>('.numfield');
    expect(fields).toHaveLength(4);
    for (const field of fields) {
      expect(field.className).toBe('numfield');
      expect(field.getAttribute('style')).toBeNull();
      expect(field.closest('.inline-numfield')).toBeNull();
      expect(field.querySelector('input')!.getAttribute('style')).toBeNull();
    }
    const styles = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8');
    expect(styles).not.toMatch(/\.motor-filter-row \.numfield(?: input)?\s*\{/);
  });

  it('S3a-g3: criteria labels target the number rather than the unit', () => {
    mount();
    for (const name of ['Minimum rod-exit velocity', 'Minimum apogee', 'Maximum apogee']) {
      const input = host.querySelector<HTMLInputElement>('input[aria-label^="' + name + '"]')!;
      expect(input).not.toBeNull();
      expect(input.id).not.toBe('');
      const label = input.closest('label')!;
      expect(label.htmlFor).toBe(input.id);
      expect(label.control).toBe(input);
    }
  });
  it('keeps an established time-step status when candidates appear', () => {
    mount({ timeStepS: 0.01 }, { mounts: [{ ...MOUNTS[0]!, diameterMm: 1 }] });
    const regions = new Set(host.querySelectorAll('[role="status"]'));
    expect(host.textContent).not.toContain('finer than');
    mount({ timeStepS: 0.01 });
    const caution = [...host.querySelectorAll('[role="status"]')].find(el => el.textContent?.includes('finer than'))!;
    expect(caution).toBeDefined();
    expect(regions.has(caution)).toBe(true);
  });

  it('K2: the aero model options lead with each model’s one name, any description after " — "', () => {
    mount();
    const select = [...host.querySelectorAll('label')].find((el) => el.textContent?.startsWith('aero model'))
      ?.querySelector('select');
    expect(select).toBeTruthy();
    const options = [...select!.options];
    expect(options.map((o) => o.value).sort()).toEqual(Object.keys(AERO_NAME).sort());
    for (const o of options) {
      const name = AERO_NAME[o.value as AeroChoice];
      expect(o.text === name || o.text.startsWith(`${name} — `), o.text).toBe(true);
    }
    expect(select!.value).toBe('auto');
    expect(select!.selectedOptions[0]!.text).toBe('Auto — recommended');
  });

  it('storage hardening: round-trips every valid stored criterion', () => {
    const key = 'online-openrocket.batch-criteria.v1';
    const criteria = { manufacturers: ['Estes'], classes: [24], minRodExit: 12, minThrustToWeight: 5,
      minApogee: 100, maxApogee: 1000, autoDelay: false, includeOOP: false };
    localStorage.setItem(key, JSON.stringify(criteria));
    mount();
    const oop = [...host.querySelectorAll('label')].find((el) => el.textContent?.includes('include OOP'))
      ?.querySelector('input');
    expect(oop).toBeTruthy();
    act(() => { oop!.click(); });
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ ...criteria, includeOOP: true, impulse: [] });
  });

  const clearFiltersButton = () => [...host.querySelectorAll('button')]
    .find(button => button.textContent?.trim() === 'Clear filters')!;
  const checkbox = (words: string) => [...host.querySelectorAll('label')]
    .find(label => label.textContent?.trim() === words)!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;

  it('clears all candidate filters, preserves acceptance and delay settings, and restores the count on remount', () => {
    const key = 'online-openrocket.batch-criteria.v1';
    const acceptance = { minRodExit: 12, minThrustToWeight: 5, minApogee: 100, maxApogee: 1000, autoDelay: false };
    localStorage.setItem(key, JSON.stringify(acceptance));
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([
      labelMotor('E25'),
      { ...labelMotor('D15'), diameter: 18, impulseClass: 'D' },
      { ...labelMotor('F30', 'Beta'), impulseClass: 'F' },
      { ...labelMotor('E30'), availability: 'OOP' },
      ...['E31', 'E32', 'E33', 'E34'].map(name => ({ ...labelMotor(name, 'Aardvark'), availability: 'OOP' })),
    ]);
    mount();

    const count = () => host.querySelector('.motor-load-row')!.textContent;
    const criteriaValues = () => [...host.querySelector('#batch-rod')!.closest('.motor-filter-row')!
      .querySelectorAll<HTMLInputElement>('.numfield input')].map(input => input.value);
    const initialValues = criteriaValues();
    expect(initialValues).toHaveLength(4);
    expect(initialValues.every(value => value !== '')).toBe(true);
    expect(checkbox('optimal delay per motor').checked).toBe(false);
    expect(count()).toContain('3 candidate motors');
    expect(clearFiltersButton().disabled).toBe(true);

    act(() => checkbox('include OOP').click());
    expect(clearFiltersButton().disabled).toBe(false);
    const selectedChips = Object.entries({ Manufacturers: /^Acme\s/, 'Diameter classes': /^24 mm$/, 'Impulse classes': /^E/ })
      .map(([group, name]) => [...host.querySelectorAll<HTMLButtonElement>(`[aria-label="${group}"] button[aria-pressed]`)]
        .find(button => name.test(button.textContent!.trim()))!);
    for (const chip of selectedChips) {
      act(() => chip.click());
      expect(chip.getAttribute('aria-pressed')).toBe('true');
    }
    expect(count()).toContain('2 candidate motors');

    const expectCleared = () => {
      expect(host.querySelectorAll('.motor-chip-row button[aria-pressed="true"]')).toHaveLength(0);
      expect(checkbox('include OOP').checked).toBe(false);
      expect(criteriaValues()).toEqual(initialValues);
      expect(checkbox('optimal delay per motor').checked).toBe(false);
      expect(count()).toContain('3 candidate motors');
      expect(clearFiltersButton().disabled).toBe(true);
    };
    const clear = clearFiltersButton();
    const firstMaker = host.querySelector('[aria-label="Manufacturers"] button[aria-pressed]');
    expect(firstMaker?.textContent).toContain('Aardvark');
    act(() => { clear.focus(); clear.click(); });
    // Dec21:S3a-g2: the OOP-only maker disappears as Clear disables.
    expect(firstMaker?.isConnected).toBe(false);
    expect(document.activeElement).toBe(checkbox('include OOP'));
    expectCleared();
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
      ...acceptance, manufacturers: [], classes: [], impulse: [], includeOOP: false,
    });

    act(() => root.unmount());
    root = createRoot(host);
    mount();
    expectCleared();
  });

  it('disables Clear filters while a batch runs or My motors supplies the candidates', async () => {
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([labelMotor('E25')]);
    let finish!: () => void;
    const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockImplementationOnce(
      () => new Promise(resolve => { finish = () => resolve({ rows: [], stopped: false }); }),
    );
    mount();
    act(() => checkbox('include OOP').click());
    const clear = clearFiltersButton();
    expect(clear.closest('fieldset[disabled]')).toBeNull();

    act(() => checkbox('Fly only my motors').click());
    expect(clear.closest('fieldset[disabled]')).not.toBeNull();
    act(() => checkbox('Fly only my motors').click());
    expect(clear.closest('fieldset[disabled]')).toBeNull();
    expect(clear.disabled).toBe(false);

    const simulate = host.querySelector<HTMLButtonElement>('button.launch-btn')!;
    await act(async () => simulate.click());
    expect(sweep).toHaveBeenCalledOnce();
    expect(clear.closest('fieldset[disabled]')).not.toBeNull();
    await act(async () => finish());
    expect(clear.closest('fieldset[disabled]')).toBeNull();
    expect(clear.disabled).toBe(false);
  });

  it('storage hardening: opens with defaults for malformed criteria and keeps valid fields', () => {
    const key = 'online-openrocket.batch-criteria.v1';
    localStorage.setItem(key, JSON.stringify({ manufacturers: null, classes: [24, '29'],
      minRodExit: '15', minThrustToWeight: {}, minApogee: 100, maxApogee: null,
      autoDelay: 'false', includeOOP: null }));
    mount();
    expect(host.textContent).toMatch(/[1-9]\d* candidate motors/);
    const oop = [...host.querySelectorAll('label')].find((el) => el.textContent?.includes('include OOP'))
      ?.querySelector('input');
    expect(oop).toBeTruthy();
    act(() => { oop!.click(); });
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
      manufacturers: [], classes: [], minRodExit: null, minThrustToWeight: null,
      minApogee: 100, maxApogee: null, autoDelay: true, includeOOP: true, impulse: [],
    });
  });

  it('switches candidate and exclusion counts with the selected mount limit', () => {
    const pool = [
      { ...labelMotor('E25'), delays: '4,6' },
      { ...labelMotor('E30'), length: 90, delays: '4,6,8' },
    ];
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(pool);
    const boundary = pool[0]!.length / 1000;
    mount({}, { mounts: [
      { ...MOUNTS[0]!, maxMotorLengthM: 0 },
      { ...MOUNTS[0]!, id: 'pod', label: 'Pod', maxMotorLengthM: boundary },
    ] });
    const counts = () => host.querySelector('.motor-load-row')!.textContent!;
    expect(counts()).toContain('0 candidate motors');
    expect(counts()).toContain('2 excluded');
    const select = [...host.querySelectorAll('select')].find((el) => [...el.options].some((o) => o.value === 'pod'))!;
    act(() => { select.value = 'pod'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(counts()).toContain('2 candidate motors'); // both versions at the exact length limit
    expect(counts()).toContain('1 excluded');
  });

  it('says nothing about the time step at the default', () => {
    mount();
    expect(host.querySelector('.field-caution')).toBeNull();
  });

  // A stage whose RASAero-stated launch weight still holds an unidentified
  // motor (services/statedLaunchWeight.ts). The design page takes that weight
  // out the moment a motor is assigned; this dialog cannot — it does not know
  // what the named motor weighs, each candidate would need a different
  // subtraction, and the rocket is built once. So it is SAID (2026-09-08, from
  // review), the same treatment the stripped nozzle gets above it.
  it('says nothing about a stage weight on a design with no such mark', () => {
    mount();
    expect(host.querySelector('.batch-included-motor')).toBeNull();
  });

  it('warns that every row is heavy when the swept stage still holds a stated motor', () => {
    const marked: RocketTree = {
      ...TREE,
      components: [{
        ...TREE.components[0]!,
        overrideMass: 2,
        overrideSubcomponentsMass: true,
        overrideIncludesMotor: 'N5800-CS',
      }],
    };
    mount({}, { tree: marked });
    const note = host.querySelector('.batch-included-motor');
    expect(note, 'the stage-weight note').toBeTruthy();
    expect(note!.textContent).toContain('N5800-CS');
    expect(note!.textContent).toContain("each flight will carry that motor's weight as well as the motor it flies");
    expect(note!.textContent).toContain('The flights will be too heavy: apogee and rod-exit speed usually read low, '
      + 'and the stability margin usually reads higher than the rocket really has.');
    expect(note!.textContent).toContain('Browse motors / import EX (.eng, .rse, .txt)…');
    expect(note!.textContent).toContain('takes that motor’s weight out of the stated launch weight');
  });

  // v0.118: the weighed pad mass rides on the one motor it was weighed with,
  // and the note under the candidates row says which row that is. The weighed
  // motor is taken from the SHIPPED catalogue through the dialog's own default
  // filter (every manufacturer, in-production, 24 mm bore, no length cap), so
  // a weekly motors refresh that drops one motor cannot fail this gate — only
  // an empty 24 mm catalogue could, and then the dialog itself is broken. The
  // J540R is 54 mm and never fits a 24 mm mount. App hands `name` over already
  // delay-stripped (its baseLabel), so the note must never grow a "-7" of its own.
  const first = sortMotors(filterMotors({
    manufacturers: new Set(), classes: new Set(), boreMm: 24, includeOOP: false, text: '',
  }, MOTOR_DB), 'totImpulseNs', -1)[0]!;
  const WEIGHED: BatchWeighed = {
    mountId: 'mount', identity: candidateIdentity(first), pinned: false, name: first.commonName,
    perMotorShiftKg: 0.0455, deltaKg: 0.182,
  };

  it('the note names the weighed motor without its delay suffix and its hardware when the target is the weighed mount and a candidate matches', () => {
    expect(first).toBeDefined();
    mount();
    expect(host.querySelector('.batch-weighed')).toBeNull();
    mount({}, { weighed: WEIGHED });
    const text = host.querySelector('.batch-weighed')?.textContent ?? '';
    expect(text).toBe(`Next sweep: Weighed pad mass: ${first.commonName} flies with 182 g (6.42 oz) of hardware (adapter, retainer, closure), as on the design page — expect its apogee to read a little lower than another candidate of the same impulse. Every other candidate flies at its catalogue weight; only that motor was weighed.`);
    expect(text).not.toMatch(new RegExp(`${first.commonName}-\\d`));
  });

  it('the note says the weighed motor is not among the candidates when none matches', () => {
    mount({}, { weighed: { ...WEIGHED, identity: 'AeroTech/J540R', name: 'J540R' } });
    expect(host.querySelector('.batch-weighed')?.textContent).toBe(
      'Next sweep: Weighed pad mass: J540R, the motor it was weighed with, is not among these candidates, so every row flies at its catalogue weight.');
  });

  it('the note says the weighed mount keeps its hardware when another mount is the target', () => {
    const mounts: BatchMountOption[] = [
      ...MOUNTS,
      { id: 'centre', label: 'Centre 29 mm', diameterMm: 29, motorCount: 1, maxMotorLengthM: null },
    ];
    mount({}, { mounts, weighed: { ...WEIGHED, mountId: 'centre' } });
    expect(host.querySelector('.batch-weighed')?.textContent).toBe(
      `Next sweep: Weighed pad mass: ${first.commonName} on Centre 29 mm keeps its 182 g (6.42 oz) of hardware in every flight; the candidates on this mount fly at their catalogue weight.`);
  });

  it('the note never names a mount "undefined" when the weighed one is not among the options (audit 2026-09-30)', () => {
    // App offers every mount in the tree and weighs on one of them, so today
    // it always finds the label; the dialog read it with `?.label` all the
    // same, and printed "on undefined" for a weighed mount it was not handed.
    mount({}, { weighed: { ...WEIGHED, mountId: 'gone' } });
    expect(host.querySelector('.batch-weighed')?.textContent).toBe(
      `Next sweep: Weighed pad mass: ${first.commonName} on another mount keeps its 182 g (6.42 oz) of hardware in every flight; the candidates on this mount fly at their catalogue weight.`);
  });

  /**
   * THE SWEEP FLIES PUBLISHED CURVES (2026-09-08). The design's nozzle exit
   * diameter now buys thrust as well as trimming base drag, and the batch
   * builds ONE rocket and swaps candidates onto it - so the design's nozzle
   * would be credited to every motor in the list (about +18 % of thrust on a
   * 100 N H at a 10 kPa mean deficit with a 1.875 in exit). It is stripped,
   * and the note says so, because it means the design's own motor reads a
   * little lower here than on the design page.
   */
  const NOZZLE_TREE: RocketTree = {
    ...TREE,
    components: [{ ...TREE.components[0]!, nozzleExitDiameter: 0.0215 }],
  };

  it('says nothing about a nozzle when the design has none', () => {
    mount();
    expect(host.querySelector('.batch-nozzle')).toBeNull();
  });

  /**
   * THE NOTE NOW SAYS THE OPPOSITE, because the behaviour is the opposite.
   * It used to warn that the sweep dropped the nozzle and so read LOWER than
   * the design page; each candidate now flies its own published exit, so the
   * note's job is to explain the PARTIAL coverage instead — about a third of a
   * 54 mm sweep has a published exit and the rest do not.
   */
  it('describes the typed exit as a setting for the next sweep', () => {
    mount({}, { tree: NOZZLE_TREE });
    const text = host.querySelector('.batch-nozzle')?.textContent ?? '';
    expect(text).toContain('Next sweep: Typed nozzle exit under Sustainer');
    expect(text).toContain('This setting applies only to rows that fly the motor loaded on every target mount, and none is loaded.');
    // The old claim must be gone, not merely softened.
    expect(text).not.toContain('reads LOWER here');
    expect(text).not.toContain("does not apply this design's nozzle");
  });

  it('previews a typed exit for candidates matching an unresolved motor with its own exit', () => {
    mount({}, { tree: NOZZLE_TREE, unmatchedRefs: { mount: { designation: 'E20', statedNozzleExitM: 0.015 } } });
    expect(host.querySelector('.batch-nozzle')?.textContent)
      .toContain('This setting applies to rows that match the file’s motor and its stated exit on every target mount.');
  });

  it('is silent under Classic EB, where neither half of the nozzle is live', () => {
    mount({}, { tree: NOZZLE_TREE });
    expect(host.querySelector('.batch-nozzle')).not.toBeNull();
    const select = [...host.querySelectorAll('select')]
      .find((el) => [...el.options].some((o) => o.value === 'eb'))!;
    act(() => {
      select.value = 'eb';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.querySelector('.batch-nozzle')).toBeNull();
  });

  // The weighed-mass note and the nozzle note are separate facts about the
  // same sweep; either can be present without the other.
  it('shows both notes at once without one swallowing the other', () => {
    mount({}, { tree: NOZZLE_TREE, weighed: WEIGHED });
    expect(host.querySelector('.batch-weighed')).not.toBeNull();
    expect(host.querySelector('.batch-nozzle')).not.toBeNull();
  });

  // The launch panel's caution is per flight; a batch pays that cost once per
  // CANDIDATE, so the dialog must state the total the user actually faces.
  it('cautions on a fine step, scaled to the whole candidate list', () => {
    mount({ timeStepS: 0.01 });
    const el = host.querySelector('.field-caution');
    expect(el).not.toBeNull();
    const text = el!.textContent ?? '';
    expect(text).toMatch(/finer than the 0\.05 s default/);
    // Batch wording, not the launch panel's per-flight wording.
    expect(text).toMatch(/whole batch — \d+ flights/);
    expect(text).not.toMatch(/per flight/);
  });
});

/**
 * Owner report, 2026-09-01b: *"'batch simulate motors' appears to be broken,
 * when I click the button, nothing happens."*
 *
 * It was not broken. The button was DISABLED — his design is staged, and batch
 * across stages is his own 2026-07-03 ruling because the combinations explode.
 * A disabled button gives no feedback when clicked, and the tooltip named only
 * ONE of the three reasons the button can be off, so the other two showed the
 * button's ENABLED description and then did nothing.
 */
describe('batchUnavailableReason', () => {
  const ok = { built: true, hasMount: true, isStaged: false };

  it('is null when batch simulation is available', () => {
    expect(batchUnavailableReason(ok)).toBeNull();
  });

  it('explains a staged rocket', () => {
    expect(batchUnavailableReason({ ...ok, isStaged: true }))
      .toBe('the motor combinations explode on a staged rocket');
  });

  it('explains a rocket with no motor mount', () => {
    // This case used to show the ENABLED tooltip and then do nothing at all.
    expect(batchUnavailableReason({ ...ok, hasMount: false }))
      .toBe('this rocket has no motor mount');
  });

  it('explains a design that will not build', () => {
    expect(batchUnavailableReason({ ...ok, built: false }))
      .toBe('the design cannot be built, so there is nothing to fly');
  });

  it('gives a reason for EVERY state that disables the button', () => {
    // The property that matters: the button's disabled condition and the
    // explanation are the same expression, so one cannot gain a case the other
    // does not cover. Enumerate all eight combinations.
    for (const built of [true, false]) {
      for (const hasMount of [true, false]) {
        for (const isStaged of [true, false]) {
          const reason = batchUnavailableReason({ built, hasMount, isStaged });
          const shouldBeBlocked = !built || !hasMount || isStaged;
          expect(reason === null, `built=${built} hasMount=${hasMount} isStaged=${isStaged}`)
            .toBe(!shouldBeBlocked);
          if (reason !== null) expect(reason.length).toBeGreaterThan(10);
        }
      }
    }
  });
});


/**
 * Owner report, 2026-09-01b, after a 226-motor run: *"how does the user know
 * the batch is complete? Once the sims are done, there is no indication to the
 * user that all the simulations have been completed and they can now download
 * the file."*
 *
 * He was right. On completion the progress bar and its "simulating 173/226"
 * line were simply removed and the Stop button turned back into Simulate.
 * A disappearing progress bar is not an announcement.
 */
describe('batchSummary', () => {
  const base = { total: 226, candidates: 226, planned: 226, stopped: false, accepted: 41, errors: 0, downloadable: true };

  it('says the run finished, how many flew, and how many passed', () => {
    expect(batchSummary(base)).toBe(
      'Finished — simulated 226 motors; 41 met your criteria. '
      + 'Download the results as CSV or XLSX above.');
  });

  it('distinguishes a run the user stopped from one that ran out', () => {
    expect(batchSummary({ ...base, stopped: true })).toMatch(/^Stopped early —/);
    expect(batchSummary(base)).toMatch(/^Finished —/);
  });

  it('counts motors the kernel refused, and stays silent when there are none', () => {
    expect(batchSummary({ ...base, errors: 3 })).toContain('3 could not be flown');
    expect(batchSummary(base)).not.toContain('could not be flown');
  });

  it('only points at the download buttons when there is something to download', () => {
    expect(batchSummary({ ...base, downloadable: false })).not.toContain('CSV');
    expect(batchSummary({ ...base, downloadable: false })).toMatch(/criteria\.$/);
  });

  it('says "motor", singular, for one', () => {
    expect(batchSummary({ ...base, total: 1, accepted: 1 })).toContain('simulated 1 motor;');
  });

  /**
   * It counted every sweep in MOTORS (audit 2026-09-30). 20 candidates with
   * "mixed 2+2" fly 210 flights: the button said "Simulate 210 flights" and
   * the finish line "simulated 210 motors", beside a meta line that said "20
   * candidate motors". It now counts in the noun the button used for the sweep.
   */
  it('counts FLIGHTS when a combination mode made the sweep more than its candidates', () => {
    const s = batchSummary({ ...base, total: 210, candidates: 20, planned: 210 });
    expect(s).toBe('Finished — simulated 210 flights; 41 met your criteria. '
      + 'Download the results as CSV or XLSX above.');
    expect(s).not.toContain('motors');
    expect(batchSummary({ ...base, total: 1, candidates: 20, planned: 210, stopped: true }))
      .toContain('simulated 1 flight;');
  });

  it('takes the noun from the sweep, not from how far a stopped one got', () => {
    // A single-motor sweep stopped at 5 is still 5 motors…
    expect(batchSummary({ ...base, total: 5, stopped: true })).toContain('simulated 5 motors;');
    // …and a combination sweep stopped inside its single-motor pass is still
    // 5 flights, the noun its button used.
    expect(batchSummary({ ...base, total: 5, candidates: 20, planned: 210, stopped: true }))
      .toContain('simulated 5 flights;');
  });

  it('S3a-7 counts attempts and successful flights separately, with grouped thousands', () => {
    expect(batchSummary({ ...base, total: 8515, candidates: 130, planned: 8515, accepted: 1203, errors: 1040 }))
      .toBe('Finished — simulated 7,475 flights; 1,203 met your criteria. Tried 8,515 flights, and 1,040 could not be flown. '
        + 'Download the results as CSV or XLSX above.');
  });

  it('S3a-7 counts zero flights when every curve failed to load', () => {
    expect(batchSummary({ ...base, total: 3, accepted: 0, errors: 3, downloadable: false }))
      .toBe('Finished — attempted 3 motors. 0 flew, 0 met your criteria, 3 could not be flown.');
  });

  it('is honest when nothing met the criteria', () => {
    // The case where a user most needs to be told the run is OVER: an empty
    // result table looks exactly like a run that has not started.
    const s = batchSummary({ ...base, accepted: 0 });
    expect(s).toContain('0 met your criteria');
    expect(s).toMatch(/^Finished/);
  });
});

describe('the completion signal is actually wired up', () => {
  // batchSummary is a pure function and easy to test; the thing that broke was
  // that NOTHING told the user the run had ended. Pinning the wording without
  // pinning the wiring would leave that exact hole open, and a mutation that
  // deleted the setFinished call survived the wording tests untouched.
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), './BatchSimulate.tsx'), 'utf8');

  it('raises the signal when the run ends', () => {
    // With the count of old runs the 500-run cap removed saving them (audit
    // 2026-09-22), which the finished line now reports as well — and the sweep
    // as it started, whose noun the line counts in (audit 2026-09-30).
    expect(src).toContain('setFinished({ total: out.length, candidates: candidates.length, planned: totalFlights, stopped,');
  });

  it('clears it when the next run starts, so it cannot go stale', () => {
    expect(src).toContain('setFinished(null);');
  });

  it('renders it once the run is over, through batchSummary', () => {
    expect(src).toContain('{finished && !running && (');
    expect(src).toContain('batchSummary({');
    // Announced to assistive tech too, not just painted on screen.
    expect(src).toContain('role="status"');
  });
});

/**
 * THE HEADLINE BEHAVIOUR OF v0.135, with a test that would fail if it broke.
 *
 * Until v0.135 the sweep stripped the stage nozzle and gave every candidate
 * none, while the Launch button used it — so the same motor gave two different
 * answers in two places (the owner, 2026-09-18). These pin the rule that
 * replaced it. services/batchSweep.test.ts pins that the design's OWN
 * nozzle is still stripped first, which is the 2026-09-08 bug; this one pins
 * what goes back on top.
 */
describe('batchStageExit — the nozzle one candidate flies', () => {
  const IN = 0.0254;
  const base = { count: 1, otherParts: [], typedStageExitM: null, loadedIdOnTarget: undefined };

  it('gives a candidate its own published exit', () => {
    expect(batchStageExit({ ...base, candidateId: 'm1', ownExitM: 2.15 * IN }))
      .toBeCloseTo(2.15 * IN, 12);
  });

  it('gives no nozzle to a candidate the app holds none for', () => {
    // Two thirds of a typical sweep. This is the pre-v0.135 behaviour, kept
    // exactly, for the rows where there is nothing better to do.
    expect(batchStageExit({ ...base, candidateId: 'm1', ownExitM: null })).toBeNull();
  });

  it('sums a cluster by AREA, so four motors is twice one diameter', () => {
    const one = 0.02;
    expect(batchStageExit({ ...base, count: 4, candidateId: 'm1', ownExitM: one }))
      .toBeCloseTo(2 * one, 12);
  });

  it('adds the motors firing on the other mounts', () => {
    // 3-4-5: two mounts at 0.03 and 0.04 give one equivalent of 0.05.
    expect(batchStageExit({
      ...base, candidateId: 'm1', ownExitM: 0.03,
      otherParts: [{ count: 1, exitDiameterM: 0.04 }],
    })).toBeCloseTo(0.05, 12);
  });

  it('returns null when ANY motor on the stage is unknown', () => {
    // A sum short by the motors it could not see is worse than no number: the
    // blank is visible to the user and the short sum is not.
    expect(batchStageExit({
      ...base, candidateId: 'm1', ownExitM: 0.03,
      otherParts: [{ count: 1, exitDiameterM: null }],
    })).toBeNull();
  });

  it('flies YOUR typed exit for the motor you typed it for', () => {
    // The case the database cannot serve — a nozzle machined out by hand is in
    // nobody's drawings. Note it wins even though a published exit exists.
    expect(batchStageExit({
      ...base, candidateId: 'm1', ownExitM: 0.03,
      typedStageExitM: 0.076, loadedIdOnTarget: 'm1',
    })).toBeCloseTo(0.076, 12);
  });

  it('does not lend that typed exit to any other candidate', () => {
    // The whole reason the sweep strips the design's nozzle in the first place.
    expect(batchStageExit({
      ...base, candidateId: 'm2', ownExitM: 0.03,
      typedStageExitM: 0.076, loadedIdOnTarget: 'm1',
    })).toBeCloseTo(0.03, 12);
  });

  it('ignores a typed exit when the mount being swept carries no motor', () => {
    // The natural state while shopping for one: there is no motor for the
    // typed number to belong to, so every row falls back to the database.
    expect(batchStageExit({
      ...base, candidateId: 'm1', ownExitM: 0.03,
      typedStageExitM: 0.076, loadedIdOnTarget: undefined,
    })).toBeCloseTo(0.03, 12);
  });

  /**
   * IMPORTED (EX) MOTORS, by their `ex:` library id (audit 2026-09-22). An EX
   * motor carries `exMotorId` and never `motorId`, and App handed the sweep
   * `meta.motorId` alone — so a loaded EX motor was `undefined` on both sides
   * of this rule: its row never flew the exit typed for it, and on another
   * mount it dropped out of every candidate's stage sum. The rule itself never
   * looked at the id's form, so these held before that fix too: they pin that
   * an ex: id is served like any other. The fix — the ids App hands over — is
   * tested against nozzleFollow in services/batchSweep.test.ts (batchMotorIds),
   * and App handing the dialog those ids in App.render.test.tsx (row 477).
   */
  it('flies the typed exit for the imported motor it was typed for, by its ex: id', () => {
    expect(batchStageExit({
      ...base, candidateId: 'ex:mine', ownExitM: null,
      typedStageExitM: 0.05, loadedIdOnTarget: 'ex:mine',
    })).toBeCloseTo(0.05, 12);
    // …and to no other imported motor.
    expect(batchStageExit({
      ...base, candidateId: 'ex:other', ownExitM: null,
      typedStageExitM: 0.05, loadedIdOnTarget: 'ex:mine',
    })).toBeNull();
  });

  it("sums an imported motor's own file exit into a catalogue candidate's stage", () => {
    // The part list is what the sweep resolves from assignedMotorIds; an ex:
    // id resolves to the exit its own .rse states (nozzleForMotorId).
    expect(batchStageExit({
      ...base, candidateId: 'm1', ownExitM: 0.03,
      otherParts: [{ count: 1, exitDiameterM: 0.04 }],
    })).toBeCloseTo(0.05, 12);
  });
});
