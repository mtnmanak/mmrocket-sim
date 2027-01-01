// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { siToUi } from './prefs/units.js';
import { DEFAULT_CONDITIONS } from './services/launchConditions.js';
import type { SessionState } from './services/session.js';
import { APP_VERSION } from './version.js';
import { addExMotors, exToDbEntry, exToMotorSpec, parseEng } from './services/exMotors.js';
import * as catalogue from './components/useCatalogue.js';
import * as motorPicker from './components/MotorPicker.js';
import { BATCH_CONFIRM_ABOVE_FLIGHTS } from './services/batchCriteria.js';
import { MOTOR_PICKER_LABEL } from './services/motorPickerLabel.js';
import { escapeXml } from './services/xmlUtil.js';
import { exportOrk } from './services/orkFile.js';
import { num } from './tree/nodeNum.js';
import { resolveImportMotors } from './services/importApply.js';
import { sessionDebugLog } from './services/sessionDebugLog.js';
import { MOTOR_DB, MOTOR_DB_DATE, setCatalogueOverlay } from './services/motorDb.js';
import { matchImportedMotor } from './services/motorMatch.js';
import * as motorMatch from './services/motorMatch.js';
import * as thrustcurve from './services/thrustcurve.js';
import { testMotor } from './services/autoDelay.testSupport.js';
import { listedCustomDmsMotor } from './services/motorLabels.testSupport.js';
import { defaultTree, motorMounts } from './tree/treeModel.js';
import type { ComponentProps } from 'react';
import type { BatchSimulate } from './components/BatchSimulate.js';
import { resolveFlightState } from './services/flightState.js';
import * as openMotorChoices from './services/openMotorChoices.js';
import { pageActivity } from './services/pageActivity.js';
import { swUpdate, updateImportHeld } from './services/swUpdate.js';

const batchCapture = vi.hoisted(() => ({ live: false, props: [] as ComponentProps<typeof BatchSimulate>[] }));
vi.mock('./components/BatchSimulate.js', async original => {
  const real = await original<typeof import('./components/BatchSimulate.js')>();
  return { ...real, BatchSimulate: (props: ComponentProps<typeof BatchSimulate>) => {
    batchCapture.props.push(props);
    return batchCapture.live ? <real.BatchSimulate {...props} /> : <div role="dialog" aria-label="Batch test capture" />;
  } };
});

function fixtureMotor(diameterMm: number) {
  const [fixture] = parseEng(`Test-D${diameterMm} ${diameterMm} 50 5 0.01 0.03 Fixture\n0 0\n0.1 20\n1 0`);
  return exToDbEntry(fixture!);
}

async function openMount(boreMm: number) {
  await act(async () => root.unmount());
  const tree = defaultTree();
  Object.assign(motorMounts(tree)[0]!, { outerRadius: boreMm / 2000 + 0.001, thickness: 0.001 });
  localStorage.setItem(sessionKey, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
  root = createRoot(host);
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  await act(async () => button('Motors & Configuration').click());
}

it('S2-g9 preserves derived batch records across unrelated App renders', async () => {
  await act(async () => root.unmount());
  localStorage.setItem(sessionKey, JSON.stringify({ tree: defaultTree(), launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
  root = createRoot(host);
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  await act(async () => button('Motors & Configuration').click());
  await act(async () => button('Batch simulate motors…').click());
  const before = batchCapture.props.at(-1)!;
  expect(before).toBeDefined();
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  const after = batchCapture.props.at(-1)!;
  expect(after.mounts).toBe(before.mounts);
  for (const key of ['assignedMotors', 'assignedMotorIds', 'assignedAutoDelays', 'assignedIgnitions'] as const) expect(after[key], key).toBe(before[key]);
}, 30_000);

it.each([[18, 16.8, 17], [38, 36.576, 37]])('S2-b1 Batch filters class %i through App at a %f mm bore', async (diameter, bore, fittingBore) => {
  const useCatalogue = vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([fixtureMotor(diameter)]);
  batchCapture.live = true;
  try {
    for (const [boreMm, count] of [[bore, 0], [fittingBore, 1]] as const) {
      await openMount(boreMm);
      await act(async () => button('Batch simulate motors…').click());
      expect(host.querySelector('.motor-load-row')?.textContent).toContain(`${count} candidate motors`);
    }
  } finally { useCatalogue.mockRestore(); }
}, 30_000);

it('S2-g6 keeps the real Batch confirmation armed after an unrelated App render', async () => {
  const motor = fixtureMotor(18);
  const motors = Array.from({ length: BATCH_CONFIRM_ABOVE_FLIGHTS + 1 }, (_, i) => ({ ...motor, motorId: `fixture-${i}` }));
  const useCatalogue = vi.spyOn(catalogue, 'useCatalogue').mockReturnValue(motors);
  batchCapture.live = true;
  try {
    await openMount(18);
    await act(async () => button('Batch simulate motors…').click());
    const submit = () => host.querySelector<HTMLButtonElement>('.batch-launch-group .launch-btn')!;
    const confirmation = () => host.querySelector('.batch-confirm-alert')?.textContent;
    expect(submit().disabled).toBe(false);
    await act(async () => submit().click());
    expect(confirmation()).toBeTruthy();
    const renders = batchCapture.props.length;
    await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
    expect(batchCapture.props.length).toBeGreaterThan(renders);
    expect(confirmation()).toBeTruthy();
  } finally { useCatalogue.mockRestore(); }
}, 30_000);

it('BH-3 Motor Picker keeps a class 38 motor out of ordinary Browser results at 36.576 mm', async () => {
  const useCatalogue = vi.spyOn(catalogue, 'useCatalogue').mockReturnValue([fixtureMotor(29), fixtureMotor(38)]);
  try {
    await openMount(36.576);
    await act(async () => button(`🔎 ${MOTOR_PICKER_LABEL}`).click());
    const results = host.querySelector('.motor-browser tbody');
    expect(results?.textContent).toContain('Test-D29');
    expect(results?.textContent).not.toContain('Test-D38');
  } finally { useCatalogue.mockRestore(); }
}, 30_000);

it.each(['Batch', 'Scale'])('closes a %s dialog opened while a replacement design is loading', async dialog => {
  await act(async () => root.unmount());
  localStorage.setItem(sessionKey, JSON.stringify({ tree: defaultTree(), launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
  root = createRoot(host);
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  const real = await vi.importActual<typeof import('./services/importApply.js')>('./services/importApply.js');
  let release!: () => void;
  let started = false;
  const gate = new Promise<void>(r => { release = r; });
  vi.mocked(resolveImportMotors).mockImplementationOnce(async imported => { started = true; await gate; return real.resolveImportMotors(imported); });
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['<openrocket version="1.10"><rocket><name>Replacement</name><subcomponents><stage><name>Sustainer</name><subcomponents><bodytube><length>0.5</length><radius>0.016</radius><motormount><ignitionevent>automatic</ignitionevent></motormount></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>'], 'Replacement.ork')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  if (button('Open without saving')) await act(async () => button('Open without saving').click());
  await waitFor(() => started);
  if (dialog === 'Batch') {
    await act(async () => button('Motors & Configuration').click());
    await act(async () => button('Batch simulate motors…').click());
  } else {
    await act(async () => button('⤢ Scale…').click());
    const tube = () => host.querySelector<HTMLSelectElement>('#scale-tube');
    await waitFor(() => !!tube()?.options[1]);
    await act(async () => {
      tube()!.value = tube()!.options[1]!.value;
      tube()!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(tube()?.value).not.toBe('');
  }
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => release());
  await waitFor(() => stored().tree.name === 'Replacement');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

it('W3C r2 S3c-3 holds Launch across views while a Quick pick replaces a loaded motor', async () => {
  await act(async () => root.unmount());
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  const initial = testMotor(false, 5);
  initial.spec.diameter = 0.018;
  localStorage.setItem(sessionKey, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION,
    savedAt: Date.now(), mountMotors: { [mount.id!]: initial } }));
  let reject!: (error: Error) => void;
  const load = vi.spyOn(motorMatch, 'loadCatalogueMotor').mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  const click = async (label: string) => { await act(async () => button(label).click()); };
  const launch = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!;
  try {
    root = createRoot(host);
    await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
    await click('Motors & Configuration');
    const select = [...host.querySelectorAll('label')].find(label => label.textContent === 'Quick picks')!
      .control as HTMLSelectElement;
    const replacement = [...select.options].find(option => option.value && !option.selected)!;
    expect(launch('.vitals-launch').disabled).toBe(false);
    await act(async () => {
      select.value = replacement.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(load).toHaveBeenCalledOnce();
    expect(launch('.vitals-launch').disabled).toBe(true);
    expect(launch('.vitals-launch').title).toContain('motor to finish loading');
    await click('Fly');
    expect(launch('.fly-launch').disabled).toBe(true);
    expect(launch('.fly-launch').title).toContain('motor to finish loading');
    const flyStatus = launch('.fly-launch').nextElementSibling?.textContent;
    await click('Motors & Configuration');
    const panel = launch('.panel .launch-btn');
    expect(panel).not.toBeNull();
    expect(host.querySelector('.fly-launch')).toBeNull();
    expect(panel.disabled).toBe(true);
    expect(panel.title).toContain('motor to finish loading');
    expect(panel.nextElementSibling?.textContent ?? '').toContain('motor to finish loading');
    expect(flyStatus ?? '').toContain('motor to finish loading');
    await click('Fly');
    await act(async () => reject(new Error('test curve unavailable')));
    expect(launch('.fly-launch').disabled).toBe(false);
    const bar = () => host.querySelector('.notice-bar');
    expect(bar()?.textContent).toContain('test curve unavailable'); // Dec21:S2-b5
    await click('Motors & Configuration');
    expect(host.querySelector('.print-note-warn')?.textContent).toContain('test curve unavailable');
    expect(bar()?.textContent ?? '').not.toContain('test curve unavailable');
    await click('Fly');
    const expand = bar()?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
    if (expand) await act(async () => expand.click());
    const dismiss = bar()?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss: test curve unavailable"]');
    expect(dismiss).toBeTruthy();
    await act(async () => dismiss!.click());
    expect(bar()?.textContent ?? '').not.toContain('test curve unavailable');
  } finally {
    load.mockRestore();
  }
});

vi.mock('./services/importApply.js', async importOriginal => {
  const real = await importOriginal<typeof import('./services/importApply.js')>();
  return { ...real, resolveImportMotors: vi.fn(real.resolveImportMotors) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ctx2d = new Proxy({}, {
  get: (_t, prop) => prop === 'measureText' ? () => ({ width: 0 }) : () => undefined,
});
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;
const sessionKey = 'online-openrocket.session.v1';
let root: Root;
let host: HTMLDivElement;
const stored = () => JSON.parse(localStorage.getItem(sessionKey)!) as SessionState;
const flush = () => window.dispatchEvent(new Event('pagehide'));
const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!;
async function waitFor(predicate: () => boolean) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > 8000) throw new Error('Open did not settle');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  }
}

beforeEach(async () => {
  batchCapture.live = false;
  batchCapture.props.length = 0;
  localStorage.clear();
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  localStorage.setItem(sessionKey, JSON.stringify({
    tree: { name: 'Before open', components: [] }, launch: DEFAULT_CONDITIONS,
    appVersion: APP_VERSION, savedAt: Date.now(),
  }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline test'); }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); flushTestAutosave(); vi.unstubAllGlobals(); });

async function open(name = 'Ask motor', extra = '', simulations = '', radius = 0.016, digest = '', sibling = '') {
  const motor = (id: string) => `<motor configid="${id}"><manufacturer>Enerjet</manufacturer><designation>F67</designation><diameter>0.0286</diameter><length>0.127</length><delay>9</delay>${digest ? `<digest>${digest}</digest>` : ''}</motor>`;
  const xml = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket><name>${escapeXml(name)}</name>${extra}
    <motorconfiguration configid="a" default="true"><name>First</name></motorconfiguration>
    <motorconfiguration configid="b"><name>Second</name></motorconfiguration>
    <subcomponents><stage><name>Sustainer</name><subcomponents><bodytube><name>Motor tube</name>
    <length>0.5</length><radius>${radius}</radius><thickness>0.001</thickness>
    <motormount><ignitionevent>automatic</ignitionevent>${motor('a')}${motor('b')}</motormount>
    </bodytube>${sibling}</subcomponents></stage></subcomponents></rocket>${simulations}</openrocket>`;
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Ask.ork')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  const discard = button('Open without saving');
  if (discard) await act(async () => discard.click());
  await waitFor(() => !!host.querySelector('[aria-label="Choose motors for this file"]'));
  act(() => { flush(); });
}

async function answerStatedMotor() {
  const xml = `<RASAeroDocument><RocketDesign>
    <NoseCone><Length>10</Length><Diameter>4</Diameter><Shape>Conical</Shape></NoseCone>
    <BodyTube><Length>40</Length><Diameter>4</Diameter></BodyTube>
    </RocketDesign><SimulationList><Simulation>
    <SustainerEngine>J440  (AeroTech)</SustainerEngine><SustainerLaunchWt>12</SustainerLaunchWt>
    <SustainerCG>25</SustainerCG></Simulation></SimulationList></RASAeroDocument>`;
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Stated.CDX1')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  const discard = button('Open without saving');
  if (discard) await act(async () => discard.click());
  await waitFor(() => !!host.querySelector('[aria-label="Choose motors for this file"]'));
  act(() => { flush(); });
  const before = stored();
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Import motor files for AeroTech J440"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([
    'J440 54 400 P 0.5 2 AeroTech\n0 0\n0.1 800\n2 0',
  ], 'J440.eng')] });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  await waitFor(() => !!host.querySelector('.open-motor-choices label')?.parentElement?.textContent?.includes('(EX,'));
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  act(() => { flush(); });
  return before;
}

it('Dec21:BX-22 shows the selected RockSim guide note through switches, Results and autosave', async () => {
  const [motor] = parseEng('RktGuide 24 60 3-5 0.01 0.04 Estes\n0 0\n0.1 30\n0.5 0');
  const row = exToDbEntry(motor!);
  const real = await vi.importActual<typeof import('./services/importApply.js')>('./services/importApply.js');
  vi.mocked(resolveImportMotors).mockImplementationOnce(imported => real.resolveImportMotors(imported,
    ref => matchImportedMotor(ref, { catalogue: [row], exMotors: [],
      fetchSpec: async (_, delay) => exToMotorSpec(motor!, delay) })));
  const simulation = (name: string, guideMm: number, delay: number) => `<SimulationResults><SimulationName>${name}</SimulationName>
    <LaunchGuideLen>${guideMm}</LaunchGuideLen><Stage3Engines><EngineSet><EngineCode>RktGuide</EngineCode>
    <EngineMfg>Estes</EngineMfg><MountSerialNo>1</MountSerialNo><EjectionDelay>${delay}</EjectionDelay>
    </EngineSet></Stage3Engines></SimulationResults>`;
  const xml = `<RockSimDocument><DesignInformation><RocketDesign><Name>Guide choices</Name><StageCount>1</StageCount>
    <Stage3Parts><BodyTube><Name>Mount</Name><SerialNo>1</SerialNo><OD>26</OD><ID>24</ID><Len>300</Len>
    <IsMotorMount>1</IsMotorMount></BodyTube></Stage3Parts></RocketDesign></DesignInformation>
    <SimulationResultsList>${simulation('Opened guide', 4572, 3)}${simulation('Short guide', 914.4, 5)}
    </SimulationResultsList></RockSimDocument>`;
  const chosenGuideNote = 'Simulation 2 states a guide length of 914.4 mm (3 ft)';
  const notice = () => host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
  const choose = async (label: string, rodM = 4.572) => {
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    const option = [...select.options].find(candidate => candidate.textContent?.startsWith(label))!;
    await act(async () => {
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    act(() => { flush(); });
    expect(stored().launch.launchRodLengthM).toBeCloseTo(rodM, 8);
  };
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Guides.rkt')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  if (button('Open without saving')) await act(async () => button('Open without saving').click());
  await waitFor(() => notice().includes('1 other simulation states a different guide length'));
  await act(async () => button('Motors & Configuration').click());
  await choose('Short guide');
  expect(notice()).toContain(chosenGuideNote);
  batchCapture.live = true;
  await act(async () => button('Batch simulate motors…').click());
  const batch = host.querySelector('[aria-label="Batch simulate motors"]')!;
  expect([...batch.querySelectorAll('.message-caution')].map(note => note.textContent))
    .toContainEqual(expect.stringContaining(chosenGuideNote));
  await act(async () => button('✕ Close').click());
  await choose('Opened guide');
  expect(notice()).not.toContain(chosenGuideNote);
  await choose('Short guide');
  await act(async () => button('Results').click());
  expect(notice()).toContain(chosenGuideNote);
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  expect(notice()).toContain(chosenGuideNote);
  await act(async () => button('Motors & Configuration').click());
  const rod = host.querySelector<HTMLInputElement>('[data-launch-field="launchRodLengthM"] input')!;
  const rodUnit = rod.closest('.field')!.querySelector('select')!.value;
  await act(async () => {
    rod.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(rod, String(siToUi('length', rodUnit, 0.9144)));
    rod.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => rod.blur());
  act(() => { flush(); });
  expect(stored().launch.launchRodLengthM).toBeCloseTo(0.9144, 8);
  expect(notice()).not.toContain(chosenGuideNote);
  await choose('Opened guide', 0.9144);
  const openedGuideNote = 'Simulation 1 states a guide length of 4572 mm (15 ft), but Rod length is 914.4 mm (3 ft)';
  expect(notice()).toContain(openedGuideNote);
  const setRod = async (metres: number) => {
    const field = host.querySelector<HTMLInputElement>('[data-launch-field="launchRodLengthM"] input')!;
    const unit = field.closest('.field')!.querySelector('select')!.value;
    await act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, String(siToUi('length', unit, metres)));
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => field.blur());
    act(() => { flush(); });
  };
  await setRod(4.572);
  expect(notice()).not.toContain('states a guide length of 4572 mm (15 ft), but');
  for (const button of [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Notices"] button[aria-label^="Dismiss"]')]) await act(async () => button.click());
  await setRod(6);
  expect(notice()).toContain('Simulation 1 states a guide length of 4572 mm (15 ft), but Rod length is 6000 mm');
  await setRod(0.9144);
  expect(notice()).toContain(openedGuideNote);
  // Dismissed, it is back with the next switch to that configuration.
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Notices"] button[aria-label^="Dismiss"]')]
    .find(b => b.getAttribute('aria-label')!.includes('states a guide length'))!.click());
  expect(notice()).not.toContain(openedGuideNote);
  const setRodUnit = (unit: string) => act(async () => {
    const select = host.querySelector<HTMLSelectElement>('[data-launch-field="launchRodLengthM"] select')!;
    select.value = unit;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await setRodUnit('in');
  expect(notice()).not.toContain('Simulation 1 states a guide length');
  await setRodUnit('mm');
  await choose('Short guide', 0.9144);
  await choose('Opened guide', 0.9144);
  expect(notice()).toContain(openedGuideNote);
  // The same after a Rod length that agrees in between.
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Notices"] button[aria-label^="Dismiss"]')]
    .find(b => b.getAttribute('aria-label')!.includes('states a guide length'))!.click());
  await setRod(4.572);
  expect(notice()).not.toContain('states a guide length of 4572 mm (15 ft), but');
  await setRod(0.9144);
  expect(notice()).toContain(openedGuideNote);
  // A configuration switch is not an edit of the design: it starts the history over, with a stated guide too.
  expect(host.querySelector<HTMLButtonElement>('[data-history-button="undo"]')!.disabled).toBe(true);
  expect(stored().launch.launchRodLengthM).toBeCloseTo(0.9144, 8);
  await act(async () => button('+ New from loaded motors').click());
  act(() => { flush(); });
  expect(stored().savedConfigs).toHaveLength(3);
  expect(stored().savedConfigs?.find(config => config.id === stored().activeConfigId)?.statedGuides)
    .toEqual([{ simulation: 1, lengthM: 4.572 }]);
  expect(notice()).toContain(openedGuideNote);
}, 30_000);

it.each(['EX', 'empty', 'repick matched', 'repick unknown'])('O10/A1009:1 handles the RockSim booster answer (%s)', async answer => {
  const unknown = answer === 'repick unknown';
  const twin = answer === 'empty';
  const boosterText = 'F67 28.6 127 6 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0';
  const booster = parseEng(boosterText)[0]!;
  const rival = { ...exToDbEntry(booster), motorId: 'rkt-auto-booster', manufacturerAbbrev: 'AeroTech', delays: '' };
  const upper = { ...rival, motorId: 'rkt-upper', designation: 'G51', commonName: 'G51', delays: '3' };
  setCatalogueOverlay({ baseGenerated: MOTOR_DB_DATE, fetchedAt: new Date().toISOString(), liveCount: MOTOR_DB.length,
    added: [rival, upper], changed: [], removed: [], rejected: [] });
  const real = await vi.importActual<typeof import('./services/importApply.js')>('./services/importApply.js');
  vi.mocked(resolveImportMotors).mockImplementationOnce(imported => real.resolveImportMotors(imported,
    ref => matchImportedMotor(ref, { catalogue: [rival, upper], exMotors: [],
      fetchSpec: async (row, delay) => ({ ...exToMotorSpec(booster, delay), designation: row.designation }) })));
  const body = (serial: number, name: string) => `<BodyTube><Name>${name}</Name><SerialNo>${serial}</SerialNo>
    <OD>40</OD><ID>38</ID><Len>300</Len><IsMotorMount>1</IsMotorMount></BodyTube>`;
  const xml = `<RockSimDocument><DesignInformation><RocketDesign><Name>Staging choice</Name><StageCount>2</StageCount>
    <Stage3Parts>${body(3, 'Upper')}${twin ? body(4, 'Second upper') : ''}</Stage3Parts><Stage2Parts>${body(2, 'Booster')}</Stage2Parts><Stage1Parts/>
    <SimulationResultsList><SimulationResults>
      <Stage3Engines><EngineSet><EngineCode>${unknown ? 'Unlisted G51' : 'G51'}</EngineCode><EngineMfg>AeroTech</EngineMfg>
        <MountSerialNo>3</MountSerialNo><EjectionDelay>${answer.startsWith('repick') ? '3' : '-2'}</EjectionDelay><IgnitionDelay>1.1</IgnitionDelay></EngineSet>
        ${twin ? '<EngineSet><EngineCode>G51</EngineCode><EngineMfg>AeroTech</EngineMfg><MountSerialNo>4</MountSerialNo><EjectionDelay>-2</EjectionDelay><IgnitionDelay>1.1</IgnitionDelay></EngineSet>' : ''}</Stage3Engines>
      <Stage2Engines><EngineSet><EngineCode>F67</EngineCode><EngineMfg>Enerjet</EngineMfg>
        <MountSerialNo>2</MountSerialNo><EjectionDelay>-1</EjectionDelay><IgnitionDelay>0</IgnitionDelay></EngineSet></Stage2Engines>
    </SimulationResults></SimulationResultsList></RocketDesign></DesignInformation></RockSimDocument>`;
  const notice = () => host.querySelector('[aria-label="Notices"]')?.textContent;
  const dialog = () => host.querySelector('[aria-label="Choose motors for this file"]');
  try {
    const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Staging.rkt')] });
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
    if (button('Open without saving')) await act(async () => button('Open without saving').click());
    await waitFor(() => !!dialog());
    act(() => { flush(); });
    await waitFor(() => stored().tree.name === 'Staging choice');
    const upperId = motorMounts(stored().tree).find(m => m.name === 'Upper')!.id!;
    const effectiveIgnition = () => {
      const { tree, savedConfigs, activeConfigId, detachedOverrides, mountMotors } = stored();
      return resolveFlightState(tree, savedConfigs ?? [], activeConfigId ?? null, detachedOverrides ?? {}, mountMotors ?? {})
        .mountMotors[upperId]?.ignition;
    };
    if (!unknown) expect(stored().mountMotors?.[upperId]?.ignition).toEqual({ event: 'burnout', delay: 1.1 });
    else expect(stored().unmatchedRefs?.[upperId]?.designation).toContain('Unlisted G51');
    if (!answer.startsWith('repick')) {
      expect(effectiveIgnition()).toEqual({ event: 'burnout', delay: 1.1 });
      expect(notice()).toContain('set to Auto (optimal)');
      expect(notice()).toContain('after that stage\'s burnout');
      expect(notice()).toContain(twin ? 'Motor G51 (2 mounts): plugged' : 'Motor G51: plugged');
      expect(notice()).toMatch(/launch conditions keep the settings you had/i);
    }

    if (answer === 'empty') {
      const noteBefore = "after that stage's burnout";
      const noteAfter = 'no motors are loaded on the stage below';
      const expectOnce = (words: string) => {
        expect(notice()?.split(words)).toHaveLength(2);
        const config = stored().savedConfigs!.find(config => config.id === stored().activeConfigId);
        expect(config?.stageMassNotes?.filter(line => line.includes(words))).toHaveLength(1);
      };
      expectOnce(noteBefore);
      const empty = [...dialog()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
        .find(input => input.closest('label')?.textContent?.match(/empty/i))!;
      await act(async () => empty.click());
      await act(async () => button('Apply').click());
      await waitFor(() => !dialog());
      flush();
      expect(Object.values(stored().mountMotors!).map(motor => motor.spec.designation)).toEqual(['G51', 'G51']);
      expectOnce(noteAfter);
      expect(notice()).not.toContain(noteBefore);
      expect(notice()).toContain('Motor G51 (2 mounts): plugged');
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })));
      flush();
      expect(Object.keys(stored().mountMotors!)).toHaveLength(3);
      expect(notice()).toContain('Motor G51 (2 mounts): plugged');
      expectOnce(noteBefore);
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true })));
      flush();
      expectOnce(noteAfter);
      await act(async () => button('Motors & Configuration').click());
      const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
      const importedValue = chooser.value;
      for (const value of ['', importedValue]) {
        await act(async () => { chooser.value = value; chooser.dispatchEvent(new Event('change', { bubbles: true })); });
      }
      flush();
      const expand = host.querySelector<HTMLButtonElement>('[aria-label="Notices"] button[aria-expanded="false"]');
      if (expand) await act(async () => expand.click());
      expectOnce(noteAfter);
      return;
    }
    const input = dialog()!.querySelector<HTMLInputElement>('input[aria-label="Import motor files for Enerjet F67"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File([boosterText], 'Booster.eng')] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    await waitFor(() => !!dialog()?.querySelector('input:checked')?.closest('label')?.textContent?.includes('(EX,'));
    await act(async () => button('Apply').click());
    await waitFor(() => !dialog());
    act(() => { flush(); });
    await waitFor(() => Object.values(stored().mountMotors ?? {}).some(m => m.meta.exMotorId === booster.motorId));
    if (answer.startsWith('repick')) {
      const picker = vi.spyOn(motorPicker, 'MotorPicker');
      try {
        await act(async () => button('Motors & Configuration').click());
        const props = picker.mock.calls.map(([p]) => p).find(p => p.primaryControlId === `cfg-mount-${upperId}-motor`)!;
        const picked = testMotor(false, 5);
        await act(async () => props.onSelect(picked.label, picked.spec, picked.meta));
        flush();
        expect(stored().mountMotors?.[upperId]?.label).toBe(picked.label);
        for (const redo of [false, true]) {
          await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: redo })));
          flush();
          expect(stored().mountMotors?.[upperId]?.label).toBe(picked.label);
          expect(stored().unmatchedRefs?.[upperId]).toBeUndefined();
          expect(effectiveIgnition()).toEqual({ event: redo ? 'ejectioncharge' : 'burnout', delay: 1.1 });
          expect(host.querySelector('.design-save-status')?.textContent).toBe('Unsaved changes');
        }
      } finally { picker.mockRestore(); }
      return;
    }
    expect(stored().mountMotors?.[upperId]?.ignition).toEqual({ event: 'ejectioncharge', delay: 1.1 });
    expect(notice()).toContain('this takes 6 s');
    expect(notice()).not.toContain('set to Auto (optimal)');
    expect(notice()).toContain('Motor G51: plugged');
    expect(effectiveIgnition()).toEqual({ event: 'ejectioncharge', delay: 1.1 });
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })));
    flush();
    expect(effectiveIgnition()).toEqual({ event: 'burnout', delay: 1.1 });
    expect(notice()).toContain('set to Auto (optimal)');
    expect(notice()).toContain('after that stage\'s burnout');
    expect(notice()).not.toContain('this takes 6 s');
    expect(notice()).toContain('Motor G51: plugged');
    expect(notice()).toMatch(/launch conditions keep the settings you had/i);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true })));
    flush();
    expect(effectiveIgnition()).toEqual({ event: 'ejectioncharge', delay: 1.1 });
    expect(notice()).toContain('this takes 6 s');
    expect(notice()).not.toContain('set to Auto (optimal)');
    expect(notice()).toContain('Motor G51: plugged');
    expect(notice()).not.toContain('after that stage\'s burnout');
    expect(notice()).toMatch(/launch conditions keep the settings you had/i);
  } finally {
    setCatalogueOverlay(null);
  }
}, 30_000);

it('round r2 follows the chosen plugged motor through an Open answer, Undo and Redo', async () => {
  const ex = parseEng('F67 28.6 127 9 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0')[0]!;
  const provisional = { ...exToDbEntry(ex), motorId: 'fixture-first-maker', manufacturerAbbrev: 'AeroTech' };
  const alternate = { ...provisional, motorId: 'fixture-second-maker', manufacturerAbbrev: 'Fixture' };
  const real = await vi.importActual<typeof import('./services/importApply.js')>('./services/importApply.js');
  vi.mocked(resolveImportMotors).mockImplementationOnce(async imported => {
    const resolved = await real.resolveImportMotors(imported, ref => matchImportedMotor(ref, {
      catalogue: [provisional], exMotors: [],
      fetchSpec: async (_, delay) => exToMotorSpec(ex, delay),
    }));
    for (const matches of [resolved.working, ...Object.values(resolved.configResults ?? {})]) {
      for (const match of Object.values(matches)) match.otherMaker?.candidates.push(alternate);
    }
    return resolved;
  });
  const load = vi.spyOn(motorMatch, 'fetchSpecByDigest').mockImplementation(async (_row, delay) => exToMotorSpec(ex, delay));
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  Object.assign(mount, { outerRadius: 0.016, thickness: 0.001 });
  const xml = exportOrk({ name: 'Plugged motor choice', tree, motors: { [mount.id!]: {
    designation: ex.designation, manufacturer: 'Enerjet', diameter: 0.0286, length: 0.127, delay: Infinity,
  } } });
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Plugged.ork')] });
  const dialog = () => host.querySelector('[aria-label="Choose motors for this file"]');
  const receipt = () => host.querySelector('[aria-label="Notices"]')?.textContent;
  try {
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
    if (button('Open without saving')) await act(async () => button('Open without saving').click());
    await waitFor(() => !!dialog());
    expect(receipt()).toContain('Motor F67: plugged');
    const option = [...dialog()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
      .find(input => input.closest('label')?.textContent?.includes('Fixture'))!;
    await act(async () => option.click());
    await act(async () => button('Apply').click());
    await waitFor(() => !dialog());
    for (const [key, maker] of [['apply', 'Fixture'], ['undo', 'AeroTech'], ['redo', 'Fixture']]) {
      if (key !== 'apply') await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'z', ctrlKey: true, shiftKey: key === 'redo',
      })));
      flush();
      expect(Object.values(stored().mountMotors!)[0]!.meta.manufacturer).toBe(maker);
      expect(receipt()).toContain('Motor F67: plugged');
    }
  } finally { load.mockRestore(); }
}, 30_000);

it('S11-2 holds an explicit reload during the open-time motor question and its pending answer', async () => {
  const active = {} as ServiceWorker;
  const waiting = Object.assign(new EventTarget(), { state: 'installed', postMessage: vi.fn() });
  const registration = Object.assign(new EventTarget(), { active, waiting });
  const container = Object.assign(new EventTarget(), { controller: active });
  const reload = vi.fn();
  let stop!: () => void;
  await act(async () => {
    stop = swUpdate.start(registration as unknown as ServiceWorkerRegistration, {
      container: container as unknown as ServiceWorkerContainer, initialController: active,
      reload, now: () => 0, isUntouched: () => false, otherTabsOpen: async () => false,
      workerVersion: async () => null,
    });
    await swUpdate.applyUpdate();
  });
  const apply = openMotorChoices.applyOpenMotorChoices;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const answer = vi.spyOn(openMotorChoices, 'applyOpenMotorChoices').mockImplementationOnce(async (...args) => {
    await pending;
    return apply(...args);
  });
  try {
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    await open();
    expect(pageActivity.importsInProgress()).toBe(0);
    const heldAtQuestion = updateImportHeld();
    await act(async () => button('Apply').click());
    expect(answer).toHaveBeenCalledOnce();
    await act(async () => {
      container.controller = waiting as unknown as ServiceWorker;
      container.dispatchEvent(new Event('controllerchange'));
    });
    expect(reload).not.toHaveBeenCalled();
    expect(updateImportHeld()).toBe(true);
    expect(heldAtQuestion).toBe(true);
    await act(async () => finish());
    await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
    expect(updateImportHeld()).toBe(false);
    await act(async () => swUpdate.applyUpdate());
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    await act(async () => finish());
    answer.mockRestore();
    await act(async () => stop());
  }
}, 30_000);

it('Dec21:S1e-g3 removes the applied range line from the receipt after Leave empty', async () => {
  const row = listedCustomDmsMotor;
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  Object.assign(mount, { outerRadius: 0.021, thickness: 0.001 });
  const xml = exportOrk({ name: 'Custom delay', tree, motors: { [mount.id!]: {
    designation: row.designation, manufacturer: 'Enerjet', diameter: 0.038, length: 0.07, delay: 5,
  } } });
  const real = await vi.importActual<typeof import('./services/importApply.js')>('./services/importApply.js');
  vi.mocked(resolveImportMotors).mockImplementationOnce(imported => real.resolveImportMotors(imported, ref =>
    matchImportedMotor(ref, { catalogue: [row], fetchSpec: async () => ({
      ...testMotor(false, 5).spec, designation: row.designation, diameter: 0.038, length: 0.07,
    }) })));
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Custom.ork')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  if (button('Open without saving')) await act(async () => button('Open without saving').click());
  const dialog = () => host.querySelector('[aria-label="Choose motors for this file"]');
  await waitFor(() => !!dialog());
  const receipt = () => host.querySelector('[aria-label="Notices"]')?.textContent;
  expect(receipt()).toContain('Allowed delay: 6 to 13 s');
  const empty = [...dialog()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
    .find(input => input.closest('label')?.textContent?.match(/empty/i))!;
  await act(async () => empty.click());
  await act(async () => button('Apply').click());
  await waitFor(() => !dialog());
  expect(receipt() ?? '').not.toContain('Allowed delay: 6 to 13 s');
});

it('Dec21:S1e-g3 shows the applied range line only while the file’s delay flies', async () => {
  const row = listedCustomDmsMotor;
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  Object.assign(mount, { outerRadius: 0.021, thickness: 0.001 });
  const xml = exportOrk({ name: 'Custom delay', tree, motors: { [mount.id!]: {
    designation: row.designation, manufacturer: row.manufacturerAbbrev, diameter: row.diameter / 1000, length: row.length / 1000, delay: 5,
  } } });
  const real = await vi.importActual<typeof import('./services/importApply.js')>('./services/importApply.js');
  vi.mocked(resolveImportMotors).mockImplementationOnce(imported => real.resolveImportMotors(imported, ref =>
    matchImportedMotor(ref, { catalogue: [row], fetchSpec: async (_, delay) => ({
      ...testMotor(false, delay).spec, designation: row.designation, diameter: row.diameter / 1000, length: row.length / 1000,
    }) })));
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Range.ork')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  if (button('Open without saving')) await act(async () => button('Open without saving').click());
  const receipt = () => host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
  await waitFor(() => receipt().includes('no simulation launch conditions'));
  const unfold = host.querySelector<HTMLButtonElement>('[aria-label="Notices"] button[aria-expanded="false"]');
  if (unfold) await act(async () => unfold.click());
  expect(receipt()).toContain('Allowed delay: 6 to 13 s');
  await act(async () => button('Motors & Configuration').click());
  const field = host.querySelector<HTMLInputElement>('input[aria-label^="Ejection delay for"]')!;
  const type = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('focusout', { bubbles: true }));
  });
  await type('7');
  expect(receipt()).not.toContain('Allowed delay: 6 to 13 s');
  await type('5');
  expect(receipt()).toContain('Allowed delay: 6 to 13 s');
}, 30_000);

it.each(['empty', 'wide'] as const)('r7 dialog refreshes file motor ids and fit cautions for %s', async kind => {
  await open('Fit choice', '', '', 0.01);
  expect(host.querySelector('[aria-label="Notices"]')!.textContent).toContain('real rocket could not be built this way');
  const dialog = host.querySelector('[aria-label="Choose motors for this file"]')!;
  if (kind === 'empty') {
    const empty = [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(input => input.closest('label')?.textContent?.match(/empty/i))!;
    await act(async () => empty.click());
  }
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  act(() => { flush(); });
  const state = stored(), ids = motorMounts(state.tree)[0]!['fileMotorIds'];
  if (kind === 'empty') {
    expect(ids).toEqual([]);
    expect(host.querySelector('[aria-label="Notices"]')?.textContent ?? '').not.toContain('real rocket could not be built this way');
  } else {
    expect(ids).toContain(Object.values(state.mountMotors!)[0]!.meta.motorId);
    expect(host.querySelector('[aria-label="Notices"]')!.textContent).toContain('real rocket could not be built this way');
  }
}, 30_000);

it('S2-2 Apply backs the chosen EX motor out in the same history step and reports it', async () => {
  await answerStatedMotor();
  const after = stored();
  expect(Object.values(after.mountMotors!)[0]!.spec.masses[0]).toBe(2);
  expect(num(after.tree.components[0]!, 'overrideMass', NaN)).toBeCloseTo(12 / 2.20462262 - 2, 9);
  expect(host.querySelector('[aria-label="Notices"]')!.textContent).toContain('backed out again');
}, 30_000);

it('S2-3 undo and redo reconcile with the motors restored across the dialog answer', async () => {
  const before = await answerStatedMotor();
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })));
  act(() => { flush(); });
  expect(stored().mountMotors).toEqual(before.mountMotors);
  expect(num(stored().tree.components[0]!, 'overrideMass', NaN)).toBeCloseTo(num(before.tree.components[0]!, 'overrideMass', NaN), 9);
  expect(num(stored().tree.components[0]!, 'overrideCGX', NaN)).toBeCloseTo(num(before.tree.components[0]!, 'overrideCGX', NaN), 9);
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true })));
  act(() => { flush(); });
  expect(Object.values(stored().mountMotors!)[0]!.spec.masses[0]).toBe(2);
  expect(num(stored().tree.components[0]!, 'overrideMass', NaN)).toBeCloseTo(12 / 2.20462262 - 2, 9);
}, 30_000);

it('O3 preserves embedded EX storage notices when accepting another-maker matches', async () => {
  const ex = parseEng('G42 29 127 6 0.043 0.112 Custom\n0 0\n0.1 80\n1 0')[0]!;
  const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full'); });
  const warning = 'Embedded EX motors are available for this session but were not saved in browser storage.';
  try {
    await open('Ask motor', `<mmrexmotors version="1">${escapeXml(JSON.stringify([ex]))}</mmrexmotors>`);
    expect(host.querySelector('[aria-label="Notices"]')!.textContent).toContain(warning);
    await act(async () => button('Apply').click());
    await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
    const notice = host.querySelector('[aria-label="Notices"]')!.textContent;
    expect(notice).toContain(warning);
    expect(notice).not.toContain('the file names Enerjet');
  } finally { write.mockRestore(); addExMotors([]); }
}, 20000);

it('O3 keeps replacement metacharacters in the current open notice literally', async () => {
  const name = 'Ask $$ $& $\' $` motor';
  await open(name);
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  const notice = host.querySelector('[aria-label="Notices"]')!.textContent;
  expect(notice).toContain(`Loaded “${name}”.`);
  expect(notice).not.toContain('the file names Enerjet');
}, 20000);

it('the real file-open dialog applies all configurations, marks dirty, and undoes/redoes once', async () => {
  await open();
  expect(host.querySelectorAll('[aria-label="Choose motors for this file"]')).toHaveLength(1);
  const before = stored();
  expect(before.savedConfigs).toHaveLength(2);
  expect(Object.values(before.mountMotors!)[0]!.openNote).toContain('Enerjet');
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  flush();
  const after = stored();
  expect(Object.values(after.mountMotors!)[0]!.openNote).toBeUndefined();
  expect(after.savedConfigs!.every(c => Object.values(c.motors).every(m => !m.openNote))).toBe(true);
  await act(async () => button('✕ New').click());
  expect(host.textContent).toContain('Start a new design?');
  await act(async () => button('Cancel').click());
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })));
  flush();
  expect(stored().mountMotors).toEqual(before.mountMotors);
  expect(stored().savedConfigs).toEqual(before.savedConfigs);
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true })));
  flush();
  expect(stored().mountMotors).toEqual(after.mountMotors);
  expect(stored().savedConfigs).toEqual(after.savedConfigs);
}, 20000);

it('A1009:1 preserves a later pick on another mount through motor-answer undo and redo', async () => {
  await open('Two mounts', '', '', 0.016, '', `<bodytube><name>Other mount</name>
    <length>0.3</length><radius>0.010</radius><thickness>0.001</thickness>
    <motormount><ignitionevent>automatic</ignitionevent></motormount></bodytube>`);
  const [answered, other] = motorMounts(stored().tree);
  expect(other?.name).toBe('Other mount');
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  const picker = vi.spyOn(motorPicker, 'MotorPicker');
  try {
    await act(async () => button('Motors & Configuration').click());
    const props = picker.mock.calls.map(([p]) => p).find(p => p.primaryControlId === `cfg-mount-${other!.id!}-motor`)!;
    const pick = testMotor(false, 5);
    await act(async () => props.onSelect(pick.label, pick.spec, pick.meta));
    flush();
    const laterPick = stored().mountMotors![other!.id!];
    expect(laterPick?.label).toBe(pick.label);
    for (const redo of [false, true]) {
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: redo })));
      flush();
      expect(stored().mountMotors![other!.id!]).toEqual(laterPick);
      expect(!!stored().mountMotors![answered!.id!]?.openNote).toBe(!redo);
    }
  } finally { picker.mockRestore(); }
}, 30000);

it('PREF-1 keeps one digest caution through confirm, Undo, Redo and re-Apply', async () => {
  const notice = () => host.querySelector('[aria-label="Notices"]')!.textContent!;
  const digestText = 'saved with in desktop OR';
  await open('Confirm with digest', '', '', 0.016, 'c'.repeat(32));
  const before = stored();
  expect(notice()).toContain('the file names Enerjet');
  expect(notice().split(digestText)).toHaveLength(2);
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  flush();
  const confirmed = stored();
  expect(notice()).not.toContain('the file names Enerjet');
  expect(notice().split(digestText)).toHaveLength(2);
  for (const config of confirmed.savedConfigs!) {
    expect(Object.values(config.motors)[0]!.openNote).toBe(Object.values(confirmed.mountMotors!)[0]!.openNote);
    expect(Object.values(config.motors)[0]!.openNote?.split('\n')).toEqual([expect.stringContaining(digestText)]);
  }
  for (const redo of [false, true]) {
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: redo })));
    flush();
    expect(stored().mountMotors).toEqual((redo ? confirmed : before).mountMotors);
    expect(notice().split(digestText)).toHaveLength(2);
    // Undo brings the answered maker question back; Redo retires it again.
    if (redo) expect(notice()).not.toContain('the file names Enerjet');
    else expect(notice()).toContain('the file names Enerjet');
  }
  await open('Confirm with digest', '', '', 0.016, 'c'.repeat(32));
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  expect(notice()).not.toContain('the file names Enerjet');
  expect(notice().split(digestText)).toHaveLength(2);
}, 20000);

it('PREF-1 shows the replacement catalogue curve caution in place of the old one', async () => {
  const ex = parseEng('F67 28.6 127 9 0.043 0.112 Enerjet\n0 0\n0.1 80\n1 0')[0]!;
  const alternate = { ...exToDbEntry(ex), motorId: 'pref1-alternate', manufacturerAbbrev: 'Fixture', designation: 'F67X' };
  const real = await vi.importActual<typeof import('./services/importApply.js')>('./services/importApply.js');
  vi.mocked(resolveImportMotors).mockImplementationOnce(async imported => {
    const resolved = await real.resolveImportMotors(imported);
    for (const results of [resolved.working, ...Object.values(resolved.configResults ?? {})]) {
      for (const match of Object.values(results)) match.otherMaker?.candidates.push(alternate);
    }
    return resolved;
  });
  const bundled = thrustcurve.bundledSimFiles;
  const files = vi.spyOn(thrustcurve, 'bundledSimFiles').mockImplementation(async id => id === alternate.motorId ? [{
    simfileId: 'pref1-new-curve', source: 'cert', format: 'RASP', digests: ['a'.repeat(32)],
    samples: [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 80 }, { time: 1, thrust: 0 }],
  }] : bundled(id));
  const load = vi.spyOn(motorMatch, 'fetchSpecByDigest').mockImplementation(async (_row, delay) => exToMotorSpec(ex, delay));
  const notice = () => host.querySelector('[aria-label="Notices"]')!.textContent!;
  const digestText = 'saved with in desktop OR';
  try {
    await open('Replace with digest', '', '', 0.016, 'c'.repeat(32));
    expect(notice()).toContain(digestText);
    expect(notice()).toContain('bundled curves for the AeroTech');
    const dialog = host.querySelector('[aria-label="Choose motors for this file"]')!;
    const option = [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
      .find(input => input.closest('label')?.textContent?.includes('Fixture'))!;
    await act(async () => option.click());
    await act(async () => button('Apply').click());
    await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
    flush();
    expect(Object.values(stored().mountMotors!)[0]!.meta.motorId).toBe(alternate.motorId);
    expect(notice()).not.toContain('the file names Enerjet');
    expect(notice()).not.toContain('bundled curves for the AeroTech');
    expect(notice()).toContain('bundled curves for the Fixture F67X');
    expect(notice().split(digestText)).toHaveLength(2);
    for (const redo of [false, true]) {
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: redo })));
      expect(notice()).toContain(`bundled curves for the ${redo ? 'Fixture F67X' : 'AeroTech'}`);
      expect(notice().split(digestText)).toHaveLength(2);
    }
  } finally { files.mockRestore(); load.mockRestore(); }
}, 20000);

it('Escape leaves the imported motors and repeating notes untouched', async () => {
  await open();
  const before = stored();
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(host.querySelector('[aria-label="Choose motors for this file"]')).toBeNull();
  flush();
  expect(stored().mountMotors).toEqual(before.mountMotors);
  expect(stored().savedConfigs).toEqual(before.savedConfigs);
}, 20000);

it.each(['rename', 'delete'])('S2-1 preserves the selected configuration %s across motor-answer undo and redo', async action => {
  await open();
  const before = stored();
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  await act(async () => button('Motors & Configuration').click());
  const label = action === 'rename' ? 'Rename First' : 'Delete First';
  const edit = host.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!;
  await act(async () => edit.click());
  if (action === 'rename') {
    const input = host.querySelector<HTMLInputElement>('input[aria-label^="Rename First"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Renamed');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
  } else {
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Confirm delete First"]')!.click());
  }
  for (const redo of [false, true]) {
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: redo })));
    flush();
    const configs = stored().savedConfigs!;
    if (action === 'rename') expect(configs.find(c => c.id === 'a')?.name).toBe('Renamed');
    else expect(configs.some(c => c.id === 'a')).toBe(false);
    if (!redo) expect(stored().mountMotors).toEqual(before.mountMotors);
    else expect(Object.values(stored().mountMotors!)[0]?.openNote).toBeUndefined();
  }
}, 30000);

it('C-H3 / S2-4 does not log completion or clear the older-build notice for a superseded slow open', async () => {
  await act(async () => root.unmount());
  localStorage.setItem(sessionKey, JSON.stringify({ ...stored(), appVersion: '0.001' }));
  root = createRoot(host);
  await act(async () => root.render(<PrefsProvider><App /></PrefsProvider>));
  const staleText = 'This design was restored from autosave and was read in by an earlier build';
  expect(host.textContent).toContain(staleText);
  const real = await vi.importActual<typeof import('./services/importApply.js')>('./services/importApply.js');
  let started = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let resolvedSlow = false;
  vi.mocked(resolveImportMotors).mockImplementationOnce(async imported => {
    started = true;
    await gate;
    const resolved = await real.resolveImportMotors(imported);
    resolvedSlow = true;
    return resolved;
  });
  const pick = async (name: string, xml: string) => {
    const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], name)] });
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
    const discard = button('Open without saving');
    if (discard) await act(async () => discard.click());
  };
  const completeCount = () => sessionDebugLog.text().match(/ms import-complete\n/g)?.length ?? 0;
  const before = completeCount();
  const slowXml = '<openrocket version="1.10"><rocket><name>Slow</name><subcomponents><stage><name>Sustainer</name><subcomponents><bodytube><length>0.5</length><radius>0.016</radius><thickness>0.001</thickness></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>';
  await pick('Slow.ork', slowXml);
  await waitFor(() => started);
  await pick('Broken.ork', 'broken file');
  await waitFor(() => !!host.querySelector('[aria-label="Notices"]')?.textContent?.includes('Could not open that .ork file'));
  await act(async () => { release(); await gate; await new Promise(resolve => setTimeout(resolve, 20)); });
  await waitFor(() => resolvedSlow);
  expect(completeCount()).toBe(before);
  // The error shows itself; the older notice waits behind the count.
  expect(host.querySelector('.notice-more')?.textContent).toBe('1 more notice — Show');
  await act(async () => host.querySelector<HTMLButtonElement>('.notice-more')!.click());
  expect(host.textContent).toContain(staleText);
  flush();
  expect(stored().tree.name).toBe('Before open');
  expect(stored().appVersion).toBe('0.001');
  // A current open must still record completion after it applies the design.
  await pick('Current.ork', slowXml.replace('<name>Slow</name>', '<name>Current</name>'));
  await waitFor(() => completeCount() === before + 1);
  flush();
  expect(stored().tree.name).toBe('Current');
}, 30000);

it('expands a clean newer-format import after a prior import warning was collapsed', async () => {
  await open();
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  const toggle = () => host.querySelector<HTMLButtonElement>('.notice-toggle')!;
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  await act(async () => toggle().click());
  expect(toggle().getAttribute('aria-expanded')).toBe('false');

  const xml = `<openrocket version="1.11" creator="OpenRocket 24.12"><rocket><name>Future format</name>
    <subcomponents><stage><name>Sustainer</name><subcomponents><bodytube><name>Body</name>
    <length>0.4</length><radius>0.025</radius><thickness>0.001</thickness>
    </bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
  const picker = host.querySelector<HTMLInputElement>('input[aria-label="Open a design file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Future.ork')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  const discard = button('Open without saving');
  if (discard) await act(async () => discard.click());
  await waitFor(() => !!host.querySelector('[aria-label="Notices"]')?.textContent?.includes('Future format'));
  expect.soft(toggle().getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('[aria-label="Notices"]')!.textContent).toContain('This file uses format 1.11');
}, 20000);
it('retires warning severity after the last other-maker caution is answered', async () => {
  // Complete launch conditions keep a separate retained-field caution out of this motor-only test.
  const simulations = exportOrk({ name: 'Launch', tree: defaultTree(), launch: DEFAULT_CONDITIONS })
    .match(/<simulations>[\s\S]*?<\/simulations>/)![0].replace(/<configid>[^<]*<\/configid>/g, '<configid>a</configid>');
  await open('Ask motor', '', simulations);
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  const notice = host.querySelector('[aria-label="Notices"]')!;
  expect(notice.textContent).toContain('Loaded');
  expect(notice.textContent).not.toContain('Warning:');
  expect(host.querySelector('.notice-announce[role="alert"]')?.textContent ?? '').not.toContain('Loaded');
}, 20000);

it('CR-13 removes a file nozzle caution after the motor question is answered with Leave empty', async () => {
  const { tooWideExitNote } = await import('./services/exitWidth.js');
  const warning = tooWideExitNote('F67', 0.031, 0.029)!;
  const real = await vi.importActual<typeof import('./services/importApply.js')>('./services/importApply.js');
  // A parser caution concerns the file itself. The caution under test rides
  // on the provisional motor and must leave when the question replaces it.
  vi.mocked(resolveImportMotors).mockImplementationOnce(async imported => {
    const resolved = await real.resolveImportMotors(imported);
    for (const results of [resolved.working, ...Object.values(resolved.configResults ?? {})]) {
      for (const match of Object.values(results)) {
        if (match.motor && match.otherMaker) match.openNote = [match.openNote, warning].filter(Boolean).join('\n');
      }
    }
    return resolved;
  });
  await open('Nozzle choice');
  const notice = () => host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
  expect(notice()).toContain(warning);
  const dialog = host.querySelector('[aria-label="Choose motors for this file"]')!;
  const empty = [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
    .find(input => input.closest('label')?.textContent?.match(/empty/i))!;
  await act(async () => empty.click());
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  expect(notice()).toContain('Loaded');
  expect(notice()).not.toContain(warning);
}, 20000);
it('keeps the retained-launch caution after the last other-maker caution is answered', async () => {
  await open();
  await act(async () => button('Apply').click());
  await waitFor(() => !host.querySelector('[aria-label="Choose motors for this file"]'));
  const notice = host.querySelector('[aria-label="Notices"]')!;
  expect(notice.textContent).not.toContain('I12.motor-unconfirmed');
  expect(notice.textContent).toContain('I24.launch-retained');
}, 20000);
