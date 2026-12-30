// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ComponentNode, MotorSpec, RocketTree } from '@online-openrocket/engine';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { recoveryMassByStage, type RecoveryByStage, type RecoveryMass } from '../services/recoveryMass.js';
import * as presetService from '../services/presets.js';
import { loadPresets } from '../services/presets.js';
import { DEFAULT_CONDITIONS, type LaunchConditions } from './LaunchPanel.js';
import * as sizingService from '../services/recoverySizing.js';
import { RecoverySizingPanel } from './RecoverySizingPanel.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The owner's Wildman: 8.786 kg under the chute. */
const WILDMAN: RecoveryMass = { state: 'ok', mass: 8.786, multiStage: false };

const tree = (chutes: Partial<ComponentNode>[] = []): RocketTree => ({
  name: 'test',
  components: [{
    type: 'stage', id: 's0', name: 'Sustainer',
    children: [{
      type: 'bodytube', id: 'bt', name: 'Body', length: 1.2,
      outerRadius: 0.077, thickness: 0.001,
      children: chutes.map((c, i) => ({ type: 'parachute', id: `p${i}`, ...c } as ComponentNode)),
    } as ComponentNode],
  } as ComponentNode],
});

describe('RecoverySizingPanel', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    // Warm the lazily-imported catalogue once, so each mount's own load
    // resolves from the module cache instead of racing a 1.3 MB import.
    await loadPresets();
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    // Inches and ft/s, so the copy can be read against the owner's own numbers.
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
      units: { length: 'in', velocity: 'ft/s', mass: 'kg', altitude: 'ft', distance: 'km' },
    }));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const mount = async (over: {
    recovery?: RecoveryMass;
    byStage?: RecoveryByStage;
    tree?: RocketTree;
    deviceMass?: (node: ComponentNode) => number | null;
    launch?: Partial<LaunchConditions>;
    apogeeM?: number;
    deployments?: sizingService.RecoverySizingInput['deployments'];
    boosterApogees?: readonly { stageId?: string; apogee: number | null; highestAltitude?: number }[];
  } = {}) => {
    await act(async () => {
      root.render(
        <PrefsProvider>
          <RecoverySizingPanel
            recovery={over.recovery ?? WILDMAN}
            byStage={over.byStage}
            tree={over.tree ?? tree()}
            apogeeM={over.apogeeM}
            deployments={over.deployments}
            boosterApogees={over.boosterApogees}
            launch={{ ...DEFAULT_CONDITIONS, ...over.launch }}
            deviceMass={over.deviceMass ?? (() => 0.25)}
          />
        </PrefsProvider>,
      );
    });
    // The catalogue is lazily imported and lands in a setState. Flush until it
    // has arrived rather than guessing a number of microtask turns — the
    // dynamic import of a 1.3 MB JSON takes more of them than it looks.
    for (let i = 0; i < 50 && host.textContent?.includes('Looking through'); i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    }
  };

  /** A band heading as it reads: its text, with the unit chip as [the unit it shows]. */
  const headingReading = (el: Element) => [...el.childNodes]
    .map((n) => n.nodeType === 3 ? n.textContent : n instanceof HTMLSelectElement ? `[${n.value}]` : '').join('');

  it('prints whole-foot definitions only for the default band', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
      units: { velocity: 'mph' }, safetyLimits: { maxLandingRate: 8.9408 },
    }));
    await mount();
    const [main, drogue] = [...host.querySelectorAll('.recovery-band-range')];
    expect(headingReading(main!)).toContain('20 [mph]');
    expect(headingReading(main!)).not.toContain('defined as');
    expect(headingReading(drogue!)).toContain('defined as');
  });
  it('uses the same custom landing limit in the disclosure and the main sizing range', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
      units: { velocity: 'ft/s' }, safetyLimits: { maxLandingRate: 25.4 * 0.3048 },
    }));
    await mount();
    expect(host.textContent).toContain('landing 25.4 ft/s (7.742 m/s)');
    const main = host.querySelector('.recovery-band-range')!;
    expect(headingReading(main)).toContain('25.4 [ft/s]');
    expect(headingReading(main)).toContain('7.742 m/s');
  });

  it('shows a tiny custom landing sizing range in ascending order in both units', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
      units: { velocity: 'm/s' }, safetyLimits: { maxLandingRate: 0.068 },
    }));
    await mount();
    const main = host.querySelector('.recovery-band-range')!;
    expect(headingReading(main)).toBe('0.051–0.068 [m/s] (0.167–0.223 ft/s)');
  });

  it('J4 S7b-b1 discloses co-deployed mains without naming either as an existing drogue', async () => {
    await mount({ tree: tree([
      { name: 'First main', diameter: 1, cd: 1, deployEvent: 'apogee' },
      { name: 'Second main', diameter: 0.5, cd: 0.8, deployEvent: 'apogee' },
    ]) });
    expect(host.textContent).toContain('landing parachutes deploy together');
    expect(host.textContent).toContain('combined drag');
    const drogue = host.querySelectorAll('.recovery-band')[1]!;
    expect(drogue.textContent).toContain('there is no drogue parachute');
    expect(drogue.querySelector('.recovery-size-note')!.textContent).not.toContain('Second main');
  });

  it('Dec21:S7b-b3 gives the companion-only drogue rate in the header and the details', async () => {
    await mount({
      tree: tree([
        { name: 'Main', diameter: 0.9, deployEvent: 'altitude', deployAltitude: 200 },
        { name: 'Drogue A', diameter: 0.65, cd: 1.5, deployEvent: 'apogee' },
        { name: 'Drogue B', diameter: 0.65, cd: 1.5, deployEvent: 'apogee' },
      ]),
      recovery: { state: 'ok', mass: 8, multiStage: false },
    });
    const drogue = host.querySelectorAll('.recovery-band')[1]!;
    expect(drogue.textContent).toMatch(/other canopies alone.*52\.6\d* ft\/s/i);
    expect(drogue.querySelector('.recovery-size-line')).toBeNull();
    const toggle = host.querySelector<HTMLButtonElement>('.recovery-sizing button[aria-expanded]')!;
    act(() => toggle.click());
    expect(host.querySelector('.recovery-sizing-summary')?.textContent).toMatch(/drogue.*52\.6\d* ft\/s/i);
  });

  it('J4 r3 counts physical co-deployed canopies and describes the selected main group', async () => {
    const t = tree([{ name: 'Core main', diameter: 0.5, deployEvent: 'apogee' }]);
    t.components[0]!.children![0]!.children!.push({ type: 'podset', id: 'pods', instanceCount: 2, children: [
      { type: 'bodytube', id: 'pod-bay', outerRadius: 0.05, length: 0.5, children: [
        { type: 'parachute', id: 'pod-main', name: 'Pod main', diameter: 1, deployEvent: 'apogee' },
      ] },
    ] });
    await mount({ tree: t });
    expect(host.textContent).toContain('3 landing parachutes deploy together');
    expect(host.textContent).toContain('combined drag of all landing canopies');
    expect(host.textContent).toContain('Suggestions replace all 2 instances of Pod main.');
    expect(host.textContent?.replace(/\s+/g, ' ')).toContain('Per canopy: the design opens 2 of this main. Every rate below is for all 2');
    expect(host.querySelector('.recovery-size-note')?.textContent).toContain('together with the other co-deployed landing canopies');
    expect(host.textContent).not.toContain('considers one canopy');
  });

  it('S7b-b2 names earlier parachutes in the estimate and discloses uncertain order', async () => {
    await mount({ tree: tree([
      { name: 'Landing main', diameter: 1, deployEvent: 'altitude' },
      { name: 'Apogee chute', diameter: 0.3, deployEvent: 'apogee' },
      { name: 'Delayed chute', diameter: 0.2, deployEvent: 'apogee', deployDelay: 5 },
    ]) });
    expect(host.textContent).toContain('expected to open earlier and stay out (Apogee chute)');
    expect(host.textContent).toContain('Deployment order can vary for Delayed chute. The main estimate leaves their drag out.');
  });

  it('S3b-2 names the lower-deploying chute in Main even when the earlier chute is larger', async () => {
    await mount({ tree: tree([
      { name: 'Higher chute', diameter: 0.9, deployEvent: 'altitude', deployAltitude: 300 },
      { name: 'Lower chute', diameter: 0.6, deployEvent: 'altitude', deployAltitude: 150 },
    ]) });
    const [main, drogue] = host.querySelectorAll('.recovery-band');
    expect(main?.textContent).toContain('Suggestions replace Lower chute.');
    expect(drogue?.textContent).toContain('Suggestions replace Higher chute.');
  });

  it('W3C r2 makes the replacement conditional when an altitude chute can open out of order', async () => {
    const design = tree([
      { name: 'Delayed higher chute', diameter: 0.9, deployEvent: 'altitude', deployAltitude: 300, deployDelay: 8 },
      { name: 'Lower chute', diameter: 0.6, deployEvent: 'altitude', deployAltitude: 150 },
    ]);
    await mount({ tree: design });
    expect(host.textContent).toContain('Check a matching flight report before choosing which parachute to replace.');
    expect(host.querySelector('.recovery-band')?.textContent).toContain('If Lower chute opens last, these suggestions replace it.');
    const toggle = () => host.querySelector<HTMLButtonElement>('.recovery-sizing button[aria-expanded]')!;
    act(() => toggle().click());
    expect(host.querySelector('.recovery-sizing-summary')?.textContent).toContain('opening order uncertain');
    act(() => toggle().click());

    await mount({ tree: design, deployments: [{ sourceId: 'p1', isLanding: false }, { sourceId: 'p0', isLanding: true }] });
    expect(host.querySelector('.recovery-band')?.textContent).toContain('Suggestions replace Delayed higher chute.');
    expect(host.textContent).toContain('opened earlier in the matching flight (Lower chute)');
  });

  it('W3C r3 explains why sizing is unavailable when a streamer opens last', async () => {
    await mount({ tree: tree([
      { name: 'Higher chute', diameter: 0.9, deployEvent: 'altitude', deployAltitude: 300 },
      { name: 'Lower chute', diameter: 0.6, deployEvent: 'altitude', deployAltitude: 150 },
      { type: 'streamer', deployEvent: 'altitude', deployAltitude: 100 },
    ]), apogeeM: 350, deployments: [
      { sourceId: 'p0', isLanding: false }, { sourceId: 'p1', isLanding: false }, { sourceId: 'p2', isLanding: true },
    ] });
    expect(host.textContent).toContain('the last recovery group in the matching flight had no parachute');
    expect(host.querySelector('.recovery-band')).toBeNull();
  });

  it.each([
    [undefined, 'there is no matching apogee for this recovery group'],
    [250, 'the known apogee does not exceed the required deployment altitude'],
  ] as const)('S7b-b2 r3 explains why the higher chute is excluded at apogee %s', async (apogeeM, reason) => {
    await mount({ apogeeM, tree: tree([
      { name: 'Landing main', diameter: 1, deployEvent: 'altitude', deployAltitude: 150 },
      { name: 'Higher chute', diameter: 0.5, deployEvent: 'altitude', deployAltitude: 300 },
    ]) });
    expect(host.textContent).toContain(`The main estimate leaves out Higher chute because ${reason}.`);
  });

  it.each([[250], [350], [30, 350], [null, 350]])('S7b-b2 r3 uses the separate booster apogee of %s m, or the height it reached attached (%s)', async (apogee, highestAltitude?: number) => {
    const design = tree();
    const booster = tree([
      { id: 'bmain', name: 'Booster main', diameter: 1, deployEvent: 'altitude', deployAltitude: 150 },
      { id: 'bhigh', name: 'Booster higher chute', diameter: 0.5, deployEvent: 'altitude', deployAltitude: 300 },
    ]).components[0]!;
    Object.assign(booster, { id: 's1', name: 'Booster' });
    booster.children![0]!.id = 'bt1';
    design.components.push(booster);
    await mount({ tree: design, apogeeM: 500, boosterApogees: [{ stageId: 's1', apogee, ...(highestAltitude ? { highestAltitude } : {}) }],
      byStage: { state: 'ok', groups: [
        { stageIds: ['s0'], stageNames: ['Sustainer'], isSustainer: true, mass: WILDMAN },
        { stageIds: ['s1'], stageNames: ['Booster'], isSustainer: false, mass: WILDMAN },
      ] } });
    expect(host.textContent).toContain((highestAltitude ?? apogee!) > 300
      ? 'expected to open earlier and stay out (Booster higher chute)'
      : 'the known apogee does not exceed the required deployment altitude');
  });

  it.each(['ft/s', 'm/s', 'km/h', 'mph', 'kt'])('S7-2 names the band\'s unit once, in its chip (%s)', async (unit) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: unit } }));
    await mount();
    const ranges = [...host.querySelectorAll('.recovery-band-range')].map(headingReading);
    expect(ranges).toHaveLength(2);
    for (const range of ranges) expect(range.split(unit).length - 1, range).toBe(1);
    // The defined ft/s figures stay, whichever unit leads.
    expect(ranges[0]).toContain('15–20');
    expect(ranges[1]).toContain('50–75');
  });

  it('keeps an interactive velocity-unit selector in each sizing band', async () => {
    await mount();
    for (const [index, band] of [...host.querySelectorAll('.recovery-band')].entries()) {
      const select = band.querySelector<HTMLSelectElement>('select[aria-label="Velocity unit"]');
      expect(select).not.toBeNull();
      const symbol = index === 0 ? 'm/s' : 'ft/s';
      act(() => { select!.value = symbol; select!.dispatchEvent(new Event('change', { bubbles: true })); });
      expect(JSON.parse(localStorage.getItem('online-openrocket.prefs.v1')!).units.velocity).toBe(symbol);
      // Read with the chip in place: the numbers switch with it, and the unit is said once.
      const range = host.querySelector('.recovery-band-range')!;
      expect(headingReading(range)).toBe(index === 0 ? '4.6–6.1 [m/s] (15–20 ft/s)' : '15–20 [ft/s] (4.6–6.1 m/s)');
      expect([...host.querySelectorAll<HTMLSelectElement>('select[aria-label="Velocity unit"]')].map(s => s.value))
        .toEqual([symbol, symbol]);
    }
  });

  it('S7b-3 explains unavailable zero-Cd sizing without a NaN headline', async () => {
    const design = tree([{ cd: 0, diameter: 1, deployEvent: 'apogee' }]);
    const before = structuredClone(design);
    await mount({ tree: design });
    expect(host.textContent).toMatch(/no size recommendation/i);
    expect(host.textContent).toContain('effective Cd greater than zero');
    const bands = host.querySelectorAll('.recovery-band');
    expect(bands).toHaveLength(2);
    const drogueReason = bands[1]!.querySelector('.recovery-sizing-hint')?.textContent;
    expect(drogueReason).toContain('there is no drogue parachute in this design');
    expect(drogueReason).toContain('the Cd it borrows from the main canopy is not greater than zero after its spill hole');
    expect(drogueReason).toContain("check the main canopy's Cd and spill hole");
    expect(drogueReason).not.toContain('the drogue canopy needs');
    expect(host.textContent).not.toContain('NaN');
    expect(design).toEqual(before);
  });

  it.each(['main', 'drogue', 'both'] as const)('keeps usable bands and candidates when %s Cd prevents sizing', async slot => {
    const design = tree([
      { cd: slot !== 'drogue' ? 0 : 2.2, diameter: 1, deployEvent: 'altitude' },
      { cd: slot !== 'main' ? 0 : 0.8, diameter: 0.2, deployEvent: 'apogee' },
    ]);
    const before = structuredClone(design);
    await mount({ tree: design });
    const baseline = sizingService.recoverySizing({ tree: tree([
      { cd: 2.2, diameter: 1, deployEvent: 'altitude' },
      // The drogue is part of the main's estimate. Hold its Cd fixed while
      // checking that a selected canopy's invalid Cd still permits replacements.
      { cd: slot === 'main' ? 0.8 : 0, diameter: 0.2, deployEvent: 'apogee' },
    ]), recovery: WILDMAN, deviceMass: () => 0.25, presets: await loadPresets(), launch: DEFAULT_CONDITIONS });
    expect(baseline.state).toBe('ok');
    if (baseline.state !== 'ok') throw new Error('expected usable baseline');
    const bands = [...host.querySelectorAll('.recovery-band')];
    expect(bands).toHaveLength(2);
    for (const [i, role] of (['main', 'drogue'] as const).entries()) {
      const unusable = slot === role || slot === 'both';
      expect(bands[i]!.querySelectorAll('.recovery-size-line')).toHaveLength(unusable ? 0 : 1);
      if (unusable) expect(bands[i]!.textContent).toContain(`the ${role} canopy needs an effective Cd greater than zero`);
      expect([...bands[i]!.querySelectorAll('.recovery-part-name')].map(n => n.textContent))
        .toEqual(baseline[role].candidates.map(c => `${c.manufacturer} ${c.partNo}${c.variants > 1 ? ` +${c.variants - 1}` : ''}`));
      expect(baseline[role].candidates.length).toBeGreaterThan(0);
    }
    expect(host.textContent).not.toContain('NaN');
    expect(design).toEqual(before);
    await act(async () => (host.querySelector('button[aria-expanded="true"]') as HTMLButtonElement).click());
    const summary = host.querySelector('.recovery-sizing-summary')?.textContent;
    if (slot !== 'drogue') expect(summary).toContain('main —');
    if (slot !== 'main') expect(summary).toContain('drogue —');
    expect(summary).not.toContain('NaN');
  });

  it('K1 sizes attached stages together and displays the flight or estimate note', async () => {
    const t: RocketTree = { components: [{ type: 'stage', id: 'upper' },
      { type: 'stage', id: 'lower', separationEvent: 'altitudeascending' }] };
    const sizing = vi.spyOn(sizingService, 'recoverySizing');
    for (const note of ['Uses the separations recorded in the matching flight.', 'Assumes separation at 200 m. Launch to confirm.']) {
      const recovery = { state: 'ok' as const, mass: 1, multiStage: false, note };
      await mount({ tree: t, recovery, byStage: { state: 'ok', groups: [
        { stageIds: ['upper', 'lower'], stageNames: ['Upper', 'Lower'], isSustainer: true, mass: recovery },
      ] } });
      expect(sizing.mock.calls.at(-1)![0].scope?.map((s) => s.id)).toEqual(['upper', 'lower']);
      expect(text()).toContain(note);
    }
  });

  it('says beside the canopy, not only in a tooltip, that the catalogue doubts its Cd', async () => {
    const row = { kind: 'Parachute', manufacturer: 'Test', diameter: 0.82, dragCoefficient: 1, packedDiameter: 0.04, packedLength: 0.1 };
    const recovery = { state: 'ok' as const, mass: 1, multiStage: false };
    const t: RocketTree = { components: [{ type: 'stage', id: 'stage', children: [{ type: 'bodytube', id: 'bay', length: 1, outerRadius: 0.1,
      children: [{ type: 'parachute', id: 'chute', diameter: 0.82 }] }] }] };
    vi.spyOn(presetService, 'loadPresets').mockResolvedValue([{ ...row, partNo: 'A', description: 'TARC [Cd 1.5, may be too high (9 g)]' }]);
    await mount({ tree: t, recovery });
    expect(text()).toContain('Cd may be too high');
  });

  it('ROUND3 explains solid bay exclusions and names shared items without an unverified mark', async () => {
    vi.spyOn(presetService, 'loadPresets').mockResolvedValue([{ kind: 'Parachute', manufacturer: 'Test', partNo: 'M',
      description: 'Main', diameter: 0.82, dragCoefficient: 1, packedDiameter: 0.04, packedLength: 0.1 }]);
    const chute: ComponentNode = { type: 'parachute', id: 'chute', diameter: 0.82 };
    const bay: ComponentNode = { type: 'bodytube', id: 'bay', length: 1, outerRadius: 0.1, filled: true, children: [chute] };
    const t: RocketTree = { components: [{ type: 'stage', id: 'stage', children: [bay] }] };
    const recovery = { state: 'ok' as const, mass: 1, multiStage: false };
    await mount({ tree: t, recovery });
    expect(text()).toContain('The recovery bay is solid.');
    bay['filled'] = false;
    bay.children!.push({ type: 'masscomponent', id: 'ballast', name: 'Nose ballast' },
      { type: 'shockcord', id: 'cord', name: 'Kevlar cord' });
    await mount({ tree: { ...t }, recovery });
    expect(text()).toContain('Allow room for Nose ballast, Kevlar cord sharing this bay.');
    expect(text()).not.toContain('has unverified fit');
    expect(text()).toContain('hollow couplers and open shoulders narrow the opening');
  });

  it('ROUND2 has no flight hint for a single-stage recovery without a note', async () => {
    await mount({ recovery: WILDMAN });
    expect(text()).not.toContain('Uses the separations');
  });

  it.each([false, true])('R2 shows a single object note once with byStage=%s', async (grouped) => {
    const note = 'The app counts each retained motor that did not light before landing at its full loaded mass.';
    const recovery: RecoveryMass = { ...WILDMAN, note };
    await mount({ recovery, byStage: grouped ? { state: 'ok', groups: [
      { stageIds: ['s0'], stageNames: ['Sustainer'], isSustainer: true, mass: recovery },
    ] } : undefined });
    expect(text().split(note)).toHaveLength(2);
    expect(host.querySelector('.recovery-sizing-lede')?.previousElementSibling?.textContent).toBe(note);
    expect(host.querySelectorAll('.recovery-object')).toHaveLength(0);
  });

  it('ROUND2 shows packing assumptions only after checking published packed dimensions', async () => {
    const load = vi.spyOn(presetService, 'loadPresets').mockReturnValue(new Promise(() => {}));
    await mount();
    expect(text()).toContain('Looking through');
    expect(text()).not.toContain('Fit assumes');
    // Remount to initiate another catalogue load with the new response.
    act(() => root.unmount()); root = createRoot(host);
    load.mockResolvedValue([{ kind: 'Parachute', manufacturer: 'Test', partNo: 'M',
      description: 'Main', diameter: 0.82, dragCoefficient: 1 }]);
    await mount({ recovery: { state: 'ok', mass: 1, multiStage: false } });
    expect(text()).not.toContain('Fit assumes');
    act(() => root.unmount()); root = createRoot(host);
    load.mockResolvedValue([{ kind: 'Parachute', manufacturer: 'Test', partNo: 'M',
      description: 'Main', diameter: 0.82, dragCoefficient: 1, packedDiameter: 0.04, packedLength: 0.1 }]);
    await mount({ recovery: { state: 'ok', mass: 1, multiStage: false } });
    expect(text()).toContain('Fit assumes a cylindrical bundle');
    await mount({ recovery: { state: 'ok', mass: 1, multiStage: false }, tree: { components: [] } });
    expect(text()).not.toContain('Fit assumes');
  });

  it('S3b-7: reports a failed catalogue load and retries without losing size advice', async () => {
    const load = vi.spyOn(presetService, 'loadPresets').mockRejectedValueOnce(new Error('offline'));
    await mount();
    expect(text()).toContain('Parts catalogue could not be loaded');
    expect(text()).toContain('Save this tab’s design as an .ork file');
    expect(text()).toContain('reload the page');
    expect(text()).not.toContain('Looking through');
    expect(sizeLine(0)).not.toBe('');
    const retry = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!;
    retry.focus();
    await act(async () => retry.click());
    expect(document.activeElement?.textContent).toBe('Hide');
    expect(load).toHaveBeenCalledTimes(2);
    expect(text()).not.toContain('Parts catalogue could not be loaded');
    expect(text()).not.toContain('Looking through');
    expect(rows(0).length).toBeGreaterThan(0);
  });
  it('updates an established catalogue status and gives Retry the themed button style', async () => {
    let reject!: (error: Error) => void;
    vi.spyOn(presetService, 'loadPresets').mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    await mount();
    const regions = new Set(host.querySelectorAll('[role="status"]'));
    await act(async () => { reject(new Error('offline')); });
    const retry = [...host.querySelectorAll('button')].find(b => b.textContent === 'Retry')!;
    expect(regions.has(retry.closest('[role="status"]')!)).toBe(true);
    expect(retry.classList.contains('file-btn')).toBe(true);
  });

  it('S7b-4: the drogue fit footer names its own narrower bay', async () => {
    const t = tree([{ id: 'main', diameter: 2, deployEvent: 'altitude' }]);
    t.components[0]!.children![0]!.children!.push({ type: 'innertube', id: 'drogue-bay',
      outerRadius: 0.016, thickness: 0.001,
      children: [{ type: 'parachute', id: 'drogue', diameter: 0.6, deployEvent: 'apogee' }],
    } as ComponentNode);
    await mount({ tree: t });
    expect(bands()[1]!.querySelector('.recovery-band-foot')!.textContent).toContain('1.181 in (30 mm) bore');
  });

  const text = () => host.textContent ?? '';
  const bands = () => Array.from(host.querySelectorAll('.recovery-band'));
  const sizeLine = (i: number) => bands()[i]?.querySelector('.recovery-size-line')?.textContent ?? '';
  const rows = (i: number) => Array.from(bands()[i]?.querySelectorAll('.recovery-part') ?? []);
  /** The descent rate a row states, as a number in the displayed unit. */
  const rowRate = (r: Element) => parseFloat(r.querySelector('.recovery-part-rate')?.textContent ?? '');

  it('S13a-8-2 explains the absent canopy mass next to an empty slot’s estimate', async () => {
    vi.spyOn(presetService, 'loadPresets').mockResolvedValue([
      { kind: 'Parachute', manufacturer: 'Home', partNo: 'Unknown mass', description: '',
        diameter: 0.9, dragCoefficient: 0.8, packedDiameter: 0.02, packedLength: 0.05 },
    ]);
    await mount({ recovery: { state: 'ok', mass: 1, multiStage: false } });
    expect(rows(0)[0]!.textContent).toContain('Canopy mass unknown. This estimate excludes it, so descent may be faster.');
  });

  it.each([
    { mass: 0.02, pinned: false, note: 'Canopy mass unknown. This estimate uses the fitted canopy’s mass. If the replacement is heavier, descent may be faster.' },
    { mass: 0, pinned: false, note: 'Canopy mass unknown. This estimate excludes it, so descent may be faster.' },
    { mass: 0.02, pinned: true, note: null },
  ])('Dec21:S13a-9-1 describes an unweighed candidate with fitted mass $mass and pinned=$pinned', async ({ mass, pinned, note }) => {
    vi.spyOn(presetService, 'loadPresets').mockResolvedValue([
      { kind: 'Parachute', manufacturer: 'Home', partNo: 'Unknown mass', description: '',
        diameter: 0.9, dragCoefficient: 0.8, packedDiameter: 0.02, packedLength: 0.05 },
    ]);
    const design = tree([{ diameter: 0.8, cd: 0.8, deployEvent: 'altitude', overrideMass: mass }]);
    if (pinned) Object.assign(design.components[0]!, { overrideMass: 1, overrideSubcomponentsMass: true });
    await mount({ tree: design, deviceMass: () => mass, recovery: { state: 'ok', mass: 1, multiStage: false } });
    const candidate = rows(0)[0];
    expect(candidate?.textContent).toContain('Unknown mass');
    if (note) expect(candidate?.textContent).toContain(note);
    else expect(candidate?.textContent).not.toContain('Canopy mass unknown');
  });

  /**
   * K13 — a row carries ‡ exactly when the footnote's sentence ("has unverified
   * fit") is true of it, the footnote shows exactly when some row carries one,
   * and a row with half its packed size published shows that half.
   */
  describe('K13 the packed-size ‡ and its footnote agree', () => {
    const canopy = (manufacturer: string, packed: { packedDiameter?: number; packedLength?: number }) => ({
      kind: 'Parachute', manufacturer, partNo: 'M', description: 'Main', diameter: 0.82, dragCoefficient: 1, ...packed,
    });
    const BOTH = canopy('Both', { packedDiameter: 0.04, packedLength: 0.1 });
    const WIDE = canopy('Wide', { packedDiameter: 0.045 });
    const LONG = canopy('Long', { packedLength: 0.1 });
    const NONE = canopy('None', {});
    const chute: ComponentNode = { type: 'parachute', id: 'chute', diameter: 0.82, deployEvent: 'altitude' };
    const bayTree: RocketTree = { components: [{ type: 'stage', id: 'stage', children: [
      { type: 'bodytube', id: 'bay', length: 1, outerRadius: 0.1, thickness: 0.001, children: [chute] }] }] };
    // No tube anywhere: there is no bay to measure, so no fit is verified.
    const noBayTree: RocketTree = { components: [{ type: 'stage', id: 'stage', children: [chute] }] };
    const recovery = { state: 'ok' as const, mass: 1, multiStage: false };
    const meta = (mfr: string) => rows(0).find((r) => r.querySelector('.recovery-part-mfr')?.textContent === mfr)
      ?.querySelector('.recovery-part-meta')?.textContent ?? '';
    const footnote = () => bands()[0]!.querySelector('.recovery-band-foot')!.textContent ?? '';

    it('a measured bay: only the rows it could not verify carry ‡, and each shows the half it has', async () => {
      vi.spyOn(presetService, 'loadPresets').mockResolvedValue([BOTH, WIDE, LONG, NONE]);
      await mount({ tree: bayTree, recovery });
      expect(meta('Both')).toMatch(/packs 1\.57 × 3\.94 in$/);
      expect(meta('Wide')).toMatch(/packs 1\.77 × \?unpublished in ‡ · Packed length is unpublished\.$/);
      expect(meta('Long')).toMatch(/packs \?unpublished × 3\.94 in ‡ · Packed diameter is unpublished\.$/);
      // A0922:155: hidden beside a published half as well, or it is read as "double dagger".
      const marks = [...host.querySelectorAll('.recovery-part-meta .recovery-mark')].filter(m => m.textContent?.includes('‡'));
      expect(marks).toHaveLength(3);
      expect(marks.every(m => m.getAttribute('aria-hidden') === 'true')).toBe(true);
      expect(meta('None')).toMatch(/ · packed size unpublished‡ · Packed length is unpublished\.$/);
      expect(footnote()).toContain('‡ has unverified fit');
      // The "?" is for the eye; a screen reader hears "unpublished".
      const q = [...host.querySelectorAll('.recovery-part-meta [aria-hidden="true"]')].filter((e) => e.textContent === '?');
      expect(q).toHaveLength(2);
      for (const e of q) expect(e.nextElementSibling?.className).toBe('sr-only');
    });

    it('a measured bay with only verified rows: no ‡ and no footnote', async () => {
      vi.spyOn(presetService, 'loadPresets').mockResolvedValue([BOTH]);
      await mount({ tree: bayTree, recovery });
      expect(meta('Both')).toMatch(/packs 1\.57 × 3\.94 in$/);
      expect(bands()[0]!.textContent).not.toContain('‡');
    });

    it('no bay: every row is unverified, so every row carries ‡ and the footnote shows', async () => {
      vi.spyOn(presetService, 'loadPresets').mockResolvedValue([BOTH, WIDE, LONG, NONE]);
      await mount({ tree: noBayTree, recovery });
      expect(meta('Both')).toMatch(/packs 1\.57 × 3\.94 in ‡ · No recovery bay is modelled\.$/);
      expect(meta('Wide')).toMatch(/packs 1\.77 × \?unpublished in ‡ · No recovery bay is modelled\.$/);
      expect(meta('Long')).toMatch(/packs \?unpublished × 3\.94 in ‡ · No recovery bay is modelled\.$/);
      expect(meta('None')).toMatch(/ · packed size unpublished‡ · No recovery bay is modelled\.$/);
      expect(footnote()).toContain('‡ has unverified fit');
    });
  });

  /**
   * ONE SECTION PER STAGE (v0.115) — the owner's ruling 2026-09-07: each stage
   * has its own recovery system, so each gets its own main and drogue; and the
   * extra sections appear ONLY when there is more than one stage.
   */
  describe('a section per separating stage', () => {
    const twoStageTree: RocketTree = {
      name: 'two',
      components: [
        {
          type: 'stage', id: 's0', name: 'Sustainer', children: [{
            type: 'bodytube', id: 'bt0', name: 'Body', length: 1, outerRadius: 0.051, thickness: 0.001,
            children: [{ type: 'parachute', id: 'sm', diameter: 0.9, cd: 2.2 } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode,
        {
          type: 'stage', id: 's1', name: 'Booster', children: [{
            type: 'bodytube', id: 'bt1', name: 'Booster body', length: 1, outerRadius: 0.101, thickness: 0.001,
            children: [{ type: 'parachute', id: 'bc', diameter: 0.6, cd: 1.5 } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode,
      ],
    };
    const twoGroups: RecoveryByStage = {
      state: 'ok',
      groups: [
        { stageIds: ['s0'], stageNames: ['Sustainer'], isSustainer: true, mass: { state: 'ok', mass: 6.0, multiStage: true } },
        { stageIds: ['s1'], stageNames: ['Booster'], isSustainer: false, mass: { state: 'ok', mass: 2.8, multiStage: true } },
      ],
    };

    it('retains each same-named stage section when names change or groups reorder', async () => {
      const groups = twoGroups.state === 'ok' ? twoGroups.groups : [];
      await mount({ tree: twoStageTree, byStage: { state: 'ok', groups } });
      const original = [...host.querySelectorAll('.recovery-object')];
      await mount({ tree: twoStageTree, byStage: { state: 'ok', groups: groups.map(g => ({ ...g, stageNames: ['Stage'] })) } });
      const renamed = [...host.querySelectorAll('.recovery-object')];
      expect(renamed).toHaveLength(2);
      expect(renamed[0]).toBe(original[0]);
      expect(renamed[1]).toBe(original[1]);
      await mount({ tree: twoStageTree, byStage: { state: 'ok', groups: [...groups].reverse().map(g => ({ ...g, stageNames: ['Stage'] })) } });
      const reordered = [...host.querySelectorAll('.recovery-object')];
      expect(reordered).toHaveLength(2);
      expect(reordered[0]).toBe(original[1]);
      expect(reordered[1]).toBe(original[0]);
    });

    it('sizes and loads the catalogue for a usable booster when the sustainer is unavailable', async () => {
      const groups = structuredClone(twoGroups);
      if (groups.state !== 'ok') throw new Error('expected groups');
      const unavailable: RecoveryMass = { state: 'unavailable', reason: 'pod sets are not supported' };
      groups.groups[0]!.mass = unavailable;
      const loads = vi.spyOn(presetService, 'loadPresets');
      await mount({ tree: twoStageTree, recovery: unavailable, byStage: groups });
      expect([...host.querySelectorAll('.recovery-object')].map(h => h.textContent)).toEqual(['Sustainer', 'Booster']);
      expect(text()).toContain('pod sets are not supported');
      expect(bands()).toHaveLength(2);
      expect(text()).toMatch(/BoosterSized for 2[.,]8 kg \(6[.,]17 lb\)/);
      expect(host.querySelectorAll('.recovery-part-name').length).toBeGreaterThan(0);
      expect(loads).toHaveBeenCalled();
    });

    it('keeps booster sections when the sustainer Cd is zero', async () => {
      const design = structuredClone(twoStageTree);
      design.components[0]!.children![0]!.children![0]!['cd'] = 0;
      await mount({ tree: design, byStage: twoGroups });
      expect([...host.querySelectorAll('.recovery-object')].map(h => h.textContent)).toEqual(['Sustainer', 'Booster']);
      expect(bands()).toHaveLength(4);
      expect(bands()[0]!.querySelector('.recovery-size-line')).toBeNull();
      expect(bands()[2]!.querySelector('.recovery-size-line')?.textContent).toContain('Cd 1.5');
      expect(text()).not.toContain('NaN');
    });

    it.each(['bt0', 'bt1'])('R2 renders the missing-burnout note only beside the object retaining %s', async (missing) => {
      const t = structuredClone(twoStageTree);
      for (const stage of t.components) stage.children![0]!.motorMount = true;
      const spec: MotorSpec = {
        designation: 'Test', diameter: 0.018, length: 0.07, cgX: 0.035, ejectionDelay: 5,
        times: [0, 2], thrusts: [1, 0], masses: [0.021, 0.009],
      };
      const byStage = recoveryMassByStage({
        tree: t, info: { mass: 0.342, massEmpty: 0.3 },
        motors: [['bt0', { spec }], ['bt1', { spec }]],
        sectionMass: (id) => id === 's0' ? 0.2 : 0.1,
        flightEvents: [
          { type: 'STAGE_SEPARATION', time: 3, sourceId: 's1' },
          { type: 'BURNOUT', time: 2, motorMountId: missing === 'bt0' ? 'bt1' : 'bt0' },
        ],
      });
      expect(byStage.state).toBe('ok');
      if (byStage.state !== 'ok') throw new Error('Expected two recovered objects');
      expect(byStage.groups.map((g) => g.stageIds)).toEqual([['s0'], ['s1']]);
      await mount({ tree: t, recovery: byStage.groups[0]!.mass, byStage });

      const disclosure = 'The app counts each retained motor that did not light before landing at its full loaded mass.';
      expect(text().split(disclosure)).toHaveLength(2); // Once, including when only the booster needs it.
      const headings = [...host.querySelectorAll('.recovery-object')];
      expect(headings.map((h) => h.textContent)).toEqual(['Sustainer', 'Booster']);
      const notes = [...host.querySelectorAll('.recovery-sizing-hint')]
        .filter((p) => p.textContent?.includes('Uses the separations and motor burnouts recorded'));
      expect(notes).toHaveLength(2); // No extra top-level sustainer note.
      for (const [i, group] of byStage.groups.entries()) {
        expect(group.mass.state).toBe('ok');
        if (group.mass.state !== 'ok') throw new Error('Expected a recovery mass');
        const affected = missing === (i === 0 ? 'bt0' : 'bt1');
        expect(group.mass.mass).toBeCloseTo((i === 0 ? 0.2 : 0.1) + (affected ? 0.021 : 0.009), 12);
        expect(notes[i]!.textContent).toBe(group.mass.note);
        expect(notes[i]!.previousElementSibling).toBe(headings[i]);
        expect(notes[i]!.nextElementSibling?.className).toBe('recovery-sizing-lede');
        expect(notes[i]!.textContent?.includes(disclosure)).toBe(affected);
      }
    });

    it('renders the sustainer and the booster each with a main and a drogue', async () => {
      await mount({
        tree: twoStageTree,
        recovery: { state: 'ok', mass: 6.0, multiStage: true },
        byStage: twoGroups,
      });
      const headings = Array.from(host.querySelectorAll('.recovery-object')).map((h) => h.textContent);
      expect(headings).toEqual(['Sustainer', 'Booster']);
      // Two objects, two bands each — "a 3-stage rocket could have 6 recovery events".
      expect(bands()).toHaveLength(4);
      // Each sized against ITS chute: the sustainer quotes Cd 2.2, the booster Cd 1.5.
      expect(sizeLine(0).replace(/\s+/g, ' ')).toContain('Cd 2.2');
      expect(sizeLine(2).replace(/\s+/g, ' ')).toContain('Cd 1.5');
      // Each against its own weight — 6.00 kg for the sustainer, 2.80 for the
      // booster, in the order they land.
      expect(text()).toMatch(/SustainerSized for 6 kg \(13\.2 lb\)/);
      expect(text()).toMatch(/BoosterSized for 2\.8 kg \(6\.17 lb\)/);
      // And the booster's bay is its own: the sustainer's 3.94 in bore excludes
      // wide canopies, the booster's 7.87 in bore excludes none. (Three
      // significant figures since the 2026-09-22 audit: it read "3.9 in".)
      const foot = (i: number) => bands()[i]?.querySelector('.recovery-band-foot')?.textContent ?? '';
      expect(foot(0)).toContain('3.937 in (100 mm) bore');
      expect(foot(2)).not.toMatch(/canopies that hit this band exceed/);
    });

    it('is byte-identical to the single-stage panel when there is one object', async () => {
      await mount({
        byStage: { state: 'ok', groups: [{ stageIds: ['s0'], stageNames: ['Sustainer'], isSustainer: true, mass: WILDMAN }] },
      });
      expect(host.querySelectorAll('.recovery-object')).toHaveLength(0);
      expect(bands()).toHaveLength(2);
    });

    it('keeps the sustainer’s sizes in the collapsed header and counts the rest', async () => {
      await mount({
        tree: twoStageTree,
        recovery: { state: 'ok', mass: 6.0, multiStage: true },
        byStage: twoGroups,
      });
      await act(async () => {
        (host.querySelector('button[aria-expanded="true"]') as HTMLButtonElement).click();
      });
      const summary = host.querySelector('.recovery-sizing-summary')?.textContent ?? '';
      expect(summary).toMatch(/main ~.*drogue ~.*\+1 stage$/);
    });
  });

  it('says nothing but "load a motor" with no motor loaded', async () => {
    await mount({ recovery: { state: 'no-motor' } });
    expect(text()).toContain('Load a motor');
    expect(bands()).toHaveLength(0);
    // The panel is still THERE — a readout that only appears once you know to
    // look for it is a readout nobody finds.
    expect(host.querySelector('.recovery-sizing')).not.toBeNull();
  });

  it('passes recoveryMass’s own reason through', async () => {
    await mount({ recovery: { state: 'unavailable', reason: 'strap-on boosters separate' } });
    expect(text()).toContain('strap-on boosters separate');
    expect(bands()).toHaveLength(0);
  });

  it('leads with the SIZE and names the Cd, both bands', async () => {
    await mount();
    expect(bands()).toHaveLength(2);
    // No chute in the design, so the size line quotes the kernel's own 0.8 —
    // the owner's worked example: a 107 in main and a 32 in drogue.
    expect(sizeLine(0).replace(/\s+/g, ' ')).toContain('about 107 in at Cd 0.8');
    expect(sizeLine(1).replace(/\s+/g, ' ')).toContain('about 32 in at Cd 0.8');
    expect(text()).toContain('the simulator’s default for a canopy that states no Cd');
  });

  it('quotes the design’s OWN canopy Cd when it has one', async () => {
    await mount({ tree: tree([{ diameter: 1.6, cd: 2.2, deployEvent: 'altitude' }]) });
    expect(sizeLine(0).replace(/\s+/g, ' ')).toContain('at Cd 2.2');
    expect(text()).toContain('the Cd of the main in this design');
  });

  it('says whose Cd it quoted, and says "no parachute" only when there is none', async () => {
    // One chute: the drogue role has no parachute and borrows the main's Cd.
    await mount({ tree: tree([{ diameter: 1.6, cd: 2.2, deployEvent: 'altitude' }]) });
    expect(text()).toContain('there is no drogue parachute in this design, so this is the other chute’s Cd');
    // Two chutes, the drogue stating no Cd: it is quoted at the automatic 0.8
    // it flies (review of board Tier 1 row 31), and nothing calls it absent.
    await mount({ tree: tree([
      { diameter: 1.6, cd: 2.2, deployEvent: 'altitude' },
      { diameter: 0.4, deployEvent: 'apogee' },
    ]) });
    expect(text()).not.toContain('no drogue parachute');
    expect(text()).toContain('the drogue in this design states no Cd, so it flies the simulator’s default');
    expect(sizeLine(1).replace(/\s+/g, ' ')).toContain('at Cd 0.8');
  });

  it('names the chute a vented Cd came from, borrowed or automatic', async () => {
    // Borrowed from a vented main: "its" is the other chute, which the clause
    // before it has just named.
    await mount({ tree: tree([{ diameter: 1.6, cd: 2.2, spillHoleDiameter: 0.3, deployEvent: 'altitude' }]) });
    expect(text().replace(/\s+/g, ' ')).toContain(
      'there is no drogue parachute in this design, so this is the other chute’s Cd, its rated Cd 2.2 scaled for its spill hole');
    // Automatic, on a drogue with its own hole: 0.8 scaled, never "rated".
    await mount({ tree: tree([
      { diameter: 1.6, cd: 2.2, deployEvent: 'altitude' },
      { diameter: 0.4, spillHoleDiameter: 0.1, deployEvent: 'apogee' },
    ]) });
    expect(text().replace(/\s+/g, ' ')).toContain('so it flies the simulator’s default, 0.8 scaled for its spill hole');
  });

  it('does not call a streamer’s role empty — it says there is no parachute in it', async () => {
    const t = tree([{ diameter: 1.6, cd: 2.2, deployEvent: 'altitude' }]);
    ((t.components[0]!.children![0]!.children!) as ComponentNode[]).push(
      { type: 'streamer', id: 'st', stripLength: 1, stripWidth: 0.1, deployEvent: 'apogee' } as unknown as ComponentNode);
    await mount({ tree: t });
    expect(text()).not.toContain('slot is empty');
    expect(text()).toContain('there is no drogue parachute in this design');
  });

  it('lists real catalogue parts with the rate each would give this rocket', async () => {
    await mount();
    const main = rows(0);
    expect(main.length).toBeGreaterThan(2);
    expect(main.length).toBeLessThanOrEqual(5);
    for (const r of main) {
      // Every row states a descent rate, and it is inside the main band.
      const v = rowRate(r);
      expect(v).toBeGreaterThanOrEqual(15);
      expect(v).toBeLessThanOrEqual(20.02);
    }
    expect(text()).toContain('Fruity Chutes');
  });

  it('states the bands themselves, so the number has a window around it', async () => {
    await mount();
    // The unit is a <select>, whose textContent drags in every option it offers
    // ("m/skm/hft/s…"), so it reads as [the unit it shows].
    const ranges = Array.from(host.querySelectorAll('.recovery-band-range')).map(headingReading);
    expect(ranges[0]).toBe('15–20 [ft/s] (4.6–6.1 m/s)');
    expect(ranges[1]).toBe('50–75 [ft/s] (15.2–22.9 m/s)');
  });

  it('says how many canopies were dropped for fit, rather than looking arbitrary', async () => {
    // A 54 mm airframe: most of the mains that suit 8.786 kg will not pack.
    const narrow: RocketTree = {
      name: 'narrow',
      components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'bt', length: 1, outerRadius: 0.028, thickness: 0.001,
        }],
      } as unknown as ComponentNode],
    };
    await mount({ tree: narrow });
    expect(text()).toMatch(/\d+ of \d+ canopies that hit this band exceed the bay’s/);
    expect(text()).toContain('The packed diameter exceeds the bay opening.');
  });

  it('says the size is per canopy when the chute rides in a pod set', async () => {
    // One canopy per pod (audit 2026-09-22): the size line is each canopy's,
    // and the rates are for all of them — said, or the size reads as the whole.
    const podded: RocketTree = {
      name: 'pods',
      components: [{
        type: 'stage', id: 's0', name: 'Sustainer',
        children: [{
          type: 'bodytube', id: 'bt', name: 'Body', length: 1.2, outerRadius: 0.077, thickness: 0.001,
          children: [{
            type: 'podset', id: 'pods', name: 'Pods', instanceCount: 2,
            children: [{
              type: 'bodytube', id: 'pb', name: 'Pod body', length: 0.5, outerRadius: 0.077, thickness: 0.001,
              children: [{ type: 'parachute', id: 'pc', diameter: 0.9, cd: 2.2, deployEvent: 'altitude' } as ComponentNode],
            } as ComponentNode],
          } as ComponentNode],
        } as ComponentNode],
      } as ComponentNode],
    };
    await mount({ tree: podded });
    const [main, drogue] = bands();
    expect(main!.textContent).toContain('Per canopy: the design opens 2 of this main. Every rate below is for all 2');
    // The drogue slot is empty and rides in no pod: nothing to say.
    expect(drogue!.textContent).not.toContain('Per canopy');
    // 8.786 kg on two Cd 2.2 canopies at sea level: 65 in / sqrt 2.
    expect(sizeLine(0)).toMatch(/^about 46 in at Cd 2\.2/);
  });

  it('keeps its sizes readable in metres', async () => {
    // Audit 2026-09-22: one fixed decimal in the display unit printed this
    // 54 mm airframe's bore as "0.1 m", and every packed size as 0.0 or 0.1 m.
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
      units: { length: 'm', velocity: 'm/s', mass: 'kg', distance: 'm' },
    }));
    const narrow: RocketTree = {
      name: 'narrow',
      components: [{
        type: 'stage', id: 's', children: [{
          type: 'bodytube', id: 'bt', length: 1, outerRadius: 0.028, thickness: 0.001,
        }],
      } as unknown as ComponentNode],
    };
    await mount({ tree: narrow });
    expect(text()).toContain('0.054 m (2.126 in) bore');
    const packed = rows(0).map((r) => /packs ([\d.]+) × ([\d.]+) m/
      .exec(r.querySelector('.recovery-part-meta')?.textContent ?? ''));
    expect(packed.some((m) => m !== null)).toBe(true);
    for (const m of packed) {
      if (!m) continue;
      // Two significant figures at least — never a lone "0.0" or "0.1".
      expect(m[1], m[0]).not.toMatch(/^0\.\d$/);
      expect(Number(m[1])).toBeLessThanOrEqual(0.054);
    }
  });

  it('marks a drogue over the app’s own 70 ft/s threshold in the report’s words', async () => {
    // 1.3 kg: only three families of catalogue drogues make the 50-75 band, one of them
    // past 70 ft/s. With fewer than five unflagged candidates the marked one
    // is actually SHOWN, which is what makes this a test of the marking rather
    // than of the ordering (recoverySizing.test.ts covers the ordering).
    await mount({ recovery: { state: 'ok', mass: 1.3, multiStage: false } });
    const drogue = bands()[1]!;
    expect(drogue.querySelector('.recovery-part-warn')).not.toBeNull();
    // The report's three tiers, in the report's words (audit 2026-09-22): the
    // panel used to call 70 ft/s "the accepted" drogue band while the report
    // called 70-90 "still inside the accepted band".
    expect(drogue.textContent).toContain('is above the preferred 70 ft/s (21.3 m/s) for a drogue');
    expect(drogue.textContent).toContain('in the caution band up to 90 ft/s');
    expect(drogue.textContent).toContain('the launch report will flag it as a caution');
    expect(drogue.textContent).not.toContain('accepted');
    // The mark is for the eye; the words are for a screen reader (audit
    // 2026-09-22) — an aria-label on a bare <span> is ignored, so a too-fast
    // drogue was read as "dagger".
    const mark = drogue.querySelector('.recovery-part-warn .recovery-mark-warn')!;
    expect(mark.getAttribute('aria-hidden')).toBe('true');
    expect(mark.getAttribute('aria-label')).toBeNull();
    expect(drogue.querySelector('.recovery-part-warn .recovery-part-rate .sr-only')?.textContent)
      .toBe(' (above the preferred drogue rate — a caution)');
    // Marked, and LAST — never ahead of a canopy that clears the threshold.
    const flagged = rows(1).map((r) => r.classList.contains('recovery-part-warn'));
    expect(flagged[flagged.length - 1]).toBe(true);
    expect(flagged[0]).toBe(false);
    // Nothing above the owner's 75 ft/s is ever offered, marked or not.
    for (const r of rows(1)) expect(rowRate(r)).toBeLessThanOrEqual(75.01);
    // The ‡ beside "packed size unpublished" repeats what the words say, so
    // it is hidden too, and carries no name a reader would ignore anyway.
    // (At 0.9 kg a canopy without a published packed size is on the list.)
    await mount({ recovery: { state: 'ok', mass: 0.9, multiStage: false } });
    const unpublished = [...host.querySelectorAll('.recovery-part .recovery-mark:not(.recovery-mark-warn)')];
    expect(unpublished.length).toBeGreaterThan(0);
    for (const m of unpublished) {
      expect(m.getAttribute('aria-hidden')).toBe('true');
      expect(m.getAttribute('aria-label')).toBeNull();
    }
  });

  it('prints both limits of a mixed drogue caution band precisely', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { velocity: 'm/s' },
      safetyLimits: { maxDrogueDescentRate: 21.35 } }));
    await mount({ recovery: { state: 'ok', mass: 1.3, multiStage: false } });
    const drogue = bands()[1]!;
    expect(drogue.querySelector('.recovery-part-warn')).not.toBeNull();
    expect(drogue.textContent).toContain('above the preferred 21.35 m/s (70.046 ft/s) for a drogue');
    expect(drogue.textContent).toContain('in the caution band up to 27.432 m/s (90 ft/s)');
  });

  it('says so when the field is high — one clause, only when it applies', async () => {
    await mount();
    expect(text()).not.toContain('faster than sea level');

    await mount({ launch: { launchAltitudeM: 1524 } });
    expect(text()).toContain('faster than sea level');
    // 7.7 %, rounded to the whole percent the copy quotes.
    expect(text()).toContain('8% faster');
  });

  it('never claims a difference of 0% — a low field just names itself', async () => {
    // ISA density falls ~1.16 % per 100 m, so siteRateFactor first reaches
    // 1.005 — the first value that rounds to 1 % — at about 86 m. Every field
    // below that printed "the thinner air lands it 0% faster than sea level",
    // a sentence contradicting itself on the one panel whose whole job is to be
    // trusted for a chute choice.
    await mount({ launch: { launchAltitudeM: 45.7 } });   // a 150 ft field
    expect(text()).not.toContain('0% faster');
    expect(text()).not.toContain('faster than sea level');
    // The elevation itself stays in the lede: every rate below it was computed
    // at that site's density, not at sea level's.
    expect(text().replace(/\s+/g, ' ')).toContain('coming down at 149.9 ft (45.7 m).');
  });

  it.each([['km', '0.305 km (1000 ft)'], ['mi', '0.189 mi (304.8 m)']])('names a sub-unit site height in %s rather than rounding it to sea level', async (unit, shown) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
      units: { length: 'in', velocity: 'ft/s', mass: 'kg', altitude: unit, distance: 'ft' },
    }));
    await mount({ launch: { launchAltitudeM: 304.8 } });
    const lede = text().replace(/\s+/g, ' ');
    expect(lede).toContain(`coming down at ${shown}`);
    expect(lede).not.toContain(`at 0 ${unit}`);
  });

  it('says which Cd convention the size line quoted on a vented canopy', async () => {
    // The headline used to be computed with no vent term while the candidates
    // under it applied 1 − (d/D)². 2.2 × (1 − 0.176²) = 2.13, and the diameter
    // moves 65 in → 66 in for this rocket.
    await mount({
      tree: tree([{ diameter: 1.0, cd: 2.2, spillHoleDiameter: 0.176, deployEvent: 'altitude' }]),
    });
    expect(sizeLine(0).replace(/\s+/g, ' ')).toContain('about 66 in at Cd 2.13');
    expect(text()).toContain('its rated Cd 2.2 scaled for its spill hole');
  });

  it('says nothing about a spill hole when the canopy has none', async () => {
    await mount({ tree: tree([{ diameter: 1.6, cd: 2.2, deployEvent: 'altitude' }]) });
    expect(sizeLine(0).replace(/\s+/g, ' ')).toContain('at Cd 2.2');
    expect(text()).not.toContain('scaled for its spill hole');
  });
  // --- collapsing (owner, 2026-09-04): the panel moved under the component
  // properties, and the right-hand column is the long one, so it folds. The
  // point of the summary is that a SHUT panel still answers the question.
  const toggle = () => host.querySelector('button[aria-expanded]') as HTMLButtonElement;
  const summary = () => host.querySelector('.recovery-sizing-summary')?.textContent ?? '';

  it('is open on a fresh browser, because a panel nobody opens is a panel nobody finds', async () => {
    await mount();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(bands()).toHaveLength(2);
    expect(summary()).toBe('');
  });

  it('still names both sizes once collapsed', async () => {
    await mount();
    await act(async () => { toggle().click(); });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(bands()).toHaveLength(0);
    // The conclusion survives the fold: a main and a drogue, both with a size.
    expect(summary()).toMatch(/^main ~\d+(\.\d+)? in · drogue ~\d+(\.\d+)? in$/);
    // And it agrees with what the expanded panel said, rather than being a
    // second calculation that could drift from it.
    const shut = summary();
    await act(async () => { toggle().click(); });
    const main = shut.replace(/^main ~/, '').replace(/ in .*$/, '');
    expect(sizeLine(0).replace(/\s+/g, ' ')).toContain(`about ${main} in`);
  });

  it('remembers that you shut it, and re-opening clears the memory', async () => {
    await mount();
    await act(async () => { toggle().click(); });
    expect(localStorage.getItem('online-openrocket.recovery-sizing-open')).toBe('0');
    // A fresh mount honours it — this is the whole reason it is persisted.
    act(() => root.unmount());
    root = createRoot(host);
    await mount();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    await act(async () => { toggle().click(); });
    expect(localStorage.getItem('online-openrocket.recovery-sizing-open')).toBe('1');
  });

  it('collapses to a plain-words summary when there is no motor to size against', async () => {
    await mount({ recovery: { state: 'no-motor' } });
    await act(async () => { toggle().click(); });
    expect(summary()).toBe('needs a motor');
  });

  it('S3b-b9 prints a small positive effective Cd after spill-hole scaling', async () => {
    await mount({ tree: tree([{ name: 'Vented main', diameter: 1, cd: 0.04, spillHoleDiameter: 0.95, deployEvent: 'altitude' }]) });
    expect(host.querySelector('.recovery-size-line')?.textContent).toContain('at Cd 0.0039');
  });

  it('S7b-g2 names the earlier pilot left out of the drogue calculation', async () => {
    await mount({ tree: tree([
      { name: 'Main', diameter: 0.9, deployEvent: 'altitude', deployAltitude: 150 },
      { name: 'Drogue', diameter: 0.6, deployEvent: 'altitude', deployAltitude: 600 },
      { name: 'Pilot', diameter: 0.4, deployEvent: 'apogee' },
    ]), recovery: { state: 'ok', mass: 8, multiStage: false } });
    expect(host.textContent).toContain('The drogue estimate leaves out the drag of Pilot.');
  });

  it('S7b-g2 names the pilot with the shorter delay on the drogue’s trigger', async () => {
    await mount({ tree: tree([
      { name: 'Main', diameter: 0.9, deployEvent: 'apogee', deployDelay: 2 },
      { name: 'Drogue', diameter: 0.6, deployEvent: 'apogee', deployDelay: 1 },
      { name: 'Pilot', diameter: 0.4, deployEvent: 'apogee', deployDelay: 0 },
    ]), recovery: { state: 'ok', mass: 8, multiStage: false } });
    expect(host.textContent).toContain('The drogue estimate leaves out the drag of Pilot.');
    expect(host.textContent).toMatch(/main estimate leaves out the drag of Drogue, Pilot,\s*which open earlier on the same trigger/);
  });
});
