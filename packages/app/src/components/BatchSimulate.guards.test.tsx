// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ComponentNode, MotorSpec, RocketTree } from '@online-openrocket/engine';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { uiToSi } from '../prefs/units.js';
import { DEFAULT_CONDITIONS } from './LaunchPanel.js';
import { BatchSimulate } from './BatchSimulate.js';
import {
  BATCH_CONFIRM_ABOVE_FLIGHTS, BATCH_ESTIMATE_ABOVE_FLIGHTS, BATCH_MAX_FLIGHTS, BATCH_RUN_ANYWAY_ABOVE_FLIGHTS,
  batchEstimate, batchFlightCount, batchMaxCandidates,
} from '../services/batchCriteria.js';
import { policyDelayOptions } from '../services/motorDelayPolicy.js';
import { mixedComboCount, type BatchMountOption } from '../services/batchSweep.js';
import { labelMotor } from '../services/motorLabels.testSupport.js';
import * as batchSweep from '../services/batchSweep.js';
import * as catalogue from './useCatalogue.js';
import { testMotor } from '../services/autoDelay.testSupport.js';

/**
 * Three ways the batch dialog could throw away a sweep or misdescribe one.
 *
 *  - Escape closed a RUNNING batch. The ✕ is disabled and the backdrop inert
 *    while it runs, but useDialog's Escape handler is unconditional, so the
 *    reflex key unmounted the dialog and took the rows — including the
 *    rejected and errored ones, which exist nowhere else — with it.
 *  - The button counted MOTORS while the sweep flew FLIGHTS: 226 against
 *    1,949,476 with "mixed 4+2 / 2+2+2" ticked.
 *  - The progress bar was a bare div: no role, no value, nothing for a screen
 *    reader during a multi-minute run.
 */
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Single-stage design with a SIX-ring cluster mount: the only shape that
 * offers both combination modes, and the one the owner actually flies 4+2 and
 * 2+2+2 on — the configuration whose count the button was misreporting.
 */
const TREE: RocketTree = {
  name: 'Cluster bird',
  components: [{
    type: 'stage', id: 'st0', name: 'Sustainer',
    children: [{
      type: 'bodytube', id: 'bt', length: 0.6,
      children: [{ type: 'innertube', id: 'mount', cluster: '6-ring', length: 0.07 }],
    }],
  }],
};

const MOUNTS: BatchMountOption[] = [
  { id: 'mount', label: '24 mm cluster', diameterMm: 24, motorCount: 6, maxMotorLengthM: null },
];

describe('the batch dialog', () => {
  let host: HTMLDivElement;
  /** Text in any alert region: the regions stay mounted, empty, between messages. */
  const alertTexts = () => [...host.querySelectorAll('[role="alert"]')].map((a) => a.textContent ?? '').filter(Boolean);
  let root: Root;
  let closes: number;

  beforeEach(() => {
    localStorage.clear();
    // These guards exercise mounted UI, not thousands of real kernel flights.
    vi.spyOn(batchSweep, 'runBatchSweep').mockResolvedValue({ rows: [], stopped: false });
    closes = 0;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const mount = (
    tree: RocketTree = TREE, mounts: BatchMountOption[] = MOUNTS,
    others: { assignedMotors?: Record<string, MotorSpec>; assignedAutoDelays?: Record<string, boolean> } = {},
  ) => act(() => root.render(
    <PrefsProvider>
      <BatchSimulate
        tree={tree}
        info={{} as never}
        mounts={mounts}
        initialMountId="mount"
        assignedMountMotors={{}} assignedMotors={others.assignedMotors ?? {}} assignedMotorIds={{}} assignedIgnitions={{}}
        assignedAutoDelays={others.assignedAutoDelays}
        launch={DEFAULT_CONDITIONS}
        rocketName="Cluster bird"
        onRunsChange={() => {}}
        onClose={() => { closes++; }}
      />
    </PrefsProvider>,
  ));

  const escape = () => act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  it.each(['km', 'mi'])('S3a-5 keeps refused apogee overflows visible in %s and preserves the committed criteria', (unit) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { distance: unit } }));
    mount();
    for (const label of ['Minimum', 'Maximum']) {
      const input = host.querySelector(`input[aria-label="${label} apogee (${unit})"]`) as HTMLInputElement;
      const type = (value: string) => act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => input.focus());
      type('2');
      act(() => input.blur());
      act(() => input.focus());
      type('7');
      type('1e306');
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.className).toBe('num-invalid');
      act(() => input.blur());
      expect(input.value).toBe('1e306');
      expect(primary().disabled).toBe(true);
      const criterion = label === 'Minimum' ? 'minApogee' : 'maxApogee';
      expect(JSON.parse(localStorage.getItem(CRITERIA_KEY)!)[criterion]).toBe(uiToSi('altitude', unit, 2));
      act(() => input.focus());
      type('3');
      expect(input.hasAttribute('aria-invalid')).toBe(false);
      act(() => input.blur());
      expect(input.value).toBe('3');
      act(() => input.focus());
      type('');
      act(() => input.blur());
      expect(input.value).toBe('');
      expect(primary().disabled).toBe(false);
    }
  });

  it('S3a-5 does not keep the first digits of a refused limit', () => {
    localStorage.setItem(CRITERIA_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(CRITERIA_KEY) ?? '{}'), minRodExit: 15 }));
    mount();
    const input = host.querySelector<HTMLInputElement>('#batch-rod')!;
    const type = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const stored = () => JSON.parse(localStorage.getItem(CRITERIA_KEY)!).minRodExit as number;
    const before = stored();
    act(() => input.focus());
    type('1');
    type('1oops');
    act(() => input.blur());
    expect(input.value).toBe('1oops');
    expect(primary().disabled).toBe(true);
    expect(stored()).toBeCloseTo(before, 9);
  });

  it('S3a-5 shows the value in force again when a unit change makes a refused text readable', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { distance: 'km' } }));
    mount();
    const box = () => host.querySelector<HTMLInputElement>('#batch-min')!;
    act(() => box().focus());
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box(), '1e306');
      box().dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => box().blur());
    if (box().getAttribute('aria-invalid') !== 'true') throw new Error('1e306 km is not a height in metres');
    const chip = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'km') && [...s.options].some(o => o.value === 'm'))!;
    act(() => { chip.value = 'm'; chip.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(box().value).toBe('');
    expect(JSON.parse(localStorage.getItem(CRITERIA_KEY) ?? '{}').minApogee ?? null).toBeNull();
  });

  /** The rocket Icon renders before the label, so the text has a leading space. */
  const primaryText = () => (primary().textContent ?? '').trim();
  const primary = () => Array.from(host.querySelectorAll('button'))
    .find((b) => /^(Simulate|Yes —)/.test((b.textContent ?? '').trim())) as HTMLButtonElement;

  it.each(['batch-rod', 'batch-thrust', 'batch-min', 'batch-max'])(
    'S3a-5 keeps the invalid draft in %s when focus moves to Simulate', async id => {
      mount();
      const input = id === 'batch-thrust' ? [...host.querySelectorAll('label')]
        .find(label => label.textContent?.startsWith('Min thrust:weight'))!.querySelector('input')!
        : host.querySelector<HTMLInputElement>(`#${id}`)!;
      const type = (value: string) => act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => input.focus());
      type('1');
      type('1oops');
      act(() => input.blur());
      expect(input.value).toBe('1oops');
      expect(alertTexts().join(' ')).toContain('Correct the highlighted acceptance criteria before starting Batch.');
      expect(primary().disabled).toBe(true);
      await act(async () => primary().click());
      expect(batchSweep.runBatchSweep).not.toHaveBeenCalled();
      act(() => input.focus());
      type('2');
      act(() => input.blur());
      expect(primary().disabled).toBe(false);
      await act(async () => primary().click());
      expect(batchSweep.runBatchSweep).toHaveBeenCalledOnce();
    },
  );

  /** A combination-mode checkbox, by the words on its label. */
  const box = (words: string) => Array.from(host.querySelectorAll('label'))
    .find((l) => (l.textContent ?? '').includes(words))
    ?.querySelector('input') as HTMLInputElement;
  /** 3+3 halves: n(n−1)/2 extra flights, inside the memory cap for the bundled DB. */
  const halvesBox = () => box('mixed 3+3');
  /** 4+2 / 2+2+2: n(n+1)(n+2)/6 − n extra — the one that explodes, past the cap. */
  const pairsBox = () => box('mixed 4+2');

  it('Escape closes an IDLE dialog — the behaviour that must survive the guard', () => {
    mount();
    escape();
    expect(closes).toBe(1);
  });

  it('the progress bar carries a role and a value', () => {
    // No sweep is running here, so the bar is absent; what this pins is that
    // when it exists it is a progressbar and not a bare div. The wiring test
    // below is what proves the attributes are on the element itself.
    mount();
    expect(host.querySelector('.batch-progress')).toBeNull();
    // The live region, however, must exist BEFORE the run starts — a polite
    // region inserted with its text already in place is not announced.
    const live = host.querySelector('.sr-only[aria-live="polite"]');
    expect(live).not.toBeNull();
    expect(live!.textContent).toBe('');
  });

  /** How many candidates the bundled catalog offers this 24 mm mount — the count the button names. */
  const candidateCount = () => Number(/^Simulate ([\d,]+) motors?/.exec(primaryText())![1]!.replace(/,/g, ''));
  const en = (n: number) => n.toLocaleString('en-US');

  it('the primary button names flights, not motors, once combinations are on', () => {
    mount();
    const n = candidateCount();
    expect(n).toBeGreaterThan(0);
    act(() => { halvesBox().click(); });
    // The button used to keep saying "Simulate <n> motors" while the sweep
    // flew n + n(n−1)/2 — the meta line beside it already said the truth.
    expect(primaryText()).toMatch(new RegExp(`^Simulate ${en(n + mixedComboCount(n, 2))} flights · about \\d`));
  });

  it('says how long the sweep will take, beside the count', () => {
    mount();
    const n = candidateCount();
    expect(n).toBeGreaterThan(BATCH_ESTIMATE_ABOVE_FLIGHTS);
    // At the dialog's default (optimal delay on: every flight searches) and the default step.
    expect(primaryText()).toBe(`Simulate ${en(n)} motors · ${batchEstimate({ flights: n, solverFlights: n })}`);
    act(() => { halvesBox().click(); });
    const total = n + mixedComboCount(n, 2);
    expect(primaryText()).toBe(`Simulate ${en(total)} flights · ${batchEstimate({ flights: total, solverFlights: total })}`);
    // Unticking "optimal delay per motor" is a third of the pace, and the
    // estimate follows it. Here no flight searches: this design has no
    // recovery device to wait for a motor's charge, and every motor on the
    // mount lists a delay.
    act(() => { box('optimal delay per motor').click(); });
    expect(primaryText()).toBe(`Simulate ${en(total)} flights · ${batchEstimate({ flights: total, solverFlights: 0 })}`);
  });

  /**
   * One 38 mm mount and a side mount, and a parachute that waits for the
   * motor's charge: a legacy plugged listing without a fixed policy can still
   * search for a delay with "optimal delay per motor" unticked.
   */
  const CHUTE_TREE: RocketTree = {
    name: 'Chute bird',
    components: [{
      type: 'stage', id: 'st0', name: 'Sustainer',
      children: [{
        type: 'bodytube', id: 'bt', length: 0.8,
        children: [
          { type: 'innertube', id: 'mount', length: 0.35, motorMount: true, outerRadius: 0.0195, thickness: 0.0005 },
          { type: 'innertube', id: 'side', length: 0.2, motorMount: true, outerRadius: 0.0125, thickness: 0.0005 },
          { type: 'parachute', id: 'chute', name: 'Main' } as ComponentNode,
        ],
      }],
    }],
  };
  const CHUTE_MOUNTS: BatchMountOption[] = [
    { id: 'mount', label: '38 mm mount', diameterMm: 38, motorCount: 1, maxMotorLengthM: null },
    { id: 'side', label: 'Side mount', diameterMm: 24, motorCount: 1, maxMotorLengthM: null },
  ];
  // Legacy reload listings supply the 120 searches. The 120 fixed rows
  // contribute two flights apiece without a search.
  const chuteCatalogue = (pluggedSingleUse: boolean) => Array.from({ length: 240 }, (_, i) => ({
    ...labelMotor(`F${i + 1}`), delays: i < 120 ? 'P' : '3,5',
    type: i < 120 && !pluggedSingleUse ? 'reload' : 'SU',
  }));
  const chuteFlights = 360;
  const chuteSearches = 120;
  const useChuteCatalogue = (pluggedSingleUse = false) =>
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(chuteCatalogue(pluggedSingleUse));

  it.each([
    { flights: 2, searching: 1 },
    { flights: 2, searching: 2 },
    { flights: 2, searching: 0 },
    { flights: 2400, searching: 1200 },
  ])('R4-1 describes $searching of $flights delay searches and prices that same subset', ({ flights, searching }) => {
    const template = labelMotor('F99');
    const candidates = Array.from({ length: flights }, (_, i) => ({
      ...template, motorId: `r4-${i}`, delays: i < searching ? '' : '5',
    }));
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(candidates);
    const tree = structuredClone(CHUTE_TREE);
    const chute = tree.components[0]!.children![0]!.children!.find(n => n.id === 'chute')!;
    chute.deployEvent = 'apogee';
    mount(tree, CHUTE_MOUNTS);
    act(() => { box('optimal delay per motor').click(); });
    const meta = [...host.querySelectorAll('.motor-db-meta')]
      .find(node => node.textContent?.includes('candidate motors'))!.textContent!;
    expect(meta).toContain(`${flights} candidate motors`);
    if (searching === flights) {
      expect(meta).toContain('Every flight searches for a delay (probe count varies)');
    } else if (searching > 0) {
      expect(meta).toContain(searching === 1
        ? '1 of 2 flights searches for a delay (probe count varies)'
        : `${en(searching)} of ${en(flights)} flights search for a delay (probe count varies)`);
      expect(meta).not.toContain('Every flight searches');
    } else {
      expect(meta).not.toContain('for a delay (probe count varies)');
    }
    const estimate = batchEstimate({ flights, solverFlights: searching });
    expect(primaryText()).toBe(`Simulate ${en(flights)} motors${estimate ? ` · ${estimate}` : ''}`);
    if (flights > BATCH_ESTIMATE_ABOVE_FLIGHTS && searching > 0 && searching < flights) {
      expect(estimate).not.toBe(batchEstimate({ flights, solverFlights: 0 }));
      expect(estimate).not.toBe(batchEstimate({ flights, solverFlights: flights }));
    }
  });

  it('prices a flight that still searches for its delay, "optimal delay per motor" unticked, at the solver’s pace', () => {
    useChuteCatalogue();
    mount(CHUTE_TREE, CHUTE_MOUNTS);
    expect(host.textContent).not.toContain('Use all');
    act(() => { box('optimal delay per motor').click(); });
    const { flights: n, solverFlights: searching } = { flights: chuteFlights, solverFlights: chuteSearches };
    expect(primaryText()).toBe(`Simulate ${en(n)} motors · ${batchEstimate({ flights: n, solverFlights: searching })}`);
    // Every flight at a fixed delay reads shorter, which is what it said.
    expect(batchEstimate({ flights: n, solverFlights: searching }))
      .not.toBe(batchEstimate({ flights: n, solverFlights: 0 }));
  });

  it('prices plugged-only single-use candidates as fixed flights', () => {
    useChuteCatalogue(true);
    mount(CHUTE_TREE, CHUTE_MOUNTS);
    act(() => { box('optimal delay per motor').click(); });
    expect(primaryText()).toBe(`Simulate ${en(chuteFlights)} motors · ${batchEstimate({ flights: chuteFlights, solverFlights: 0 })}`);
  });

  it('prices every flight as searching while a motor on another mount is on Auto, which is solved on each', () => {
    useChuteCatalogue();
    mount(CHUTE_TREE, CHUTE_MOUNTS, { assignedMotors: { side: testMotor().spec }, assignedAutoDelays: { side: true } });
    act(() => { box('optimal delay per motor').click(); });
    const n = chuteFlights;
    expect(primaryText()).toBe(`Simulate ${en(n)} motors · ${batchEstimate({ flights: n, solverFlights: n })}`);
  });

  it('does not count the batch mount’s own motor on Auto as another mount’s: its candidates replace it', () => {
    // The motor loaded in the mount the batch sweeps is swapped out for each
    // candidate, so its Auto delay is never solved; only ANOTHER mount's is.
    useChuteCatalogue();
    mount(CHUTE_TREE, CHUTE_MOUNTS, { assignedMotors: { mount: testMotor().spec }, assignedAutoDelays: { mount: true } });
    act(() => { box('optimal delay per motor').click(); });
    const n = chuteFlights;
    const searching = chuteSearches;
    expect(batchEstimate({ flights: n, solverFlights: searching }), 'the two prices differ on this mount')
      .not.toBe(batchEstimate({ flights: n, solverFlights: n }));
    expect(primaryText()).toBe(`Simulate ${en(n)} motors · ${batchEstimate({ flights: n, solverFlights: searching })}`);
  });

  const seedMediumSweep = () => vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(
    Array.from({ length: 130 }, (_, i) => labelMotor(`F${i + 1}`)),
  );

  it('asks a second time before a sweep past the second-ask threshold, and does not start on the first click', () => {
    seedMediumSweep();
    mount();
    const n = candidateCount();
    act(() => { halvesBox().click(); });
    // 3+3 on this mount's candidates sits between the two thresholds.
    const total = n + mixedComboCount(n, 2);
    expect(total).toBeGreaterThan(BATCH_CONFIRM_ABOVE_FLIGHTS);
    expect(total).toBe(8515);

    act(() => { primary().click(); });
    // Armed, not started: the alert is up, the Stop button is not, and the
    // button now names the count it is asking about.
    expect(host.querySelector('.batch-confirm-alert[role="alert"]')?.textContent ?? '').toContain('very long run');
    expect(Array.from(host.querySelectorAll('button')).some((b) => b.textContent === 'Stop'))
      .toBe(false);
    expect(primaryText()).toMatch(new RegExp(`^Yes — fly ${en(total)} flights · about \\d`));
  });

  it('disarms when the sweep shrinks again', () => {
    seedMediumSweep();
    mount();
    act(() => { halvesBox().click(); });
    act(() => { primary().click(); });
    expect(primaryText()).toContain('Yes —');
    act(() => { halvesBox().click(); });
    expect(alertTexts()).toEqual([]);
    expect(primaryText()).toContain('motors');
  });

  it('opens confirmation above 20,000 flights, cancels without starting, and starts only with Run anyway', async () => {
    // Tier 0 rows 180/182 add a flight candidate per sold F25W and F52T delay.
    const adjustable = Array.from({ length: 58 }, (_, i) => ({
      ...labelMotor(`F${i + 1}-Fixture`, 'AeroTech'), diameter: 29, type: 'reload' as const, delays: '5,7',
    }));
    const fixed = [
      { ...labelMotor('F25W', 'AeroTech'), diameter: 29 },
      { ...labelMotor('F52T', 'AeroTech'), diameter: 29, type: 'reload' as const },
    ];
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([...adjustable, ...fixed]);
    const n = adjustable.length + fixed.reduce((count, motor) => count + policyDelayOptions(motor).length, 0);
    const flights = batchFlightCount(n, [3]);
    expect(flights).toBeGreaterThan(BATCH_RUN_ANYWAY_ABOVE_FLIGHTS);
    expect(flights).toBeLessThanOrEqual(BATCH_MAX_FLIGHTS);
    const sweep = vi.mocked(batchSweep.runBatchSweep);
    localStorage.setItem(CRITERIA_KEY, JSON.stringify({ manufacturers: ['AeroTech'], classes: [29] }));
    mount(TREE, [{ ...MOUNTS[0]!, label: '29 mm cluster', diameterMm: 29 }]);
    act(() => { pairsBox().click(); });
    expect(primaryText()).toContain(`${en(flights)} flights`);
    expect(primary().disabled).toBe(false);
    const modal = () => host.querySelector('[role="dialog"][aria-label="Run a large batch?"]');
    const action = (name: string) => Array.from(modal()!.querySelectorAll('button'))
      .find(b => b.textContent === name)!;
    const click = async (button: HTMLButtonElement) => { await act(async () => { button.click(); }); };

    await click(primary());
    expect(modal()).not.toBeNull();
    // The dialog's description is its warning, which is no alert of its own (row 113 (c)).
    const warning = document.getElementById(modal()!.getAttribute('aria-describedby') ?? '');
    expect(modal()!.contains(warning)).toBe(true);
    expect(warning!.hasAttribute('role')).toBe(false);
    expect(warning!.textContent)
      .toContain(`${en(flights)} flights is a very long run \u2014 ${batchEstimate({ flights, solverFlights: flights })}`);
    expect(sweep).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(action('Cancel'));
    await click(action('Cancel'));
    expect(modal()).toBeNull();
    expect(sweep).not.toHaveBeenCalled();
    expect(closes).toBe(0);

    const rod = host.querySelector<HTMLInputElement>('#batch-rod')!;
    act(() => rod.focus());
    // Simulate an edit arriving as Run anyway is being clicked.
    await click(primary());
    const staleProceed = action('Run anyway');
    act(() => {
      rod.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(rod, 'oops');
      rod.dispatchEvent(new Event('input', { bubbles: true }));
      rod.blur();
    });
    expect(modal()).toBeNull();
    await click(staleProceed);
    expect(sweep).not.toHaveBeenCalled();
    act(() => {
      rod.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(rod, '');
      rod.dispatchEvent(new Event('input', { bubbles: true }));
      rod.blur();
    });

    await click(primary());
    expect(modal()).not.toBeNull();
    await click(primary());
    expect(sweep).not.toHaveBeenCalled();
    let finish!: () => void;
    sweep.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ rows: [], stopped: false }); }));
    const proceed = action('Run anyway');
    proceed.focus();
    await click(proceed);
    expect(modal()).toBeNull();
    expect(document.activeElement === [...host.querySelectorAll('button')].find(b => b.textContent === 'Stop')).toBe(true);
    expect(sweep).toHaveBeenCalledOnce();
    const input = sweep.mock.calls[0]![0];
    expect(batchFlightCount(input.candidates.length, input.splits!.map(split => split.mountIds.length)))
      .toBe(flights);
    for (const motor of fixed) {
      expect(input.candidates.filter(m => m.motorId === motor.motorId).map(m => m.batchDelay))
        .toEqual(policyDelayOptions(motor));
    }
    await act(async () => finish());
  });

  it('refuses a sweep past the cap — says why and how to narrow it, and never starts it', () => {
    mount();
    const n = candidateCount();
    act(() => { pairsBox().click(); });
    // The 4+2 / 2+2+2 split is the one that explodes: n(n+1)(n+2)/6 − n.
    const total = n + mixedComboCount(n, 3);
    expect(total).toBeGreaterThan(BATCH_MAX_FLIGHTS);
    // The button still names the count and the time it would take…
    expect(primaryText()).toMatch(new RegExp(`^Simulate ${en(total)} flights · about \\d`));
    // …but will not start it, and the reason is on screen, not in a tooltip.
    expect(primary().disabled).toBe(true);
    const said = host.querySelector('.batch-refused-alert[role="alert"]')?.textContent ?? '';
    expect(host.querySelector('.batch-refused')!.classList.contains('message-danger')).toBe(true);
    expect(said).toContain(`${en(total)} flights is more than one batch will fly: the most is ${en(BATCH_MAX_FLIGHTS)}`);
    expect(said).toContain('Untick mixed 4+2 / 2+2+2');
    expect(said).toContain(`down to ${batchMaxCandidates([3])} or fewer`);
    act(() => { primary().click(); });
    expect(primaryText()).not.toContain('Yes —');
    expect(Array.from(host.querySelectorAll('button')).some((b) => b.textContent === 'Stop')).toBe(false);
    // Unticked, the sweep is back within the cap and the button with it.
    act(() => { pairsBox().click(); });
    expect(primary().disabled).toBe(false);
    expect(alertTexts()).toEqual([]);
  });

  /** The refusal's sentence, or '' when the sweep is not refused. */
  const refusedText = () => host.querySelector('.batch-refused')?.textContent ?? '';

  it('with both boxes ticked, names only the one whose unticking brings the sweep under the cap', () => {
    // Tier 0 rows 180/182 moved the live 24 mm catalogue past the 3+3 cap.
    const n = batchMaxCandidates([2]);
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(
      Array.from({ length: n }, (_, i) => labelMotor(`F${i + 1}`)),
    );
    mount();
    expect(candidateCount()).toBe(n);
    act(() => { halvesBox().click(); });
    act(() => { pairsBox().click(); });
    expect(refusedText()).toContain(`${en(batchFlightCount(n, [2, 3]))} flights`);
    expect(refusedText()).toContain('Untick mixed 4+2 / 2+2+2, or bring the candidates down to '
      + `${batchMaxCandidates([2, 3])} or fewer`);
    // Unticking 3+3 alone leaves the split that explodes: still refused.
    expect(refusedText()).not.toContain('Untick mixed 3+3');
    act(() => { halvesBox().click(); });
    expect(primary().disabled).toBe(true);
    // Keeping only 3+3 takes the same catalogue under the cap.
    act(() => { halvesBox().click(); pairsBox().click(); });
    expect(primary().disabled).toBe(false);
    expect(refusedText()).toBe('');
  });

  /** A 4-ring: its one combination box is "mixed 2+2". */
  const fourRing = (diameterMm: number): [RocketTree, BatchMountOption[]] => [{
    name: 'Four bird',
    components: [{
      type: 'stage', id: 'st0', name: 'Sustainer',
      children: [{
        type: 'bodytube', id: 'bt', length: 0.6,
        children: [{ type: 'innertube', id: 'mount', cluster: '4-ring', length: 0.07 }],
      }],
    }],
  }, [{ id: 'mount', label: `${diameterMm} mm 4-ring`, diameterMm, motorCount: 4, maxMotorLengthM: null }]];
  const CRITERIA_KEY = 'online-openrocket.batch-criteria.v1';

  it('offers unticking include OOP only when that alone brings the sweep under the cap', () => {
    // On 38 mm both the OOP-inclusive and production-only sweeps exceed 50,000.
    localStorage.setItem(CRITERIA_KEY, JSON.stringify({ includeOOP: true }));
    mount(...fourRing(38));
    act(() => { box('mixed 2+2').click(); });
    expect(refusedText()).toContain('flights is more than one batch will fly');
    expect(refusedText()).not.toContain('include OOP');
    // And rightly: unticked, the sweep is still refused.
    act(() => { box('include OOP').click(); });
    expect(primary().disabled).toBe(true);
  });

  it('counts what unticking include OOP leaves through the same filters, makers that stop applying included', () => {
    // Kosdon, Ellis and KBA are all out of production at 54 mm. Unticked, the
    // stored makers no longer apply and the sweep widens to every motor in
    // production: unticking does not shrink this sweep, it grows it.
    localStorage.setItem(CRITERIA_KEY, JSON.stringify({ includeOOP: true, manufacturers: ['Kosdon', 'Ellis', 'KBA'] }));
    mount(TREE, [{ ...MOUNTS[0]!, label: '54 mm cluster', diameterMm: 54 }]);
    /** The meta line's "<n> candidate motors". */
    const metaCount = () => Number(/(\d+) candidate motors/.exec(host.textContent ?? '')![1]);
    act(() => { pairsBox().click(); });
    const before = metaCount();
    expect(batchFlightCount(before, [3])).toBeGreaterThan(BATCH_MAX_FLIGHTS);
    expect(primary().disabled).toBe(true);
    expect(refusedText()).toContain('flights is more than one batch will fly: the most is 50,000');
    expect(refusedText()).not.toContain('include OOP');
    act(() => { box('include OOP').click(); });
    expect(metaCount()).toBeGreaterThan(before);
    expect(primary().disabled).toBe(true);
  });

  it('and offers it when it is enough', () => {
    // 350 candidates with OOP, 300 without: halves cross the 50,000 ceiling.
    vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(Array.from({ length: 350 }, (_, i) => ({
      ...labelMotor(`F${i + 1}`), availability: i < 300 ? 'regular' : 'OOP',
    })));
    localStorage.setItem(CRITERIA_KEY, JSON.stringify({ includeOOP: true }));
    mount(...fourRing(38));
    act(() => { box('mixed 2+2').click(); });
    expect(primary().disabled).toBe(true);
    expect(primaryText()).toContain('61,425 flights');
    expect(refusedText()).toContain('or by unticking include OOP.');
    act(() => { box('include OOP').click(); });
    expect(primary().disabled).toBe(false);
    expect(primaryText()).toContain('45,150 flights');
    expect(refusedText()).toBe('');
  });

  it('allows the former 20,000-flight refusal cases through to confirmation', () => {
    localStorage.setItem(CRITERIA_KEY, JSON.stringify({ includeOOP: true, manufacturers: ['Cesaroni'] }));
    mount(...fourRing(54));
    act(() => { box('mixed 2+2').click(); });
    expect(primary().disabled).toBe(false);
    expect(refusedText()).toBe('');
  });
});

/**
 * The Escape guard and the ARIA attributes are on code paths a unit test
 * cannot reach without flying a real sweep (the dialog only becomes `running`
 * inside start(), which builds an engine handle and simulates). This is the
 * same source-level pinning the completion-signal tests in
 * BatchSimulate.test.tsx use, and for the same reason: a mutation that deleted
 * the guard would otherwise pass everything above.
 */
describe('the running-sweep guards are actually wired up', () => {
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), './BatchSimulate.tsx'), 'utf8');

  it('Escape is routed through the running check, not straight to onClose', () => {
    expect(src).toContain('useDialog(() => { if (!runningRef.current) close(); })');
    expect(src).not.toContain('useDialog(onClose)');
  });

  it('the running flag is mirrored into a ref every render', () => {
    expect(src).toContain('runningRef.current = running;');
  });

  it('the progress bar declares its role and its value', () => {
    expect(src).toContain('role="progressbar"');
    expect(src).toContain('aria-valuenow={progress.done}');
    expect(src).toContain('aria-valuemax={progress.total}');
    expect(src).toContain('aria-label="Batch simulation progress"');
  });
  it('the second ask starts the sweep on the second click', () => {
    expect(src).toContain('if ((runAnyway || !armed) && totalFlights > BATCH_CONFIRM_ABOVE_FLIGHTS)');
    expect(src).toContain('setConfirmedSweep(sweepIdentity);\n                  return;');
    expect(src).toContain('setConfirmedSweep(null);\n                void start(event.currentTarget);');
  });
});
