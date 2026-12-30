// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoot, type Root } from 'react-dom/client';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { DEFAULT_CONDITIONS, rodAimHelp, rodLengthHelp } from './LaunchPanel.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { FlyScreen } from './FlyScreen.js';
import type { SimRun } from '../services/simReport.js';
import { formatRunWhenProse } from '../services/simReport.js';
import type { WeatherSnapshot } from '../services/weatherSnapshot.js';
import { addRun, loadRuns, runsToTable } from '../services/simStore.js';
import { layoutSchematic } from '../tree/schematicLayout.js';
import { testMotor, testResolution } from '../services/autoDelay.testSupport.js';
import { savedConfigLabel } from '../model/design.js';
import { sortConfigurations } from '../prefs/configurationSort.js';
import { simulateDesign } from '../services/simulateDesign.js';
import { importOrk } from '../services/orkFile.js';
import { loadCatalogueMotor } from '../services/motorMatch.js';
import { defaultTree, motorMounts } from '../tree/treeModel.js';

// The real layout, counted: how often the drawing walks the design.
vi.mock('../tree/schematicLayout.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../tree/schematicLayout.js')>();
  return { ...real, layoutSchematic: vi.fn(real.layoutSchematic) };
});
vi.mock('../model/design.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../model/design.js')>();
  return { ...real, savedConfigLabel: vi.fn(real.savedConfigLabel) };
});
vi.mock('../prefs/configurationSort.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../prefs/configurationSort.js')>();
  return { ...real, sortConfigurations: vi.fn(real.sortConfigurations) };
});

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The input whose label's own words (the unit chip left out) start with
 * `words`, through the label's real association (`label.control`): a Launch
 * conditions box is named by its visible label alone.
 */
function labelledBox(root: ParentNode, words: string): HTMLInputElement | undefined {
  const own = (l: HTMLLabelElement) => {
    const c = l.cloneNode(true) as HTMLLabelElement;
    c.querySelectorAll('select').forEach((x) => x.remove());
    return (c.textContent ?? '').replace(/\s+/g, ' ').trim();
  };
  const label = [...root.querySelectorAll('label')].find((l) => own(l).startsWith(words));
  return (label?.control as HTMLInputElement | null) ?? undefined;
}

const TREE = { name: 'Field Bird', components: [] };

const INFO = {
  length: 0.37, refDiameter: 0.024, mass: 0.0513, massEmpty: 0.0273,
  cg: 0.262, cgEmpty: 0.198, cp: 0.299, stabilityCalibers: 1.52,
  // A rocket that is stable at 1.52 cal necessarily generates normal force,
  // and the readout now checks that rather than trusting the margin alone:
  // cna = 0 means the CP and the margin are artefacts, not answers.
  cna: 8.995,
  warningTexts: [],
} as never;

/** Only the fields FlyScreen reads. */
const RUN = {
  maxAltitude: 231, maxVelocity: 39.4, optimumDelayS: 4.8,
  landingRate: 4.6, groundHitVelocity: 4.6,
} as SimRun;

describe('FlyScreen', () => {
  it('BX26-15 shows the recorded caution when the main parachute misses opening', async () => {
    const { tree } = importOrk(readFileSync('src/data/examples/dual-deploy.ork'));
    const findChutes = (nodes: typeof tree.components): typeof tree.components => nodes.flatMap(node =>
      node.type === 'parachute' ? [node] : findChutes(node.children ?? []));
    const chutes = findChutes(tree.components);
    const main = chutes.find(chute => chute.deployEvent === 'altitude')!;
    main.deployAltitude = 3000;
    chutes.find(chute => chute.deployEvent === 'apogee')!.diameter = 36 * 0.0254;
    const motor = (await loadCatalogueMotor('AeroTech', 'H128W', 8))!;
    const result = await simulateDesign({ tree, mountMotors: { [motorMounts(tree)[0]!.id!]: motor },
      launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, savedConfigs: [], activeConfigId: null });
    expect(result.run.commentTypes).toContain('recovery-missed');
    mount({ run: result.run });
    expect([...host.querySelectorAll('.message-caution')].map(note => note.textContent))
      .toContainEqual(expect.stringContaining(`\u201c${main.name}\u201d did not open in flight.`));
  }, 30000);

  it('S3c-2 shows a high-priority separation warning from a flight and hides ordinary information', async () => {
    const tree = defaultTree();
    const upper = motorMounts(tree)[0]!.id!;
    const booster = { ...testMotor(false, 3), ignition: { event: 'launch' as const, delay: 0 } };
    tree.components.push({ type: 'stage', id: 'lower', name: 'Booster', separationEvent: 'launch', separationDelay: 0.03,
      children: [{ type: 'bodytube', id: 'lower-tube', length: 0.15, outerRadius: 0.016, thickness: 0.001, motorMount: true }] });
    const result = await simulateDesign({ tree, mountMotors: { [upper]: booster, 'lower-tube': booster },
      launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null }, savedConfigs: [], activeConfigId: null });
    expect(result.run.simWarnings).toContainEqual(expect.objectContaining({ key: 'EARLY_SEPARATION', priority: 'HIGH' }));
    mount({ run: { ...result.run, simWarnings: [...result.run.simWarnings ?? [],
      { key: 'Other', message: 'Ordinary simulator information', priority: 'LOW' }] } });
    expect(host.textContent).toContain('Stage separated before clearing the launch guide');
    expect(host.textContent).not.toContain('Ordinary simulator information');
  }, 30000);
  it('Dec21:S3c-g5 reuses configuration labels and sort order after a launch-field edit', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ configurationSort: 'name' }));
    const configs = ['Zulu', 'Alpha', 'Bravo'].map(name => ({ id: name, name, motors: {}, isDefault: false }));
    const labels = vi.mocked(savedConfigLabel);
    const sort = vi.mocked(sortConfigurations);
    labels.mockClear();
    sort.mockClear();
    mount({ configs });
    const calls = labels.mock.calls.length;
    const sortCalls = sort.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    expect(sortCalls).toBeGreaterThan(0);
    mount({ configs, launch: { ...DEFAULT_CONDITIONS, windAverage: 6 } });
    expect(labels).toHaveBeenCalledTimes(calls);
    expect(sort).toHaveBeenCalledTimes(sortCalls);
    expect(calls).toBe(configs.length);
    expect([...host.querySelectorAll('option[value^="config:"]')].map(option => option.textContent))
      .toEqual(['Alpha', 'Bravo', 'Zulu']);
  });

  it('Dec21:S3c-5 / FLY-ADVICE-1 shows every report Danger alongside the simulator warnings once', () => {
    const hard = 'Rod-exit speed below the limit can make the rocket leave the guide unstable.';
    const advisory = 'The recovery device opens above the preferred speed.';
    const duplicate = 'The flight stopped early — the results are incomplete — The motor burned out without lifting the rocket.';
    mount({ run: { ...RUN, rodExitVelocity: 10, safeLiftoffSpeed: false,
      comments: [hard, advisory, duplicate].join(' | '),
      commentLevels: ['warning', 'warning', 'warning'], commentTypes: ['rod-exit-low', 'opening-speed', 'SIM_ABORT'],
      simWarnings: [{ key: 'SIM_ABORT', message: 'The motor burned out without lifting the rocket.' }] } });
    expect(host.textContent).toContain(hard);
    expect(host.textContent).toContain(advisory);
    expect(host.textContent!.match(/The motor burned out without lifting the rocket\./g)).toHaveLength(1);
    mount({ run: RUN });
    expect(host.textContent).not.toContain(hard);
  });
  it('FLY-ADVICE-1 folds an acknowledged recovery Danger and leaves its Caution on Results', () => {
    const landing = 'Landing under Main at 9 m/s, above your landing target.';
    const caution = 'The drogue descent is a little fast.';
    const ack = { type: 'landing-rate', subject: [['id', 'main']], value: 9, tier: 'danger' } as const;
    const run = { ...RUN, id: 'landing', comments: [landing, caution].join(' | '), commentLevels: ['warning', 'caution'],
      commentTypes: ['landing-rate', 'drogue-descent'], commentAcks: [ack, null] } as unknown as SimRun;
    mount({ run, warningAck: { acks: [], onChange: () => {} } });
    expect(host.textContent).toContain(landing);
    expect(host.textContent).not.toContain(caution);
    expect(host.querySelector('button[data-ack-index]')?.textContent).toBe('Acknowledge');
    mount({ run, warningAck: { acks: [ack], onChange: () => {} } });
    expect(host.textContent).toContain('1 acknowledged danger');
    expect(host.querySelector('button[data-ack-index]')?.textContent).toBe('Un-acknowledge');
  });

  it('Dec21:BL-7 lets the rocket column shrink and the motor button wrap a long name', () => {
    // happy-dom does not measure layout. Lock the properties used by the phone cascade.
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8');
    mount({ motorLabel: 'J1026CT-P', run: { ...RUN, maxVelocity: 1365 } });
    expect(host.querySelector('.fly-motor')?.textContent).toContain('J1026CT-PChange');
    const phoneRules = css.match(/@media \(max-width: 767px\)\s*\{([\s\S]*?)\n\}/g)
      ?.find(block => block.includes('.fly-rocket'));
    const narrowRules = css.match(/@media \(width < 375px\)\s*\{([\s\S]*?)\n\}/)?.[1];
    expect(phoneRules).toMatch(/\.fly-rocket\s*\{\s*flex-basis: 138px;/);
    expect(narrowRules).toMatch(/\.fly-rocket\s*\{[^}]*flex-basis:\s*min\(138px,\s*\d+%\)/);
    expect(narrowRules).toMatch(/\.fly-rocket [^{]*\.roll-slider\s*\{[^}]*min-width: 0;[^}]*width: 100%;/);
    expect(/\.fly-motor\s*\{[^}]*flex-wrap:\s*wrap/.test(css)).toBe(true);
    expect(/\.fly-motor-name\s*\{[^}]*overflow-wrap:\s*anywhere/.test(css)).toBe(true);
    expect(narrowRules).toMatch(/\.fly-stat \.stat-value\s*\{[^}]*font-size:\s*clamp\(/);
    expect(css).toMatch(/\.fly-stat \.stat-value\s*\{\s*font-size: 20px;/);
    expect(css.match(/\.fly-head\s*\{[^}]+\}/)?.[0]).not.toContain('overflow-wrap');
    // A figure that does not fit breaks before its unit, at every width.
    expect(host.querySelector('.fly-stat .stat-value wbr + .stat-unit')).not.toBeNull();
    expect(css).not.toMatch(/\bwbr\s*\{/);
  });

  it('Dec21:S3c-g1 names the personal band next to the live stability badge before launch', () => {
    mount({ run: null });
    expect(host.textContent).not.toContain('Your stability band');
    mount({ run: null, info: { ...INFO as object, stabilityCalibers: 0.6, stabilityFloorCal: 0.5,
      safetyLimits: { minStaticMargin: 0.5 } } as never });
    expect(host.querySelector('.fly-head + .download-caption')?.textContent).toBe('Your stability band 0.5–3 cal (default 1–3 cal)');
    const badge = () => host.querySelector('.fly-stability')!.className;
    const accepted = badge();
    mount({ run: null, info: { ...INFO as object, stabilityCalibers: 0.6 } as never });
    expect(badge()).not.toBe(accepted); // 0.6 cal passes only under the personal minimum
    mount({ run: null, info: { ...INFO as object, safetyLimits: { maxStaticMargin: 4 } } as never });
    expect(host.querySelector('.fly-head + .download-caption')?.textContent).toBe('Your stability band 1–4 cal (default 1–3 cal)');
  });
  it('Dec21:S3a-5 carries the Batch stage-override and omitted-motor cautions with the selected flight', () => {
    const included = 'The stage weight still includes “Unlisted E20” from the RASAero file.';
    const unresolved = 'Unresolved motors were left out of this flight (“Unlisted E22”).';
    const nozzle = 'The nozzle data did not load, so this flight has no pressure correction.';
    mount({ run: { ...RUN, id: 'batch-stage-override', batch: true,
      comments: `${included} | ${unresolved} | ${nozzle}`, commentLevels: ['caution', 'caution', 'caution'],
      commentTypes: ['batch-included-motor', 'unresolved-motors', 'nozzle-data-unavailable'] } });
    for (const text of [included, unresolved, nozzle]) expect(host.textContent).toContain(text);
    mount({ run: RUN });
    for (const text of [included, unresolved, nozzle]) expect(host.textContent).not.toContain(text);
  });

  it.each(['names', 'mounts'])('Dec21:S3c-7 qualifies the archived scalar with recorded peer %s', evidence => {
    mount({ run: { ...RUN, ...(evidence === 'names' ? { boosterMotors: ['Booster motor'] } : { batchMounts: [
      { mountId: 'a', mountName: 'Main mount', motor: 'Main motor', role: 'candidate', count: 1 },
      { mountId: 'b', mountName: 'Booster mount', motor: 'Booster motor', role: 'kept', count: 1 },
    ] }) } });
    expect(host.textContent).toContain('Legacy summary optimum');
    expect(host.textContent).toContain('4.8 s');
    expect(host.textContent).toContain('Per-mount optima unavailable');
  });
  it('W4-r44 hands off a configuration select that disables while the loadout is pending', () => {
    const configs = [{ id: 'pending', name: 'Pending', isDefault: false, motors: {} }];
    mount({ configs, onApplyConfig: () => mount({ configs, configurationLoading: true }) });
    const chooser = host.querySelector<HTMLSelectElement>('[aria-label="Flight configuration"]')!;
    chooser.focus();
    act(() => {
      chooser.value = 'config:pending';
      chooser.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(chooser.disabled).toBe(true);
    expect(document.activeElement?.classList.contains('fly-motor')).toBe(true);
  });
  it('ADV A25:6-1 hides partial-build stability and drawing markers', () => {
    mount({ completeLoadout: false });
    expect(host.querySelector('.fly-stability')).toBeNull();
    expect(host.querySelectorAll('[data-loadout-figures]')).toHaveLength(0);
    expect(host.textContent).toContain('Complete-loadout CG, CP and stability unavailable');
  });
  it.each(['mixed', 'launch', 'archived'])('S3c-6 shows both recorded optimum delays on Fly (%s)', kind => {
    const motorConfig = kind === 'mixed' ? 'mixed 2+2' : undefined;
    const delayResolution = testResolution([['a', testMotor()], ['b', testMotor()]], [4, 7]);
    delayResolution.mounts[0]!.mountName = 'Pair A';
    delayResolution.mounts[1]!.mountName = 'Pair B';
    mount({ run: { ...RUN, motorConfig, batchMounts: kind === 'archived' ? undefined : [
      { mountId: 'a', mountName: 'Pair A', motor: 'A', role: 'candidate', count: 2 },
      { mountId: 'b', mountName: 'Pair B', motor: 'B', role: motorConfig ? 'candidate' : 'kept', count: 2 },
    ], delayResolution } });
    expect(host.textContent).toContain('Pair A: 4.0 s; Pair B: 7.0 s');
    const optimum = [...host.querySelectorAll('.fly-stat')].find(el => el.querySelector('.stat-label')?.textContent === 'Optimum delay');
    expect(optimum?.querySelector('.stat-unit')).toBeNull();
  });
  it('r3 names the complete recorded Launch loadout in the stale-flight banner', () => {
    mount({ run: { ...RUN, rocket: 'Rocket', motor: 'Core motor', batchMounts: [
      { mountId: 'a', mountName: 'Core', motor: 'Core motor', role: 'candidate', count: 1 },
      { mountId: 'b', mountName: 'Ring', motor: 'Ring motor', role: 'kept', count: 4 },
    ] }, changedSince: ['motor'] });
    expect(host.querySelector('.fly-stale')?.textContent).toContain('Core motor in Core; Ring motor ×4 in Ring');
  });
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
    host.remove();
    localStorage.clear();
  });

  it('W1F r3 lists recorded peers without multiplying the lead in the stale-flight banner', () => {
    mount({ run: { ...RUN, motor: 'M1780NT', manufacturer: 'AeroTech', motorCount: 2,
      boosterMotors: ['K1499N', 'K1499N'], delayS: 14 }, changedSince: ['wind'] });
    expect(host.querySelector('.fly-stale strong')?.textContent)
      .toBe('AeroTech M1780NT-14 + K1499N + K1499N · mount breakdown unavailable');
  });

  it('J6 discloses a stopped flight beside its pad-side figures', () => {
    mount({ run: { ...RUN, simWarnings: [{ key: 'SIM_ABORT', message: 'TUMBLE_UNDER_THRUST', priority: 'HIGH' }] } });
    expect(host.querySelector('.fly-col .message-danger')).not.toBeNull();
  });

  it('calls the height of a flight that stopped on its way up the highest recorded one', () => {
    const label = () => host.querySelector('.fly-stats .stat-label')?.textContent;
    mount({ run: { ...RUN, mainFlightEvents: { apogee: false, landing: false } } });
    expect(label()).toBe('Apogee (highest recorded)');
    mount({ run: { ...RUN, mainFlightEvents: { apogee: true, landing: true } } });
    expect(label()).toBe('Apogee');
  });

  it('J6 discloses active thrust imbalance before Launch', () => {
    mount({ thrustWarnings: [{ key: 'ASYMMETRIC_THRUST_DANGER', message: 'Unequal motors', priority: 'HIGH' }] });
    expect(host.querySelector('.message-danger')?.textContent).toContain('Unbalanced thrust');
  });

  it('N032 phone apogee follows Altitude independently of horizontal distance', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ daylight: true, units: { altitude: 'ft', distance: 'km' } }));
    const run = { ...RUN, maxAltitude: 304.8 };
    const before = structuredClone(run);
    mount({ run });
    expect(host.textContent).toContain('1000');
    expect(host.textContent).not.toContain('0.305');
    expect(run).toEqual(before);
  });

  it.each(['G80T in Inner Tube', 'E30T in Tube 1, Tube 3; E20 in Tube 2, Tube 4', 'Batch loadout not recorded'])(
    'r4-1 shows the recorded batch loadout on Fly: %s', flightConfig => {
      mount({ run: { ...RUN, batch: true, flightConfig } });
      const expected = flightConfig === 'Batch loadout not recorded' ? 'loadout not recorded' : flightConfig;
      expect(host.textContent).toContain(`Flight: Batch · ${expected} ·`);
    });

  it('shows recorded batch loadout even when the base configuration was not recorded', () => {
    mount({ run: { ...RUN, batch: true, batchMounts: [
      { mountId: 'a', mountName: 'MMT 1', role: 'candidate', motor: 'M1780NT', count: 1 },
      { mountId: 'b', mountName: 'MMT 2', role: 'kept', motor: 'K1499N', count: 1 },
    ] } });
    expect(host.textContent).toContain('Flight: Batch · M1780NT in MMT 1; K1499N in MMT 2 ·');
  });

  it('RES-1 names the selected historical flight and applies configurations or None once', () => {
    const config = { id: 'club', name: 'Club day', isDefault: true, motors: {} };
    const onApplyConfig = vi.fn();
    const onClearConfig = vi.fn();
    mount({ configs: [config], activeConfigId: 'club', onApplyConfig, onClearConfig,
      run: { ...RUN, flightConfig: 'Yesterday', when: 1755000000000 } });
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    expect(select).not.toBeNull();
    expect(select.selectedOptions[0]!.textContent).toBe('Club day — file default');
    expect(host.textContent).toContain('Flight: Yesterday ·');
    act(() => { select.value = 'none'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(onClearConfig).toHaveBeenCalledTimes(1);
    act(() => { select.value = 'config:club'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(onApplyConfig).toHaveBeenCalledExactlyOnceWith(config);
    mount({ configs: [config], activeConfigId: null, hasWorkingSettings: true });
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!.selectedOptions[0]!.textContent)
      .toBe('Working settings (not saved)');
    expect(host.textContent).toContain('Not recorded');
  });

  it.each([
    ['name', ['alpha', 'zulu']],
    ['motor', ['zulu', 'alpha']],
    ['motor-desc', ['alpha', 'zulu']],
  ] as const)('S3c-g3 follows the saved %s configuration sort on Fly', (configurationSort, order) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ configurationSort }));
    const configs = [
      { id: 'zulu', name: 'Zulu', isDefault: true, motors: {}, unmatched: ['A8'] },
      { id: 'alpha', name: 'Alpha', isDefault: false, motors: {}, unmatched: ['C6'] },
    ];
    mount({ configs, activeConfigId: 'zulu' });
    const options = [...host.querySelectorAll<HTMLOptionElement>('select[aria-label="Flight configuration"] option')];
    expect(options.filter(o => o.value.startsWith('config:')).map(o => o.value)).toEqual(order.map(id => `config:${id}`));
    expect(options.find(o => o.selected)?.value).toBe('config:zulu');
    expect(configs.map(c => c.id)).toEqual(['zulu', 'alpha']);
  });

  it('W2-WARN shows the same surface-wind Caution on phone Fly without disabling Launch', () => {
    mount({ launch: { ...DEFAULT_CONDITIONS, windAverage: 9 } });
    expect(host.querySelector('.message-caution')?.textContent).toContain('Surface wind average');
    const launch = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Launch');
    expect(launch?.disabled).toBe(false);
  });

  it('K1 marks an unflown recovery weight as an estimate', () => {
    mount({ recovery: { state: 'ok', mass: 1, multiStage: true, estimate: true, note: 'Separation is assumed; confirm with a flight.' } });
    expect(host.textContent).toContain('Recovery weight (estimate)');
    expect(host.querySelector('.fly-stats + .download-caption')?.textContent)
      .toBe('Separation is assumed; confirm with a flight.');
  });

  it.each(['Hybrid', 'none'])('RES-1b does not name an unverified imported configuration %s on Fly', flightConfig => {
    for (const flightConfigId of [undefined, 'unmatched']) {
      mount({ run: { ...RUN, importedSummary: true, flightConfig, flightConfigId } });
      expect(host.textContent).toContain('Not recorded');
      expect(host.textContent).not.toContain(`Flight: ${flightConfig}`);
    }
  });

  it.each([true, false])('shares Rod length help with allowance %s', (allowance) => {
    mount({ tree: { components: [{ type: 'railbutton' }] }, launch: { ...DEFAULT_CONDITIONS, launchGuideAllowance: allowance } });
    expect(host.textContent).toContain(rodLengthHelp(true, allowance));
    expect(host.textContent).toContain(allowance ? 'allowance on' : 'allowance off');
    mount();
    expect(host.textContent).toContain(rodLengthHelp(false));
  });

  it.each(['°', 'rad'])('writes Rod aim help in the preferred angle unit (%s)', (angle) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ daylight: true, units: { angle } }));
    mount();
    const help = labelledBox(host, 'Rod aim')!.closest('.field')!.getAttribute('title');
    expect(help).toBe(rodAimHelp({ ...INITIAL_UNITS, angle }));
    expect(help!.includes('3.142 rad (180°)')).toBe(angle === 'rad');
  });

  function mount(over: Partial<Parameters<typeof FlyScreen>[0]> = {}) {
    const calls: string[] = [];
    act(() => root.render(
      <PrefsProvider>
        <FlyScreen
          tree={TREE}
          info={INFO}
          run={RUN}
          motorLabel="Estes C6-5"
          launch={DEFAULT_CONDITIONS}
          onLaunchChange={() => calls.push('launch-change')}
          onLaunch={() => calls.push('launch')}
          simulating={false}
          canLaunch
          onChangeMotor={() => calls.push('change-motor')}
          onCompare={() => calls.push('compare')}
          canCompare
          {...over}
        />
      </PrefsProvider>,
    ));
    return calls;
  }
  it('starts another flight with the mute panel closed', () => {
    const simWarnings = ['MOTOR_TOO_LONG', 'MOTOR_TOO_WIDE'].map(key => ({ key, message: '' }));
    const panel = () => host.querySelector('.notes-mute-panel');
    mount({ run: { ...RUN, id: 'first', simWarnings } });
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Mute note types…')!.click());
    mount({ run: { ...RUN, id: 'first', simWarnings } });
    expect(panel()).not.toBeNull();
    mount({ run: { ...RUN, id: 'second', simWarnings } });
    expect(panel()).toBeNull();
  });
  it('keeps the focus on the screen when the flight goes with the note that had it', () => {
    mount({ run: { ...RUN, id: 'first', simWarnings: [{ key: 'MOTOR_TOO_LONG', message: '' }, { key: 'MOTOR_TOO_WIDE', message: '' }] } });
    const header = host.querySelector<HTMLElement>('.notes-header button')!;
    header.focus();
    expect(document.activeElement).toBe(header);
    mount({ run: null });
    expect(host.querySelector('.notes-header')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('main.fly-screen'));
  });
  it('updates established status regions when a flight becomes stale', () => {
    const run = { ...RUN, motor: 'C6', manufacturer: 'Estes', delayS: 5, when: 0 };
    mount({ run, changedSince: [], staleModel: undefined });
    const regions = new Set(host.querySelectorAll('[role="status"]'));
    for (const region of host.querySelectorAll('.fly-col > [role="status"]')) expect(region.className).toBe('sr-only');
    mount({ run, changedSince: ['the motor'], staleModel: 'Classic' });
    const notes = [...host.querySelectorAll('.fly-stale')];
    expect(notes).toHaveLength(2);
    for (const note of notes) expect(regions.has(note.closest('[role="status"]')!)).toBe(true);
  });

  it.each([undefined, '5', null, {}, Infinity])('storage hardening: draws unavailable optimum delay (%j)', (optimumDelayS) => {
    mount({ run: { ...RUN, optimumDelayS } as SimRun });
    const tile = [...host.querySelectorAll('.fly-stats > *')].find((el) => el.textContent?.includes('Optimum delay'))!;
    expect(tile.querySelector('.stat-value')?.textContent).toBe('—');
    mount();
    expect(host.querySelector('.fly-stats')?.textContent).toContain('4.8');
  });

  /**
   * Audit 2026-09-30: FlyScreen handed its drawing a fresh `motors={{}}` on
   * every render, and the drawing's layout is memoised on `motors`, so each
   * FlyScreen render — every App render, each keystroke in its own launch
   * fields — walked the whole design again, on the phone, the slowest target.
   */
  it('does not lay the drawing out again when nothing it draws has changed', () => {
    const tree = { name: 'Field Bird', components: [{ id: 'bt', type: 'bodytube', length: 0.3, outerRadius: 0.012 }] } as never;
    mount({ tree });
    const laidOut = vi.mocked(layoutSchematic).mock.calls.length;
    expect(laidOut, 'the drawing was never laid out at all').toBeGreaterThan(0);
    // What typing in Wind avg does: App renders again with new launch conditions.
    mount({ tree, launch: { ...DEFAULT_CONDITIONS, windAverage: 3 } });
    mount({ tree, launch: { ...DEFAULT_CONDITIONS, windAverage: 3.5 } });
    expect(vi.mocked(layoutSchematic).mock.calls.length).toBe(laidOut);
  });

  it('shows the winds aloft summary on the phone', () => {
    mount({ launch: { ...DEFAULT_CONDITIONS, windLevels: [{ altitude: 10, speed: 4, direction: 0 }, { altitude: 500, speed: 10, direction: 0.2 }] } });
    expect(host.textContent).toContain('Winds aloft: 2 levels to 500 m (1,640.4 ft) above ground');
    expect(host.textContent).toContain('Wind avg is the surface wind');
  });

  it.each([
    ['search', 'Gerlach, Nevada, US', ['https://www.geonames.org/']],
    ['coordinates', '40.870° N, 119.060° W', []],
  ] as const)('Dec21:S3c-b14 credits a saved %s forecast profile without a weather receipt', (method, place, placesCredit) => {
    mount({ launch: { ...DEFAULT_CONDITIONS, windLevels: [{ altitude: 10, speed: 4, direction: 0 }],
      windProfileSource: { kind: 'open-meteo', place, method,
        validUnix: Date.UTC(2026, 8, 26, 21) / 1000, surfaceFromDeg: 294 } } });
    const receipt = host.querySelector('.fly-weather')!;
    expect(receipt?.textContent).toContain(`${place} · 9:00 PM UTC, Sat 26 Sep 2026`);
    expect([...receipt.querySelectorAll('a')].map(a => a.getAttribute('href'))).toEqual([
      'https://open-meteo.com/', 'https://creativecommons.org/licenses/by/4.0/', ...placesCredit,
    ]);
  });

  it('S3c-b11 announces the surface-wind caution on Fly and describes Wind avg', () => {
    mount({ launch: { ...DEFAULT_CONDITIONS, windAverage: 8.9408 } });
    const input = labelledBox(host, 'Wind avg')!;
    const statuses = new Set(host.querySelectorAll('[role="status"]'));
    expect(input.hasAttribute('aria-describedby')).toBe(false);
    mount({ launch: { ...DEFAULT_CONDITIONS, windAverage: 9 } });
    const note = document.getElementById(input.getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toContain('Surface wind average');
    expect(statuses.has(note!.closest('[role="status"]')!)).toBe(true);
  });

  it('shows the four field numbers, the stability verdict, and the motor', () => {
    mount();
    const labels = Array.from(host.querySelectorAll('.fly-stat .stat-label')).map((el) => el.textContent);
    expect(labels).toEqual(['Apogee', 'Optimum delay', 'Descent', 'Max velocity']);
    expect(host.querySelector('.fly-stability')?.textContent).toContain('1.52 cal');
    expect(host.querySelector('.fly-stability')?.className).toContain('stability-good');
    expect(host.querySelector('.fly-stability .sr-only')?.textContent).toBe('stable ');
    expect(host.querySelector('.fly-stability [aria-hidden="true"]')?.textContent).toBe('✓');
    expect(host.querySelector('.fly-motor-name')?.textContent).toBe('Estes C6-5');
    expect(host.querySelector('.fly-name')?.textContent).toBe('Field Bird');
  });

  // Weather build, step 2 (decision D2): the pad-side conditions are the four
  // someone standing at the rail changes — Rod aim among them, beside the Rod
  // angle it only matters with — in the panel's own bounds.
  it('offers the four pad-side launch conditions, Rod aim beside Rod angle', () => {
    mount();
    const inputs = Array.from(host.querySelectorAll<HTMLInputElement>('.fly-conditions input'));
    // Each named by its own visible label (label.control), no aria-label copy.
    expect(['Rod angle', 'Rod aim', 'Rod length', 'Wind avg'].map((w) => labelledBox(host, w)))
      .toEqual(inputs);
    expect(inputs.every((i) => i.getAttribute('aria-label') === null)).toBe(true);
    // A design from before the field: the aim reads 0, not blank or NaN.
    expect(inputs[1]!.value).toBe('0');
    expect(inputs[1]!.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('never lies before the first flight — dashes, not zeros', () => {
    mount({ run: null });
    const values = Array.from(host.querySelectorAll('.fly-stat .stat-value')).map((el) => el.textContent);
    expect(values).toEqual(['—', '—', '—', '—']);
    // Review of b9-int: no flight, no "Not recorded" — that names a run whose
    // configuration was not stored, and there is no run.
    expect(host.textContent).not.toContain('Not recorded');
    expect(host.textContent).not.toContain('Flight:');
  });

  it('words the no-saved-configuration line for working settings with no motor loaded, and None clears them', () => {
    const onClearConfig = vi.fn();
    mount({ configs: [], activeConfigId: null, hasWorkingSettings: true, motorLabel: null, onClearConfig });
    expect(host.textContent).toContain('No saved configurations — working settings, with no motor loaded');
    expect(host.textContent).not.toContain('the loaded motors fly');
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    expect(select.value).toBe('working');
    act(() => { select.value = 'none'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(onClearConfig).toHaveBeenCalledTimes(1);
    mount({ configs: [], activeConfigId: null, hasWorkingSettings: true });
    expect(host.textContent).toContain('No saved configurations — the loaded motors fly as a working set');
  });

  it('routes the three actions', () => {
    const calls = mount();
    act(() => { (host.querySelector('.fly-motor') as HTMLButtonElement).click(); });
    act(() => { (host.querySelector('.fly-compare') as HTMLButtonElement).click(); });
    act(() => { (host.querySelector('.fly-launch') as HTMLButtonElement).click(); });
    expect(calls).toEqual(['change-motor', 'compare', 'launch']);
  });

  it('disables Launch when no motor is loaded, and hides Compare when staged', () => {
    mount({ canLaunch: false, canCompare: false, motorLabel: null });
    expect((host.querySelector('.fly-launch') as HTMLButtonElement).disabled).toBe(true);
    expect(host.querySelector('.fly-compare')).toBeFalsy();
    expect(host.querySelector('.fly-motor-name')?.textContent).toBe('none loaded');
  });

  /**
   * A selected history run is a flight of whatever rocket it was — and this is
   * the phone home screen, where the optimum delay is the number people set at
   * the pad. The screen got only the MODEL mark, so a run of another rocket,
   * motor or launch conditions showed its apogee, delay and descent here
   * unmarked, beside a Recovery-weight tile that follows the motor loaded now
   * (audit 2026-09-22).
   */
  describe('a flight that no longer describes the design', () => {
    const FLOWN = {
      ...RUN, when: Date.now(), motor: 'C6', manufacturer: 'Estes', delayS: 3,
    } as SimRun;
    const notes = () => Array.from(host.querySelectorAll('.fly-stale')).map((el) => el.textContent ?? '');
    it('says an ambiguous flight may predate the aero change', () => {
      mount({ run: FLOWN, changedSince: ['this run may predate the transonic and ogive aerodynamics physics'] });
      expect(notes()[0]).toContain('this run may predate the transonic and ogive aerodynamics physics. Press Launch');
      expect(notes()[0]).not.toContain('changed since');
    });
    it('keeps a stale legacy flight with absent motor text readable', () => {
      const legacy = { ...FLOWN, id: 'absent' };
      delete (legacy as Partial<SimRun>).motor;
      addRun(legacy);
      expect(() => mount({ run: loadRuns()[0], changedSince: ['the design'] })).not.toThrow();
      expect(notes()[0]).toContain('Flown with');
      expect(notes()[0]).not.toContain('undefined');
    });
    it('hangs no delay on a stored single-motor flight read back with an empty motor', () => {
      addRun({ ...FLOWN, id: 'empty-motor', motor: '' });
      mount({ run: loadRuns()[0], changedSince: ['the design'] });
      expect(notes()[0]).toContain('Flown with Estes — today at');
      expect(notes()[0]).not.toContain('-3');
    });

    it('says what flew and what changed since, and sends the user to Launch', () => {
      mount({ run: FLOWN, changedSince: ['the motor'] });
      expect(notes()).toHaveLength(1);
      expect(notes()[0]).toMatch(/Flown with Estes C6-3 today at .+ — the motor changed since\. Press Launch/);
    });

    it.each([
      ['176H123-12A', 'H123-12A', '176H123-9', '232H123-9'],
      ['232H123-14A', 'H123-14A', '232H123-9', '176H123-9'],
    ])('retains the flown %s identity after reload beside a different loaded motor',
      (motorDesignation, motor, flownLabel, loadedLabel) => {
        addRun({ ...FLOWN, id: 'clashing-motor', manufacturer: 'Cesaroni', motor,
          motorDesignation, delayS: 9 });
        const [run] = loadRuns();
        expect(run?.motorDesignation).toBe(motorDesignation);
        mount({ run, motorLabel: loadedLabel, changedSince: ['the motor'] });
        expect(notes()[0]).toContain(`Flown with Cesaroni ${flownLabel} today at `);
        expect(host.querySelector('.fly-motor-name')?.textContent).toBe(loadedLabel);
        const table = runsToTable([run!]);
        expect(table.rows[0]![table.headers.indexOf('Designation')]).toBe(motor);
      });

    it('keeps the previous flown-with text for saved runs without a raw designation', () => {
      addRun({ ...FLOWN, id: 'legacy-motor', manufacturer: 'Cesaroni', motor: 'H123-12A', delayS: 9 });
      const [run] = loadRuns();
      expect(run).not.toHaveProperty('motorDesignation');
      mount({ run, changedSince: ['the motor'] });
      expect(notes()[0]).toContain('Flown with Cesaroni H123-9 today at ');
    });

    it('lists every change, the way the Results tab does', () => {
      mount({ run: FLOWN, changedSince: ['the design', 'the launch conditions'] });
      expect(notes()[0]).toContain('the design and the launch conditions changed since');
    });

    it('prints a verified plugged purchase name once in the stale-run notice', () => {
      const run = { ...FLOWN, manufacturer: 'AeroTech', motor: 'I65W', motorDisplayName: 'I65W-PS', delayS: Infinity };
      mount({ run, changedSince: ['the design'] });
      expect(notes()[0]).toContain('Flown with AeroTech I65W-PS today at ');
    });

    it('names a plugged motor as plugged, not as an Infinity-second delay', () => {
      mount({ run: { ...FLOWN, delayS: Infinity }, changedSince: ['the design'] });
      expect(notes()[0]).toContain('Estes C6-P');
    });

    it.each([
      ['Cesaroni', 'J453-16A', 12, 'Cesaroni J453-12'],
      ['AeroTech', 'F115SN-12A', 8, 'AeroTech F115SN-8'],
      ['AeroTech', 'N1975W-PS', Infinity, 'AeroTech N1975W-PS'],
    ])('uses the shared flown motor label for %s %s', (manufacturer, motor, delayS, label) => {
      mount({ run: { ...FLOWN, manufacturer, motor, delayS }, changedSince: ['the design'] });
      expect(notes()[0]).toContain(`Flown with ${label} today at `);
    });

    it('names a Batch combination as the report header does, with no delay hung on its last leg', () => {
      // Batch stores a combination with the whole label as `motor` and the
      // manufacturers '+'-joined; it carries a conditions key, so a change of
      // launch conditions shows this note for it.
      mount({
        run: {
          ...FLOWN, motor: '4× G80 + 2× F39', manufacturer: 'AT+CTI', delayS: 7, motorConfig: 'mixed 4+2',
          motorDesignation: 'G80',
        },
        changedSince: ['the launch conditions'],
      });
      expect(notes()[0]).toMatch(/Flown with 4× G80 \+ 2× F39 \(AT\+CTI\) today at .+ — the launch conditions changed since/);
      expect(notes()[0]).not.toContain('F39-7');
    });

    it('names a stored mixed run that lacks its motor without "undefined" (closure audit of v0.194, row E)', () => {
      const { motor: _motor, ...stored } = { ...FLOWN, manufacturer: 'AT+CTI', delayS: 7, motorConfig: 'mixed 4+2' };
      mount({ run: stored as typeof FLOWN, changedSince: ['the design'] });
      expect(notes()[0]).toMatch(/Flown with — \(AT\+CTI\) today at /);
      expect(notes()[0]).not.toContain('undefined');
    });

    it('a single-motor Batch row keeps the single-motor form', () => {
      mount({ run: { ...FLOWN, motorConfig: 'single' }, changedSince: ['the design'] });
      expect(notes()[0]).toContain('Estes C6-3');
    });

    it('Dec21:S3c-8 discloses an unknown design match with the recorded date and clears it when a match is known', () => {
      mount({ run: FLOWN, changedSince: [] });
      expect(notes()).toEqual([]);
      mount({ run: FLOWN, changedSince: null });
      expect(notes()).toEqual([`Saved flight ${formatRunWhenProse(FLOWN.when)}. Design match unknown. Press Launch to fly the current design.`]);
      mount({ run: null, changedSince: null });
      expect(notes()).toEqual([]);
    });

    it('keeps the model note as well — they are different reasons', () => {
      mount({ run: FLOWN, changedSince: ['the motor'], staleModel: 'Extended Barrowman' });
      expect(notes()).toHaveLength(2);
      expect(notes()[0]).toContain('Extended Barrowman');
    });
  });

  /**
   * Recovery weight is the mass under the chute — dry rocket plus the SPENT
   * casing, not pad weight. It needs no flight, only a motor, so it is the one
   * number on this screen that reads before Launch is pressed.
   */
  describe('recovery weight', () => {
    const statText = (label: string) => Array.from(host.querySelectorAll('.fly-stat'))
      .find((el) => el.querySelector('.stat-label')?.textContent === label)
      ?.querySelector('.stat-value')?.textContent;

    it('reads in the user’s mass unit, with the unit beside it', () => {
      mount({ recovery: { state: 'ok', mass: 8.786, multiStage: false } });
      // Default preference is grams (SI), so 8.786 kg reads as 8786.
      expect(statText('Recovery weight')).toBe('8786g');
    });

    it('asks for a motor rather than showing a number — the owner’s rule', () => {
      mount({ recovery: { state: 'no-motor' } });
      expect(statText('Recovery weight')).toBe('load a motor');
      const tile = Array.from(host.querySelectorAll('.fly-stat'))
        .find((el) => el.querySelector('.stat-label')?.textContent === 'Recovery weight');
      expect(tile?.getAttribute('title')).toMatch(/Load a motor/);
      // Muted, so a sentence never reads as a value.
      expect(tile?.querySelector('.stat-value')?.className).toContain('stat-value-muted');
    });

    it('dashes, with the reason on the tile, when the design cannot answer', () => {
      mount({ recovery: { state: 'unavailable', reason: 'strap-on boosters separate' } });
      expect(statText('Recovery weight')).toBe('—');
      const tile = Array.from(host.querySelectorAll('.fly-stat'))
        .find((el) => el.querySelector('.stat-label')?.textContent === 'Recovery weight');
      expect(tile?.getAttribute('title')).toContain('strap-on boosters separate');
    });

    it('is absent entirely when nothing computed it (no build)', () => {
      mount();
      const labels = Array.from(host.querySelectorAll('.fly-stat .stat-label'))
        .map((el) => el.textContent);
      expect(labels).not.toContain('Recovery weight');
    });
  });

  /**
   * ☁ GET WEATHER on the phone (weather build, step 3, owner decision D3
   * default): the same App dialog as the Launch panel's. The Fly screen gets
   * no gust estimate and no σ field — a bulk write of σ is never offered.
   */
  describe('the weather button', () => {
    it('opens App’s weather dialog, and is absent without it', () => {
      mount();
      expect(host.querySelector('.weather-btn')).toBeNull();
      let asked = 0;
      mount({ onGetWeather: () => { asked++; } });
      const btn = host.querySelector<HTMLButtonElement>('.weather-btn')!;
      expect(btn.textContent).toBe('☁ Get weather…');
      act(() => btn.click());
      expect(asked).toBe(1);
    });

    it('greys out offline and says why', () => {
      mount({ onGetWeather: () => {} });
      act(() => { window.dispatchEvent(new Event('offline')); });
      const btn = host.querySelector<HTMLButtonElement>('.weather-btn')!;
      expect(btn.disabled).toBe(true);
      expect(btn.title).toMatch(/^Needs a connection/);
      act(() => { window.dispatchEvent(new Event('online')); });
      expect(host.querySelector<HTMLButtonElement>('.weather-btn')!.disabled).toBe(false);
    });

    it('drops the forecast credit after editing away the only applied value with imported winds aloft', () => {
      const weather: WeatherSnapshot = {
        v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
        place: { label: 'Launch site', latitudeDeg: 40, longitudeDeg: -119, method: 'coordinates' },
        grid: { latitudeDeg: 40, longitudeDeg: -119 }, demElevationM: null,
        forAltitudeM: 0, timezone: 'UTC', validUnix: 0, retrievedAt: new Date(0).toISOString(),
        fetched: { temperatureC: 20, pressureHPa: null, windSpeedMs: null, windGustMs: null, windFromDeg: null },
        applied: { temperatureC: 20 }, before: { temperatureC: null },
      };
      const launch = {
        ...DEFAULT_CONDITIONS, temperatureC: 20,
        windLevels: [{ altitude: 0, speed: 5, direction: 0 }],
        windProfileSource: { kind: 'ork' as const },
      };
      mount({ launch, weather });
      expect(host.querySelector('a[href="https://open-meteo.com/"]')).toBeTruthy();
      mount({ launch: { ...launch, temperatureC: 22 }, weather });
      expect(host.querySelector('a[href="https://open-meteo.com/"]')).toBeNull();
    });

    it('credits Open-Meteo once weather is applied (GeoNames too for a searched place), and offers no σ or gust estimate', () => {
      const weather: WeatherSnapshot = {
        v: 1, provider: 'open-meteo', endpoint: 'forecast', model: 'best_match',
        place: { label: '40.870, −119.060', latitudeDeg: 40.87, longitudeDeg: -119.06, method: 'coordinates' },
        grid: { latitudeDeg: 40.87, longitudeDeg: -119.06 }, demElevationM: null,
        forAltitudeM: 0, timezone: 'America/Los_Angeles', validUnix: 0, retrievedAt: '1970-01-01T00:00:00Z',
        fetched: { temperatureC: null, pressureHPa: null, windSpeedMs: 5, windGustMs: null, windFromDeg: null },
        applied: { windAverage: 5 }, before: { windAverage: 0 },
      };
      const launch = { ...DEFAULT_CONDITIONS, windAverage: 5 };
      mount({
        onGetWeather: () => {},
        launch, weather,
      });
      const links = () => Array.from(host.querySelectorAll('.fly-weather a')).map((a) => a.getAttribute('href'));
      expect(host.querySelector('.fly-weather')!.textContent).toContain('40.870° N, 119.060° W');
      expect(links()).toEqual(['https://open-meteo.com/', 'https://creativecommons.org/licenses/by/4.0/']);
      // A place a search found is GeoNames data on screen: their credit joins.
      mount({
        onGetWeather: () => {},
        launch,
        weather: { ...weather, place: { ...weather.place, label: 'Gerlach, Nevada, US', method: 'search' } },
      });
      expect(links()).toEqual([
        'https://open-meteo.com/', 'https://creativecommons.org/licenses/by/4.0/', 'https://www.geonames.org/',
      ]);
      expect(host.querySelector('.gust-estimate')).toBeNull();
      expect(labelledBox(host, 'Wind gusts')).toBeUndefined();
    });
  });
});
