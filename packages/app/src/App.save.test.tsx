// @vitest-environment happy-dom
import { flushTestAutosave } from './appTestAutosave.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, startTransition, StrictMode, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Window as HappyWindow } from 'happy-dom';
import { PerspectiveCamera, Scene } from 'three';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { flyBuiltDesign } from './services/simulateDesign.js';
import { describeFile } from './services/describeFile.js';
import { App } from './App.js';
import * as exportAssembly from './services/exportAssembly.js';
import * as bundleDialog from './components/FlightDataBundleDialog.js';
import * as importApply from './services/importApply.js';
import * as designConfirms from './components/DesignConfirms.js';
import * as motorPicker from './components/MotorPicker.js';
import * as nozzleField from './components/NozzleField.js';
import * as noticeBar from './components/NoticeBar.js';
import * as openMotorChoices from './services/openMotorChoices.js';
import { DEFAULT_CONDITIONS } from './components/LaunchPanel.js';
import * as launchPanel from './components/LaunchPanel.js';
import type { FlightTree, MountMotor, SavedConfig } from './model/design.js';
import type { StageMassOverride } from './services/stageMassOverrides.js';
import { PrefsProvider } from './prefs/PrefsContext.js';
import { autoDelayHardwareKey, autosavedDesignFile, verifiedAutosaveDelays } from './services/autosaveBackup.js';
import * as autosaveBackup from './services/autosaveBackup.js';
import { loadCatalogueMotor, mountMotorFromDb } from './services/motorMatch.js';
import { labelMotor } from './services/motorLabels.testSupport.js';
import * as motorMatch from './services/motorMatch.js';
import { addExMotors, exToDbEntry, exToMotorSpec, parseEng, type ExMotor } from './services/exMotors.js';
import { MAX_EX_ARCHIVE_BYTES } from './services/exMotorArchive.js';
import { exportOrk, importOrk, MAX_ORK_CONFIGURATIONS } from './services/orkFile.js';
import { parseXml } from './services/xmlParse.js';
import { importRkt } from './services/rocksimFile.js';
import { cdx1MotorName, importCdx1, loadRasaeroMotorNames } from './services/rasaeroFile.js';
import { isSavingFile, saveFile, type SaveOutcome } from './services/saveFile.js';
import * as batchSweep from './services/batchSweep.js';
import { safeName } from './services/fileName.js';
import { sessionUnreadable, type SessionState } from './services/session.js';
import * as sessionStore from './services/session.js';
import { pageActivity } from './services/pageActivity.js';
import { designFingerprint } from './services/dirtyState.js';
import * as dirtyState from './services/dirtyState.js';
import * as configSync from './services/configSync.js';
import type { StabilityRangeInput } from './services/configStabilityRange.js';
import * as orkExportMotors from './services/orkExportMotors.js';
import * as orkFlightData from './services/orkFlightData.js';
import * as windProfile from './services/windProfile.js';
import { fitsMount, MOTOR_DB, setCatalogueOverlay } from './services/motorDb.js';
import type { SimRun } from './services/simReport.js';
import { decodeShareFragment, encodeShareFragment } from './services/shareLink.js';
import { downloadImage, snapshotWithHeader, svgToImage } from './services/schematicExport.js';
import { openPrintDocument } from './services/printDocument.js';
import * as recentDesigns from './services/recentDesigns.js';
import * as designBuild from './services/buildDesign.js';
import * as cdx1Figures from './services/cdx1StageFigures.js';
import { isReloadHeld, isRequestedReloadHeld, startSwUpdate } from './services/swUpdate.js';
import * as swUpdate from './services/swUpdate.js';
import * as componentTree from './components/ComponentTree.js';
import * as measuredMassBox from './components/MeasuredMassBox.js';
import * as propertyPanel from './components/PropertyPanel.js';
import * as recoverySizing from './components/RecoverySizingPanel.js';
import * as simResults from './components/SimResults.js';
import * as treeSchematic from './components/TreeSchematic.js';
import * as flightRunner from './services/flightRunner.js';
import * as addComponent from './services/addComponent.js';
import * as treeModel from './tree/treeModel.js';
import * as treeHistory from './hooks/useTreeHistory.js';
import { addDeploymentCharge, chargePlan } from './tree/deploymentCharges.js';
import * as otherMountLoad from './services/otherMountLoad.js';
import * as formatLoss from './services/formatLoss.js';
import * as nozzleDb from './services/nozzleDb.js';
import * as examples from './data/exampleDesigns.js';
import { sessionDebugLog } from './services/sessionDebugLog.js';
import * as catalogueAutoCheck from './services/catalogueAutoCheck.js';
import { bundleHasCurve } from './services/thrustcurve.js';
import * as thrustcurve from './services/thrustcurve.js';
import { openedDesignFileRef } from './services/designFileName.js';

vi.mock('./services/recentDesigns.js', () => ({
  rememberRecentDesign: vi.fn(async (): Promise<string | null> => null),
  listRecentDesigns: vi.fn(async (): Promise<recentDesigns.RecentDesign[]> => []),
  recentDesignFile: vi.fn(), clearRecentDesigns: vi.fn(async () => {}),
}));
import { addChild, asStageNodes, defaultTree, motorMounts, updateNode } from './tree/treeModel.js';
import { positionOf } from './tree/position.js';
import { APP_VERSION } from './version.js';
const nozzleObserved = vi.hoisted(() => ({
  loadout: null as Parameters<typeof import('./hooks/useNozzleFollow.js')['useNozzleFollow']>[0]['loadout'] | null,
}));
vi.mock('./hooks/useNozzleFollow.js', async original => {
  const real = await original<typeof import('./hooks/useNozzleFollow.js')>();
  return { ...real, useNozzleFollow: (options: Parameters<typeof real.useNozzleFollow>[0]) => {
    nozzleObserved.loadout = options.loadout;
    return real.useNozzleFollow(options);
  } };
});

/**
 * WHICH ACTIONS MAY SAY "THIS DESIGN IS SAVED", AND WHAT App HANDS THE UNITS
 * THOSE ACTIONS RUN THROUGH (audit 2026-09-22, row 477). savedMarkSites.test.ts
 * held all of this as regexes over App.tsx — a count of `markSaved` sites, the
 * text of the .ork save's guard, the absence of a mark in two export handlers
 * and the share link, and six hand-offs to importApply, session and
 * useTreeHistory — and a regex stays green while the behaviour it names is
 * wrong. Here the whole App is mounted and each action is taken the way a user
 * takes it; whether the design is saved is read the way a user meets it: ✕ New
 * asks "Start a new design?" only over work no file on disk has.
 *
 * The harness is App.render.test.tsx's: the real TeaVM kernel, the bundled
 * catalogue and curves, fetch stubbed to fail as offline. Four modules keep
 * everything real but one function each. The file writer's is REPLACED: a
 * stub that reports a download without making one, which a test can hold open
 * (the Save-As picker) or cancel — so what App hands saveFile is not checked
 * here beyond the name the save line reports. The other three are passed
 * straight through with a handle, and none changes what its function does: the
 * .ork writer (to read what a Save wrote), the starter motor's loader and the
 * share link's decoder (each an await a test can hold, so an action can land
 * inside it).
 */
vi.mock('./services/simulateDesign.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/simulateDesign.js')>();
  return { ...real, flyBuiltDesign: vi.fn(real.flyBuiltDesign) };
});
vi.mock('./services/saveFile.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/saveFile.js')>();
  return {
    ...real,
    saveFile: vi.fn(async (_data: BlobPart, o: { suggestedName: string }): Promise<SaveOutcome> =>
      ({ kind: 'downloaded', name: o.suggestedName })),
  };
});
vi.mock('./services/orkFile.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/orkFile.js')>();
  return { ...real, exportOrk: vi.fn(real.exportOrk) };
});

function lastSaveXml(): string {
  const { calls, results } = vi.mocked(exportOrk).mock;
  return results[calls.findLastIndex(([input]) => !input.forFingerprint)]!.value as string;
}
vi.mock('./services/motorMatch.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/motorMatch.js')>();
  return { ...real, loadCatalogueMotor: vi.fn(real.loadCatalogueMotor) };
});
vi.mock('./services/schematicExport.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/schematicExport.js')>();
  return { ...real, downloadImage: vi.fn(real.downloadImage), svgToImage: vi.fn(real.svgToImage),
    snapshotWithHeader: vi.fn(real.snapshotWithHeader) };
});
vi.mock('@react-three/fiber', async (importOriginal) => ({
  ...await importOriginal<typeof import('@react-three/fiber')>(),
  // The real Rocket3D and image menu run without a WebGL renderer.
  Canvas: ({ onCreated }: { onCreated: (state: object) => void }) => {
    useEffect(() => {
      onCreated({ scene: new Scene(), camera: new PerspectiveCamera(), gl: {
        domElement: document.createElement('canvas'), getPixelRatio: () => 1,
        setPixelRatio: () => {}, setSize: () => {}, render: () => {},
      } });
    }, [onCreated]);
    return null;
  },
}));
vi.mock('./services/shareLink.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/shareLink.js')>();
  return { ...real, decodeShareFragment: vi.fn(real.decodeShareFragment), encodeShareFragment: vi.fn(real.encodeShareFragment) };
});
// C-A6: the print report opens a preview window rather than writing a file.
vi.mock('./services/printDocument.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/printDocument.js')>();
  return { ...real, openPrintDocument: vi.fn() };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom has no canvas, and a Launch lands on the Results tab's uPlot
// charts (the same stand-in App.session.test.tsx uses).
const ctx2d = new Proxy({}, {
  get: (_t, prop) => (prop === 'measureText' ? () => ({ width: 0 }) : () => undefined),
});
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;

const here = dirname(fileURLToPath(import.meta.url));
const SESSION_KEY = 'online-openrocket.session.v1';

it('CDX1-NAMES-1 checks and saves with the old engine spelling if the list fails to load', async () => {
  vi.doMock('./data/rasaeroMotorNames.json', () => { throw new Error('Motor names chunk unavailable'); });
  try {
    const tree = defaultTree();
    const id = motorMounts(tree)[0]!.id!;
    const row = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Estes' && m.diameter === 18 && m.delays?.split(',').includes('5'))!;
    const motor = (await loadCatalogueMotor(row.manufacturerAbbrev, row.designation, 5))!;
    motor.spec.designation = 'Unchecked test motor';
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor }, launch: DEFAULT_CONDITIONS,
      savedAt: Date.now(), appVersion: APP_VERSION, designFile: { name: 'Unchecked.CDX1', format: 'cdx1', via: 'opened' } }));
    const host = await mountApp();
    const fallbackNote = 'Motor names could not be checked against RASAero’s list. Check each motor on RASAero’s Flight Simulation screen.';
    await waitFor(() => !!host.querySelector('.design-loss-warning'), 'CDX1 header save check');
    await act(async () => { host.querySelector<HTMLButtonElement>('.design-loss-warning')!.click(); });
    const header = host.querySelector('[role="dialog"]')!;
    expect(header.textContent).toContain(fallbackNote);
    await act(async () => { header.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await saveAs(host, 'Save .CDX1', false);
    await waitFor(() => !!host.querySelector('[role="dialog"]'), 'unchecked CDX1 save preview');
    const preview = host.querySelector('[role="dialog"]')!;
    expect(preview.textContent).toContain(fallbackNote);
    await act(async () => { button(preview, 'Save .CDX1 anyway').click(); });
    await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'unchecked CDX1 download');
    const xml = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
    expect(xml).toContain('<SustainerEngine>Unchecked test motor  (ES)</SustainerEngine>');
  } finally {
    vi.doUnmock('./data/rasaeroMotorNames.json');
    // The tests below time their own steps: the first load must not fall into them. The broken module can answer once more.
    await vi.waitFor(() => loadRasaeroMotorNames(), { timeout: 10_000 });
  }
}, 30_000);

async function bundledNozzleMotor(): Promise<MountMotor> {
  await nozzleDb.loadNozzleDb();
  for (const entry of MOTOR_DB) {
    if (!fitsMount(18, entry) || entry.length > 70 || nozzleDb.publishedExitSync(entry.motorId) == null
      || !await bundleHasCurve(entry.motorId)) continue;
    const motor = await loadCatalogueMotor(entry.manufacturerAbbrev, entry.designation, 3);
    if (motor) return motor;
  }
  throw new Error('No shipped catalogue motor with a bundled curve and nozzle exit');
}

it('S2-b2 holds reload from the start of .ork preparation until the save settles', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  let release!: () => void;
  const gate = new Promise<'ready'>(resolve => { release = () => resolve('ready'); });
  vi.spyOn(nozzleDb, 'loadNozzleDb').mockReturnValue(gate);
  await saveAs(host, 'Save .ork', false);
  try {
    expect(saveFile).not.toHaveBeenCalled();
    expect(isSavingFile()).toBe(true);
  } finally { await act(async () => { release(); await gate; }); }
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'save after nozzle lookup');
  expect(isSavingFile()).toBe(false);
});

it('S2-2 verifies the restored Auto delay evidence once across edits', async () => {
  const tree = defaultTree();
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
  const verify = vi.spyOn(autosaveBackup, 'verifiedAutosaveDelays');
  const host = await mountApp();
  expect(verify).toHaveBeenCalled();
  const reads = verify.mock.calls.length;
  await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed design');
  expect(verify).toHaveBeenCalledTimes(reads);
});

it.each(['rkt', 'CDX1'] as const)('BX26-8 writes Rocket into a blank-name %s copy', async format => {
  await loadRasaeroMotorNames();
  const tree = defaultTree();
  tree.name = '   ';
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    appVersion: APP_VERSION, savedAt: Date.now() }));
  const host = await mountApp();
  await saveAs(host, `Save .${format}`);
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'lossy save');
  const xml = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
  expect(xml).toContain(format === 'rkt' ? '<Name>Rocket</Name>' : '<Comments>Rocket</Comments>');
}, 30_000);

it('S13a-18-6 offers the .ork fallback for staged CDX1 export without build figures', async () => {
  const tree = treeModel.addStage(defaultTree()).tree;
  const stages = treeModel.stages(tree);
  stages[1]!.children = [{ type: 'bodytube', id: 'booster-tube', length: 0.2, outerRadius: 0.0124 }];
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    appVersion: APP_VERSION, savedAt: Date.now(), designFile: { name: 'staged.CDX1', format: 'cdx1', via: 'opened' } }));
  vi.spyOn(designBuild, 'buildDesign').mockReturnValue({ error: 'Build unavailable in test' });
  const host = await mountApp();
  const lossCheck = vi.spyOn(formatLoss, 'checkFormatLossOf');
  await waitFor(() => lossCheck.mock.results.length > 0, 'live CDX1 preflight');
  const reason = 'The app could not calculate the stage weights and CGs';
  expect(lossCheck.mock.results.at(-1)?.value).toMatchObject({ refused: expect.stringContaining(reason) });
  expect(host.querySelector('.design-loss-warning')?.textContent).toContain("This design can't be saved in");
  await act(async () => { button(host, '✕ New').click(); });
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain(reason);
  await act(async () => { button(host.querySelector('[role="dialog"]')!, 'Cancel').click(); });
  await saveAs(host, 'Save .CDX1', false);
  await waitFor(() => !!host.querySelector('[role="dialog"]'), 'staged CDX1 refusal');
  const dialog = host.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('The app could not calculate the stage weights and CGs');
  expect(button(dialog, 'Save .ork instead')).toBeDefined();
  expect(saveFile).not.toHaveBeenCalled();
}, 30000);

it.each([true, false])('CR-6 offers help for a wide exit on a confirmed EX motor (same ID: %s)', async sameId => {
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  const exMotorId = 'ex:fixture-c6';
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    unmatchedRefs: { [id]: { designation: 'C6', manufacturer: 'Estes', diameter: 0, length: 0, delay: 5,
      exMotorId: sameId ? exMotorId : 'ex:other-c6', statedNozzleExitM: 0.030 } },
    savedAt: Date.now(), appVersion: APP_VERSION }));
  const picker = vi.spyOn(motorPicker, 'MotorPicker');
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  expect(host.textContent).not.toContain('The app ignored this exit');
  await act(async () => picker.mock.lastCall![0].onSelect(motor.label, motor.spec, { ...motor.meta, exMotorId }));
  const notice = host.querySelector('.notice-bar')!;
  const expand = notice.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
  if (expand) await act(async () => expand.click());
  expect(notice.textContent).toContain(sameId ? 'The app ignored this exit' : 'could not confirm that the motor');
  expect(!!notice.querySelector('button[aria-label="Explain note I11.motor-nozzle-exit-too-wide"]')).toBe(sameId);
});

it('S13a-12-1 saves the delay and flight of an Auto sustainer waiting on a plugged booster', async () => {
  const tree = defaultTree();
  tree.components = asStageNodes(tree);
  const upperId = motorMounts(tree)[0]!.id!;
  const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  const upper = {
    ...motor, spec: { ...motor.spec, designation: 'Adjustable fixture', ejectionDelay: 15 },
    meta: { ...motor.meta, manufacturer: 'AeroTech', motorId: 'adjustable-test-fixture',
      autoDelay: true, delayPolicyMotor: { designation: 'Adjustable fixture', motorId: 'adjustable-test-fixture',
        manufacturerAbbrev: 'AeroTech', type: 'SU', diameter: 29, delays: '6,14', delayAdjustable: true } },
    ignition: { event: 'ejectioncharge', delay: 0 },
  } satisfies MountMotor;
  const booster = { ...motor, spec: { ...motor.spec, ejectionDelay: Infinity } };
  tree.components.push({ type: 'stage', id: 'booster', children: [
    { type: 'bodytube', id: 'booster-mount', outerRadius: 0.0124, thickness: 0.001, length: 0.14, motorMount: true },
  ] });
  const motors = { [upperId]: upper, 'booster-mount': booster };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: motors,
    savedConfigs: [{ id: 'A', name: 'Staged', isDefault: true, motors }], activeConfigId: 'A',
    launch: DEFAULT_CONDITIONS, configLayers: 1, appVersion: APP_VERSION, savedAt: Date.now() }));
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  const upperCard = host.querySelector(`#ejection-delay-${upperId}`)?.closest('.mount-card');
  expect(upperCard?.textContent).toContain('provisional');
  expect(upperCard?.textContent).not.toContain('Auto delay not yet calculated');
  await act(async () => button(host, 'Launch').click());
  const runs = () => JSON.parse(localStorage.getItem('online-openrocket.sim-runs.v1') ?? '[]') as SimRun[];
  await waitFor(() => runs().length === 1, 'Launch with a plugged booster');
  expect(runs()[0]?.delayResolution?.mounts.find(m => m.mountId === upperId)).toMatchObject({ mode: 'manual', flownDelay: 15 });
  await saveAs(host, 'Save .ork');
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'staged .ork save');
  const saved = vi.mocked(exportOrk).mock.calls.filter(([input]) => !input.forFingerprint).at(-1)![0];
  expect.soft(saved.motors?.[upperId]).toMatchObject({ delay: 15, autoDelay: true });
  expect.soft(saved.configs?.[0]?.motors[upperId]).toMatchObject({ delay: 15, autoDelay: true });
  expect.soft(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text()).toContain('<flightdata');
  expect(saved.notes?.join(' ')).toContain('This mount does not ignite with the current loadout');
  expect(saved.notes?.join(' ')).not.toContain('Launch, then save');
}, 30000);

it('S3c-1 only removes refused ignition sources from the active overview row', async () => {
  const tree = defaultTree();
  tree.components = [...asStageNodes(tree), { type: 'stage', id: 'booster', separationEvent: 'never', children: [
    { type: 'bodytube', id: 'booster-mount', outerRadius: 0.0124, thickness: 0.001, length: 0.14, motorMount: true },
  ] }];
  const upperId = motorMounts(tree)[0]!.id!;
  const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  const motors = {
    [upperId]: { ...motor, ignition: { event: 'burnout', delay: 0 } } satisfies MountMotor,
    'booster-mount': motor,
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: motors,
    savedConfigs: ['a', 'b'].map(id => ({ id, name: id, isDefault: id === 'a', motors })), activeConfigId: 'a',
    launch: DEFAULT_CONDITIONS, configLayers: 1, appVersion: APP_VERSION, savedAt: Date.now() }));
  const build = designBuild.buildDesign;
  vi.spyOn(designBuild, 'buildDesign').mockImplementation((input, factory) => {
    const result = build({ ...input, assigned: input.assigned.filter(([id]) => id !== 'booster-mount') }, factory);
    return 'error' in result ? result : { ...result, motorFailures: [{ mountId: 'booster-mount', text: 'Rejected test motor' }] };
  });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  const overview = host.querySelector<HTMLDetailsElement>('.config-overview')!;
  await act(async () => { overview.open = true; overview.dispatchEvent(new Event('toggle')); });
  expect(overview.querySelector('tr[aria-current="true"]')?.textContent).toMatch(/no .*burnout.*omitted from build/i);
  expect(overview.querySelector('tbody tr:not([aria-current])')?.textContent).toContain('Lower stage burnout');
}, 30000);

it('J23N r4 loads nozzle data for an inactive configuration with no active motors', async () => {
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const motor = await bundledNozzleMotor();
  nozzleDb.resetNozzleDbCache();
  const loader = vi.spyOn(nozzleDb, 'loadNozzleDb');
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    savedConfigs: [{ id: 'B', name: 'Inactive', isDefault: false, motors: { [id]: motor } }],
    activeConfigId: null, savedAt: Date.now(), appVersion: APP_VERSION }));
  await mountApp();
  expect(loader).toHaveBeenCalled();
});

it('J23N r4 CDX1 recomputes flown save inputs after nozzle readiness', async () => {
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const loaded = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  const motor = { ...loaded, meta: { ...loaded.meta, autoDelay: true } };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor }, launch: DEFAULT_CONDITIONS,
    activeConfigId: null, savedAt: Date.now(), appVersion: APP_VERSION }));
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  vi.spyOn(nozzleDb, 'publishedExitSync').mockReturnValue(undefined);
  vi.spyOn(nozzleDb, 'loadNozzleDb').mockImplementation(async () => { await gate; return 'ready'; });
  const assemble = vi.spyOn(exportAssembly, 'flightExportInput');
  const check = vi.spyOn(formatLoss, 'checkFormatLossSafely');
  let ready = false;
  vi.spyOn(orkFlightData, 'flownAutoDelays').mockImplementation((): Record<string, Record<string, number>> => ready ? { '': { [id]: 7 } } : {});
  await saveAs(host, 'Save .CDX1', false);
  assemble.mockClear();
  await act(async () => { ready = true; release(); await gate; });
  expect(assemble).toHaveBeenCalled();
  // The dialog and writer must use the newly eligible flown delay, not the
  // provisional value in the pre-await render's memo.
  expect(check.mock.calls.at(-1)![1].motors[id]?.delay).toBe(7);
});

it.each([false, true])('S13a-3-1 handles unstamped Auto delay evidence during lookup (weighed %s)', async weighed => {
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const loaded = await bundledNozzleMotor();
  const motor = { ...loaded, meta: { ...loaded.meta, autoDelay: true }, ...(weighed ? { padMassKg: 0.25 } : {}) };
  let ready = false;
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  nozzleDb.resetNozzleDbCache();
  const realExit = nozzleDb.publishedExitSync;
  const realLoad = nozzleDb.loadNozzleDb;
  vi.spyOn(nozzleDb, 'publishedExitSync').mockImplementation(id => ready ? realExit(id) : undefined);
  vi.spyOn(nozzleDb, 'loadNozzleDb').mockImplementation(async () => { await gate; ready = true; return realLoad(); });
  const write = vi.spyOn(sessionStore, 'saveSessionDebounced');
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: weighed ? { [id]: motor } : {}, launch: DEFAULT_CONDITIONS,
    savedConfigs: weighed ? [] : [{ id: 'B', name: 'Inactive', isDefault: false, motors: { [id]: motor } }],
    activeConfigId: null, flownAutoDelays: { [weighed ? '' : 'B']: { [id]: 7 } }, savedAt: Date.now(), appVersion: APP_VERSION }));
  const host = await mountApp();
  try {
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited during nozzle lookup');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()?.tree.name).toBe('Edited during nozzle lookup');
    const recovery = autosavedDesignFile();
    expect(recovery?.ork).toBe(true);
    const recovered = importOrk(recovery!.data);
    const refs = weighed ? recovered.motors : recovered.configs.find(config => config.name === 'Inactive')?.motors ?? {};
    const [ref] = Object.values(refs);
    expect(ref?.delay).toBe(weighed ? motor.spec.ejectionDelay : 7);
    expect(storedSession()?.flownAutoDelays).toEqual(weighed ? undefined : { B: { [id]: 7 } });
  } finally { await act(async () => { release(); await gate; }); }
  await waitFor(() => write.mock.calls.length > 0, 'autosave after nozzle readiness');
});

it('keeps an inactive configuration’s flown Auto delay when a fit note is acknowledged during its nozzle lookup', async () => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  mount['maxMotorLength'] = 0.01;
  const id = mount.id!;
  const loaded = await bundledNozzleMotor();
  const pending = { ...loaded, meta: { ...loaded.meta, autoDelay: true } };
  const working = { ...loaded, meta: { ...loaded.meta, motorId: undefined } };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  nozzleDb.resetNozzleDbCache();
  vi.spyOn(nozzleDb, 'publishedExitSync').mockReturnValue(undefined);
  const lookup = vi.spyOn(nozzleDb, 'loadNozzleDb').mockImplementation(async () => { await gate; return 'ready'; });
  const flownAutoDelays = { B: { [id]: 7 } };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: working }, launch: DEFAULT_CONDITIONS,
    savedConfigs: [{ id: 'B', name: 'Inactive', isDefault: false, motors: { [id]: pending } }],
    configLayers: 1, activeConfigId: null, flownAutoDelays, savedAt: Date.now(), appVersion: APP_VERSION }));
  const host = await mountApp();
  const acknowledgeFit = () => host.querySelector<HTMLButtonElement>('#design-notes [aria-label^="Acknowledge:"]');
  try {
    await waitFor(() => lookup.mock.calls.length > 0 && !!acknowledgeFit(), 'pending lookup and fit note');
    await act(async () => acknowledgeFit()!.click());
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()?.flownAutoDelays).toEqual(flownAutoDelays);
    const recovery = autosavedDesignFile()!;
    expect(recovery.ork).toBe(true);
    const inactive = importOrk(recovery.data).configs.find(config => config.name === 'Inactive');
    expect(Object.values(inactive?.motors ?? {})[0]?.delay).toBe(7);
  } finally { await act(async () => { release(); await gate; }); }
});

it.each(['resolve', 'reject'] as const)('J23N r4 bundle readiness %s cannot affect a new document', async outcome => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await waitFor(() => !host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled, 'Launch');
  await act(async () => { host.querySelector<HTMLButtonElement>('.vitals-launch')!.click(); });
  await waitFor(() => !![...host.querySelectorAll('button')].find(b => b.textContent === 'Export flight-data bundle'), 'flight');
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  vi.spyOn(nozzleDb, 'loadNozzleDb').mockImplementation(async () => {
    await gate;
    if (outcome === 'reject') throw new Error('old document failure');
    return 'ready';
  });
  const dialog = vi.spyOn(bundleDialog, 'FlightDataBundleDialog').mockReturnValue(<></>);
  await act(async () => { button(host, 'Export flight-data bundle').click(); });
  await openTab(host, 'Design');
  await act(async () => { button(host, '✕ New').click(); });
  const discard = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Discard & start new');
  if (discard) await act(async () => { discard.click(); });
  await waitFor(() => !host.textContent!.includes('Start a new design?'), 'New');
  await act(async () => { release(); await gate; });
  expect(dialog).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain('Error: Flight-data bundle could not be prepared');
  if (outcome === 'reject') {
    const receipt = host.querySelector('.earlier-save-note')!;
    expect.soft(receipt.textContent).toContain('An earlier export failed: Flight-data bundle could not be prepared');
    expect(receipt.classList.contains('message-danger')).toBe(true);
  }
}, 30000);

it('S7e-5 blocks .ork and share while a motor swap is deciding the nozzle', async () => {
  const ex = parseEng('NozzleSwap 18 70 3 0.010 0.024 Test\n0 0\n0.1 12\n1.2 0\n')[0]!;
  const { designation, diameter, length, ejectionDelay, times, thrusts, masses, cgX } = exToMotorSpec(ex, 3);
  const replacement = mountMotorFromDb({ ...exToDbEntry(ex), manufacturerAbbrev: 'Test', motorId: 'nozzle-swap-fixture' },
    { designation, diameter, length, ejectionDelay, times, thrusts, masses, cgX }, 3,
    { event: 'automatic', delay: 0 });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(nozzleDb, 'nozzleForMotorId').mockImplementation(async id => {
    if (id === replacement.meta.motorId) await gate;
    return null;
  });
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await openTab(host, 'Motors & Configuration');
  await act(async () => { button(host, '+ New from loaded motors').click(); });
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  const nozzle = host.querySelector<HTMLInputElement>('input[id^="cfg-nozzle-"]')!;
  let finishPick!: () => void;
  const pickGate = new Promise<void>(resolve => { finishPick = resolve; });
  const loadReplacement = vi.fn(async () => { await pickGate; return replacement; });
  vi.mocked(loadCatalogueMotor).mockImplementationOnce(loadReplacement);
  const select = [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
  const choice = [...select.options].find(o => o.value && o.value !== select.value)!;
  await act(async () => { select.value = choice.value; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(loadReplacement).toHaveBeenCalledOnce();
  await type(nozzle, '7');
  await act(async () => { finishPick(); await pickGate; });
  await waitFor(() => button(host, 'Launch').disabled, 'nozzle follow to block launch');
  await openTab(host, 'Design');
  await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited while the motor nozzle is updating');
  const recovery = autosavedDesignFile();
  expect(recovery?.ork).toBe(true);
  const working = importOrk(recovery!.data);
  expect(working.tree.name).toBe('Edited while the motor nozzle is updating');
  expect(working.tree.components[0]!.nozzleExitDiameter ?? null).toBeNull();
  expect(Object.values(working.motors)).toContainEqual(expect.objectContaining({ designation: ex.designation }));
  await act(async () => { button(host, 'Save As / Export').click(); });
  const menu = host.querySelector('.file-menu')!;
  expect(button(menu, 'Save .ork').disabled).toBe(true);
  expect(button(menu, 'Copy share link').disabled).toBe(true);
  expect(button(menu, 'Save .CDX1').disabled).toBe(true);
  expect(saveFile).not.toHaveBeenCalled();
  await act(async () => { release(); await gate; });
  await waitFor(() => !button(menu, 'Save .ork').disabled, 'nozzle decision');
  await act(async () => { button(menu, 'Save .ork').click(); });
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'save after nozzle follow');
  const reopened = importOrk(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text());
  expect(reopened.tree.components[0]!.nozzleExitDiameter ?? null).toBeNull();
  expect(Object.values(reopened.motors)).toContainEqual(expect.objectContaining({ designation: ex.designation }));
});

it.each(['switch', 'rename', 'model change'])('S13a-3-1 qualifies the verified inactive Auto delay after an active swap and %s', async action => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const stage = tree.components[0]!;
  const bundled = await bundledNozzleMotor();
  const active = bundled;
  const entry = MOTOR_DB.find(motor => motor.motorId === bundled.meta.motorId)!;
  const inactive = mountMotorFromDb(entry, bundled.spec, bundled.spec.ejectionDelay, bundled.ignition, { autoDelay: true });
  const motors = { [mount]: active };
  const previous = { tree, mountMotors: motors, launch: DEFAULT_CONDITIONS, activeConfigId: 'A', configLayers: 1,
    measured: { massKg: null, cgM: null }, motorLengthLimitsMigrated: true,
    savedConfigs: [
      { id: 'A', name: 'Active', isDefault: true, motors, nozzles: { [stage.id!]: null } },
      { id: 'B', name: 'Inactive', isDefault: false, motors: { [mount]: inactive },
        nozzles: { [stage.id!]: null } },
    ], savedAt: Date.now(), appVersion: APP_VERSION };
  const verifiedDelay = inactive.spec.ejectionDelay + 4;
  localStorage.setItem(SESSION_KEY, JSON.stringify(previous));
  const baseline = sessionStore.loadSession()!;
  const flownAutoDelays = { B: { [mount]: verifiedDelay } };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...baseline, flownAutoDelays,
    flownAutoDelayHardwareKey: autoDelayHardwareKey(baseline), flownAutoDelayModel: { aeroModel: 'classic', rogersKbf: true } }));
  expect(verifiedAutosaveDelays(sessionStore.loadSession()!)).toEqual(flownAutoDelays);
  const ex = parseEng('HeldSwap 18 70 3 0.010 0.024 Test\n0 0\n0.1 12\n1.2 0\n')[0]!;
  const replacement = mountMotorFromDb({ ...exToDbEntry(ex), motorId: 'held-swap-fixture' },
    exToMotorSpec(ex, 3), 3, { event: 'automatic', delay: 0 });
  const realExit = nozzleDb.publishedExitSync;
  vi.spyOn(nozzleDb, 'publishedExitSync').mockImplementation(id => id === inactive.meta.motorId ? undefined : realExit(id));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const lookup = vi.spyOn(nozzleDb, 'nozzleForMotorId').mockImplementation(async id => {
    if (id === replacement.meta.motorId) await gate;
    return null;
  });
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  let finishPick!: (motor: MountMotor) => void;
  const curve = new Promise<MountMotor>(resolve => { finishPick = resolve; });
  vi.mocked(loadCatalogueMotor).mockReturnValueOnce(curve);
  const select = [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
  try {
    await act(async () => {
      select.value = [...select.options].find(o => o.value && o.value !== select.value)!.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await type(host.querySelector<HTMLInputElement>('input[id^="cfg-nozzle-"]')!, '7');
    await act(async () => { finishPick(replacement); await curve; });
    await waitFor(() => lookup.mock.calls.some(([id]) => id === replacement.meta.motorId), 'pending nozzle follow');
    const recovery = autosavedDesignFile();
    expect(recovery?.ork).toBe(true);
    const working = importOrk(recovery!.data);
    expect(working.tree.components[0]!.nozzleExitDiameter ?? null).toBeNull();
    expect(Object.values(working.motors)).toContainEqual(expect.objectContaining({ designation: ex.designation }));
    expect(Object.values(working.configs.find(config => config.name === 'Inactive')!.motors)[0]?.delay).toBe(verifiedDelay);
  } finally { await act(async () => { release(); await gate; }); }
  expect(nozzleDb.publishedExitSync(inactive.meta.motorId!)).toBeUndefined();
  const afterSwap = autosavedDesignFile();
  expect(afterSwap?.ork).toBe(true);
  const recovered = importOrk(afterSwap!.data);
  expect(Object.values(recovered.motors)).toContainEqual(expect.objectContaining({ designation: ex.designation }));
  expect(Object.values(recovered.configs.find(config => config.name === 'Inactive')!.motors)[0]?.delay).toBe(verifiedDelay);
  await openConfigOverview(host);
  await act(async () => { button(host.querySelector('.config-overview')!, 'Inactive').click(); });
  if (action === 'rename') {
    await act(async () => { button(host, 'Rename').click(); });
    const name = input(host, 'Rename ');
    await type(name, 'Renamed pending row');
    await act(async () => { name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  } else if (action === 'model change') {
    const model = host.querySelector<HTMLSelectElement>('.vitals-aero-select')!;
    await act(async () => {
      model.value = 'supersonic';
      model.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  const afterSwitch = autosavedDesignFile();
  expect(storedSession()?.activeConfigId).toBe('B');
  expect(nozzleDb.publishedExitSync(inactive.meta.motorId!)).toBeUndefined();
  const switched = importOrk(afterSwitch!.data);
  if (action === 'rename') expect(switched.configs.find(config => config.id === 'B')?.name).toBe('Renamed pending row');
  expect(Object.values(switched.motors)[0]?.delay).toBe(action === 'model change' ? inactive.spec.ejectionDelay : verifiedDelay);
});

it.each(['unchanged', 'changed delay', 'changed model', 'component rename', 'longitude', 'legacy model', 'mixed model reload'])(
  'W4-r18(b) and W4-r42(b) qualify recovery delays during a held lookup (%s)', async scenario => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const motor = await bundledNozzleMotor();
  const entry = MOTOR_DB.find(row => row.motorId === motor.meta.motorId)!;
  const pending = mountMotorFromDb(entry, motor.spec, motor.spec.ejectionDelay, motor.ignition, { autoDelay: true });
  const ready = { ...pending, meta: { ...pending.meta, motorId: 'edited-ready-fixture' } };
  const motors = { [mount]: ready };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: motors, launch: DEFAULT_CONDITIONS,
    activeConfigId: 'A', configLayers: 1, measured: { massKg: null, cgM: null }, motorLengthLimitsMigrated: true,
    savedConfigs: [{ id: 'A', name: 'Ready', isDefault: true, motors },
      { id: 'B', name: 'Pending', isDefault: false, motors: { [mount]: pending } }],
    savedAt: Date.now(), appVersion: APP_VERSION }));
  const exit = vi.spyOn(nozzleDb, 'publishedExitSync').mockReturnValue(null);
  let host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  const provisional = 40;
  const setAutoDelay = async (delay: number) => {
    const card = host.querySelector(`[id="cfg-mount-${mount}"]`)!;
    const select = card.querySelector<HTMLSelectElement>(`select[id="ejection-delay-${mount}"]`);
    // Tier 0 rows 180/182 put sold delays in a select. Enter the provisional
    // delay through its Custom editor when the shipped motor uses that control.
    if (select) await act(async () => {
      select.value = 'custom';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const editor = card.querySelector<HTMLInputElement>(select ? 'input[aria-label^="Custom delay (s)"]'
      : `input[id="ejection-delay-${mount}"]`)!;
    await type(editor, String(delay));
    const auto = [...card.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
      .find(box => box.closest('label')?.textContent?.trim() === 'auto (optimal)')!;
    expect(auto.checked).toBe(false);
    await act(async () => auto.click());
  };
  await setAutoDelay(provisional);
  const launchButton = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
  await waitFor(() => !launchButton.disabled, 'Launch to be ready');
  await act(async () => launchButton.click());
  await waitFor(() => {
    window.dispatchEvent(new Event('pagehide'));
    return verifiedAutosaveDelays(storedSession()!)?.A?.[mount] !== undefined;
  }, 'the flown Auto delay to be saved');
  const session = storedSession()!;
  const flown = verifiedAutosaveDelays(session)!.A![mount]!;
  expect(flown).not.toBe(provisional);
  expect(session.flownAutoDelayModel?.aeroModel).toBe('classic');
  expect(session.mountMotors?.[mount]?.spec.ejectionDelay).toBe(provisional);
  expect(session.savedConfigs?.find(config => config.id === 'A')?.motors[mount]?.spec.ejectionDelay).toBe(ready.spec.ejectionDelay);
  await unmountAll();
  // The mixed-table case keeps the Classic run so it can qualify the fresh row.
  if (scenario !== 'mixed model reload') localStorage.removeItem(RUNS_KEY);
  const legacyDelay = 35;
  if (scenario === 'mixed model reload') {
    session.flownAutoDelays = { B: { [mount]: legacyDelay } };
    delete session.flownAutoDelayModel;
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }
  if (scenario === 'legacy model') {
    delete session.flownAutoDelayModel;
    delete session.flownAutoDelayHardwareKey;
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }
  if (scenario === 'changed model' || scenario === 'legacy model') {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, aeroModel: 'supersonic' }));
  }
  exit.mockImplementation(id => id === ready.meta.motorId ? null : undefined);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const lookup = vi.spyOn(nozzleDb, 'loadNozzleDb').mockImplementation(async () => { await gate; return 'ready'; });
  try {
    host = await mountApp();
    await waitFor(() => lookup.mock.calls.length > 0, 'the held lookup for Pending');
    if (scenario === 'mixed model reload') {
      window.dispatchEvent(new Event('pagehide'));
      expect(verifiedAutosaveDelays(storedSession()!)).toEqual({ A: { [mount]: flown }, B: { [mount]: legacyDelay } });
      await unmountAll();
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, aeroModel: 'supersonic' }));
      const requests = lookup.mock.calls.length;
      await mountApp();
      await waitFor(() => lookup.mock.calls.length > requests, 'the held lookup after reload');
      const recovery = autosavedDesignFile();
      expect(recovery?.ork).toBe(true);
      const { configs } = importOrk(recovery!.data);
      expect.soft(Object.values(configs.find(config => config.id === 'A')!.motors)[0]?.delay).toBe(provisional);
      expect(Object.values(configs.find(config => config.id === 'B')!.motors)[0]?.delay).toBe(legacyDelay);
      return;
    }
    await openTab(host, 'Motors & Configuration');
    const currentDelay = scenario === 'changed delay' ? provisional + 1 : provisional;
    if (scenario === 'changed delay') await setAutoDelay(currentDelay);
    if (scenario === 'longitude') {
      await type(input(host, 'Longitude'), '10');
      await act(async () => input(host, 'Longitude').dispatchEvent(new FocusEvent('blur', { bubbles: true })));
    }
    if (scenario === 'component rename') {
      await openTab(host, 'Design');
      const part = [...host.querySelectorAll<HTMLElement>('.tree-row')]
        .find(r => r.querySelector('.tree-label')?.textContent === tree.components[0]!.name)!;
      await act(async () => part.click());
      await type(input(host, 'Component name'), 'Renamed stage');
      await openTab(host, 'Motors & Configuration');
    }
    await openConfigOverview(host);
    await act(async () => { button(host.querySelector('.config-overview')!, 'Pending').click(); });
    const recovery = autosavedDesignFile();
    expect(recovery?.ork).toBe(true);
    expect(storedSession()?.activeConfigId).toBe('B');
    const recovered = importOrk(recovery!.data);
    if (scenario === 'longitude') expect(recovered.launch?.longitudeDeg).toBe(10);
    if (scenario === 'component rename') expect(recovered.tree.components[0]!.name).toBe('Renamed stage');
    if (scenario === 'legacy model') {
      expect.soft(storedSession()?.flownAutoDelayModel).toBeUndefined();
      expect.soft(storedSession()?.flownAutoDelayModels?.A).toBeUndefined();
    }
    expect(Object.values(recovered.configs.find(config => config.id === 'A')!.motors)[0]?.delay)
      .toBe(scenario === 'changed delay' || scenario === 'changed model' ? currentDelay : flown);
  } finally { await act(async () => { release(); await gate; }); }
});

it.each([false, true])('W4-r18(b) recovers a stamped ready-row delay during another lookup (hardware changed: %s)', async changed => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const stage = tree.components[0]!.id!;
  const motor = await bundledNozzleMotor();
  const entry = MOTOR_DB.find(row => row.motorId === motor.meta.motorId)!;
  const pending = mountMotorFromDb(entry, motor.spec, motor.spec.ejectionDelay, motor.ignition, { autoDelay: true });
  const ready = { ...pending, meta: { ...pending.meta, motorId: 'ready-catalogue-fixture' } };
  const motors = { [mount]: ready };
  const snapshot = { tree, mountMotors: motors, launch: DEFAULT_CONDITIONS, activeConfigId: 'A', configLayers: 1,
    measured: { massKg: null, cgM: null }, motorLengthLimitsMigrated: true,
    savedConfigs: [
      { id: 'A', name: 'Ready', isDefault: true, motors, nozzles: { [stage]: null } },
      { id: 'B', name: 'Pending', isDefault: false, motors: { [mount]: pending }, nozzles: { [stage]: null } },
    ], savedAt: Date.now(), appVersion: APP_VERSION };
  const delay = motor.spec.ejectionDelay + 4;
  localStorage.setItem(SESSION_KEY, JSON.stringify(snapshot));
  const baseline = sessionStore.loadSession()!;
  const flownAutoDelays = { A: { [mount]: delay }, B: { [mount]: delay } };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...baseline, flownAutoDelays,
    flownAutoDelayHardwareKey: autoDelayHardwareKey(baseline) }));
  expect(verifiedAutosaveDelays(sessionStore.loadSession()!)).toEqual(flownAutoDelays);
  vi.spyOn(nozzleDb, 'publishedExitSync').mockImplementation(id => id === ready.meta.motorId ? null : undefined);
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  if (changed) await type(host.querySelector<HTMLInputElement>('input[id^="cfg-nozzle-"]')!, '7');
  const recovery = autosavedDesignFile();
  expect(recovery?.ork).toBe(true);
  const recovered = importOrk(recovery!.data);
  expect(recovered.tree.components[0]!.nozzleExitDiameter ?? null).toBe(changed ? 0.007 : null);
  expect(Object.values(recovered.configs.find(config => config.name === 'Pending')!.motors)[0]?.delay).toBe(delay);
  expect(Object.values(recovered.motors)[0]?.delay).toBe(changed ? motor.spec.ejectionDelay : delay);
});

it('S7e-5 holds Save while recovering the working design after a Never motor swap', async () => {
  const tree = podTree(defaultTree()) as FlightTree;
  const coreId = motorMounts(tree).find(m => m.id !== 'pod-mmt')!.id!;
  const stage = tree.components[0]!;
  stage.nozzleExitDiameter = 0.007;
  tree.ignitionDefaults = { 'pod-mmt': { event: 'never', delay: 0 } };
  const fixtureMotor = (name: string) => {
    const ex = parseEng(`${name} 18 70 3 0.010 0.024 Test\n0 0\n0.1 12\n1.2 0\n`)[0]!;
    return mountMotorFromDb({ ...exToDbEntry(ex), manufacturerAbbrev: 'Test', motorId: name },
      exToMotorSpec(ex, 3), 3, { event: 'automatic', delay: 0 });
  };
  const core = fixtureMotor('NozzleCore');
  const pod = fixtureMotor('NozzlePod');
  const replacement = fixtureMotor('NozzleReplacement');
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [coreId]: core, 'pod-mmt': pod },
    launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1 }));
  const pickers = vi.spyOn(motorPicker, 'MotorPicker');
  const confirms = vi.spyOn(designConfirms, 'DesignConfirms');
  const autosave = vi.spyOn(sessionStore, 'saveSessionDebounced');
  vi.spyOn(nozzleDb, 'publishedExitSync').mockReturnValue(null);
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  expect(nozzleObserved.loadout?.[0]?.motors.map(m => m.motorId)).toEqual([core.meta.motorId]);
  expect(nozzleObserved.loadout?.[0]?.unlitMotors?.map(m => m.motorId)).toEqual([pod.meta.motorId]);

  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(nozzleDb, 'nozzleForMotorId').mockImplementation(async id => {
    if (id === core.meta.motorId) await gate;
    return null;
  });
  autosave.mockClear();
  const picker = pickers.mock.calls.find(([props]) => props.primaryControlId === 'cfg-mount-pod-mmt-motor')![0];
  const snapshot = vi.spyOn(exportAssembly, 'prepareOrkExport');
  try {
    await act(async () => { picker.onSelect(replacement.label, replacement.spec, replacement.meta); });
    expect(nozzleObserved.loadout?.[0]?.motors.map(m => m.motorId)).toEqual([core.meta.motorId]);
    expect(nozzleObserved.loadout?.[0]?.unlitMotors?.map(m => m.motorId)).toEqual([replacement.meta.motorId]);
    await act(async () => { button(host, 'Save As / Export').click(); });
    expect(button(host.querySelector('.file-menu')!, 'Save .ork').disabled).toBe(true);
    // Call the actual handler used by the confirmation doors, independently of the menu gate.
    await act(async () => { expect(await confirms.mock.calls.at(-1)![0].onSaveOrk()).toEqual({ kind: 'failed' }); });
    expect(snapshot).not.toHaveBeenCalled();
    expect(saveFile).not.toHaveBeenCalled();
    const working = autosave.mock.calls.at(-1)![0];
    expect(working.mountMotors?.['pod-mmt']?.meta.motorId).toBe(replacement.meta.motorId);
    expect(working.tree.components[0]!.nozzleExitDiameter ?? null).toBeNull();
    expect(working.flownAutoDelays).toBeUndefined();
  } finally {
    await act(async () => { release(); await gate; });
  }

  const save = button(host.querySelector('.file-menu')!, 'Save .ork');
  await waitFor(() => !save.disabled, 'nozzle decision');
  const savedSession = autosave.mock.calls.at(-1)![0];
  expect(savedSession.mountMotors?.['pod-mmt']?.meta.motorId).toBe(replacement.meta.motorId);
  expect(savedSession.tree.components[0]!.nozzleExitDiameter ?? null).toBeNull();
  await act(async () => { save.click(); });
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'save after Never motor swap');
  const reopened = importOrk(await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text());
  expect(reopened.tree.components[0]!.nozzleExitDiameter ?? null).toBeNull();
  expect(Object.values(reopened.motors).map(m => m.designation).sort()).toEqual(['NozzleCore', 'NozzleReplacement']);
  expect(Object.values(reopened.motors)).toContainEqual(expect.objectContaining({ designation: 'NozzleReplacement', ignitionEvent: 'never' }));
});

it('J23N r3 a cancelled Save preserves a configuration renamed during nozzle readiness', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await openTab(host, 'Motors & Configuration');
  await act(async () => { button(host, '+ New from loaded motors').click(); });
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  const nozzle = host.querySelector<HTMLInputElement>('input[id^="cfg-nozzle-"]')!;
  await type(nozzle, '0');
  await act(async () => { nozzle.dispatchEvent(new FocusEvent('blur', { bubbles: true })); });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(nozzleDb, 'loadNozzleDb').mockImplementation(async () => { await gate; return 'ready'; });
  vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'cancelled' });
  await saveAs(host, 'Save .ork');
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label^="Rename "]')!.click(); });
  const name = input(host, 'Rename ');
  await type(name, 'Renamed during readiness');
  await act(async () => { name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await act(async () => { release(); await gate; });
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'cancelled Save');
  window.dispatchEvent(new Event('pagehide'));
  expect(storedSession()!.savedConfigs![0]!.name).toBe('Renamed during readiness');
});

it('J23N r3 a flight finished during Save readiness remains unsaved', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await openTab(host, 'Motors & Configuration');
  const nozzle = host.querySelector<HTMLInputElement>('input[id^="cfg-nozzle-"]')!;
  await type(nozzle, '0');
  await act(async () => { nozzle.dispatchEvent(new FocusEvent('blur', { bubbles: true })); });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(nozzleDb, 'loadNozzleDb').mockImplementation(async () => { await gate; return 'ready'; });
  await saveAs(host, 'Save .ork');
  await act(async () => { button(host, 'Launch').click(); });
  await waitFor(() => host.textContent!.includes('Flight complete'), 'flight during readiness');
  await act(async () => { release(); await gate; });
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'Save after flight');
  expect(vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0].flightData).toEqual({});
  window.dispatchEvent(new Event('pagehide'));
  expect(storedSession()!.flownSinceSave).toBe(true);
  await openTab(host, 'Design');
  expect(await guarded(host)).toBe(true);
}, 30000);

it('J23N r3 CDX1 readiness cannot export or mark an earlier document after New', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(nozzleDb, 'publishedExitSync').mockReturnValue(undefined);
  vi.spyOn(nozzleDb, 'loadNozzleDb').mockImplementation(async () => { await gate; return 'ready'; });
  await saveAs(host, 'Save .CDX1', false);
  await act(async () => { button(host, '✕ New').click(); });
  const discard = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Discard & start new');
  if (discard) await act(async () => { discard.click(); });
  await waitFor(() => !host.textContent!.includes('Start a new design?'), 'New completed');
  await act(async () => { release(); await gate; });
  expect(vi.mocked(saveFile)).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-label="Confirm format losses"]')).toBeNull();
  expect(host.textContent).not.toContain('Save .CDX1 anyway');
});

it('Dec21:BX-7 preserves different nozzle settings through Save, share and recovery', async () => {
  const tree = defaultTree();
  const stage = tree.components[0]!;
  stage.nozzleExitDiameter = 0.01;
  const configs: SavedConfig[] = [
    { id: 'A', name: 'Active', isDefault: true, motors: {}, nozzles: { [stage.id!]: 0.01 } },
    { id: 'B', name: 'Other', isDefault: false, motors: {}, nozzles: { [stage.id!]: 0.02 } },
  ];
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    savedConfigs: configs, activeConfigId: 'A', configLayers: 1, appVersion: APP_VERSION, savedAt: Date.now() }));
  const host = await mountApp();
  await saveAs(host, 'Save .ork');
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'nozzle Save');
  expect(host.querySelector('[aria-label="Notices"]')?.textContent ?? '').not.toContain('Nozzle exit diameters differ');
  expect(vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0].configs?.[1]?.nozzles).toEqual(configs[1]!.nozzles);
  const writeText = vi.fn(async (_url: string) => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    await saveAs(host, 'Copy share link');
    await waitFor(() => writeText.mock.calls.length === 1, 'nozzle share');
    expect(host.querySelector('[aria-label="Notices"]')?.textContent ?? '').not.toContain('Nozzle exit diameters differ');
    expect(vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0].configs?.[1]?.nozzles).toEqual(configs[1]!.nozzles);
    window.dispatchEvent(new Event('pagehide'));
    expect(autosavedDesignFile()!.data).toContain('<nozzleconfiguration configid="B">0.02</nozzleconfiguration>');
  } finally { delete (navigator as { clipboard?: unknown }).clipboard; }
}, 30_000);

it('M3 saves real cumulative weights and CGs through the staged CDX1 Save action', async () => {
  const tree = defaultTree();
  tree.components = asStageNodes(tree);
  Object.assign(tree.components[0]!, { overrideMass: 1, overrideSubcomponentsMass: true,
    overrideCGX: 0.2, overrideSubcomponentsCG: true });
  tree.components.push({ type: 'stage', id: 'booster', name: 'Booster', overrideMass: 0.5,
    overrideSubcomponentsMass: true, overrideCGX: 0.2, overrideSubcomponentsCG: true,
    children: [{ type: 'bodytube', id: 'booster-tube', length: 0.4, outerRadius: 0.02 }] });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1 }));
  const host = await mountApp();
  await saveAs(host, 'Save .CDX1');
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'the staged .CDX1 save');
  const xml = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
  // Explicitly included stages apply the cumulative cells. The actual
  // motorless save excludes its booster, whose cells desktop ignores.
  expect(xml).toContain('<IncludeBooster1>False</IncludeBooster1>');
  expect(importCdx1(xml).tree.components[1]!.overrideMass).toBeUndefined();
  const imported = importCdx1(xml.replace('<IncludeBooster1>False</IncludeBooster1>', '<IncludeBooster1>True</IncludeBooster1>'));
  expect(imported.tree.components).toHaveLength(2);
  // Four-decimal pounds/inches allow at most 0.1 g / 0.1 mm here.
  for (const [i, mass, cg] of [[0, 1, 0.2], [1, 0.5, 0.2]] as const) {
    const stage = imported.tree.components[i]!;
    expect(Math.abs((stage.overrideMass as number) - mass)).toBeLessThan(0.0001);
    expect(Math.abs((stage.overrideCGX as number) - cg)).toBeLessThan(0.0001);
  }
}, 30_000);

it.each(['plugged', 'empty', 'early separation'] as const)(
  'Dec21:S13a-17-1 writes the CDX1 sustainer exit (booster case: %s)', async condition => {
    const tree = defaultTree();
    tree.components = asStageNodes(tree);
    const mount = motorMounts(tree)[0]!.id!;
    const motor = await bundledNozzleMotor();
    const sustainer = { ...motor, ignition: { event: 'ejectioncharge', delay: 0 } } satisfies MountMotor;
    const booster = { ...motor, spec: { ...motor.spec, ejectionDelay: condition === 'plugged' ? Infinity : 3 } };
    tree.components.push({ type: 'stage', id: 'booster', separationEvent: condition === 'early separation' ? 'launch' : 'ejection',
      children: [{ type: 'bodytube', id: 'booster-tube', length: 0.4, outerRadius: 0.02, motorMount: true }] });
    const mountMotors = condition === 'empty' ? { [mount]: sustainer } : { [mount]: sustainer, 'booster-tube': booster };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors, launch: DEFAULT_CONDITIONS,
      appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1 }));
    const expectedIn = nozzleDb.publishedExitSync(motor.meta.motorId!)! * 39.37;
    const host = await mountApp();
    await saveAs(host, 'Save .CDX1');
    await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'the staged CDX1 save');
    const xml = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
    const exitIn = Number(xml.match(/<SustainerNozzle>([^<]+)<\/SustainerNozzle>/)?.[1]);
    expect(exitIn).toBeCloseTo(expectedIn, 4);
  }, 30_000);

it.each(['off', 'on', 'gap'] as const)('uses the active booster marks when saving CDX1 (%s)', async layout => {
  const tree = defaultTree();
  tree.components = asStageNodes(tree);
  await loadRasaeroMotorNames();
  const row = (await Promise.all(MOTOR_DB.filter(m => m.manufacturerAbbrev === 'Estes' && m.diameter === 18
    && cdx1MotorName({ designation: m.designation, manufacturer: m.manufacturerAbbrev,
      diameter: m.diameter / 1000, length: m.length / 1000 }).kind === 'exact')
    .map(async m => await bundleHasCurve(m.motorId) ? m : null))).find(m => m !== null)!;
  const motor = (await loadCatalogueMotor(row.manufacturerAbbrev, row.designation, 0))!;
  const motors = { [motorMounts(tree)[0]!.id!]: motor };
  for (const [id, name] of layout === 'gap' ? [['first', 'First Booster'], ['second', 'Second Booster']] : [['first', 'First Booster']]) {
    const mountId = `${id}-tube`;
    tree.components.push({ type: 'stage', id, name, children: [
      { type: 'bodytube', id: mountId, length: 0.4, outerRadius: 0.02, motorMount: true },
    ] });
    motors[mountId] = motor;
  }
  const stageActiveness = { first: layout === 'on', ...(layout === 'gap' ? { second: true } : {}) };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: motors, launch: DEFAULT_CONDITIONS,
    appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1, activeConfigId: 'a',
    savedConfigs: [{ id: 'a', name: 'Flight', isDefault: true, motors, stageActiveness }] }));
  const host = await mountApp();
  await saveAs(host, 'Save .CDX1');
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'CDX1 with the active booster marks');
  const xml = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
  expect(xml).toContain(`<IncludeBooster1>${layout === 'on' ? 'True' : 'False'}</IncludeBooster1>`);
  expect(xml.includes('<Booster1Engine>')).toBe(layout === 'on');
  expect(xml).toContain(`<IncludeBooster2>${layout === 'gap' ? 'True' : 'False'}</IncludeBooster2>`);
}, 30_000);

it('CDX1-NAMES-1 names an unlisted engine in the save dialog and leaves it out of the download', async () => {
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const row = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Estes' && m.diameter === 18 && m.delays?.split(',').includes('5'))!;
  const motor = (await loadCatalogueMotor(row.manufacturerAbbrev, row.designation, 5))!;
  motor.spec.designation = 'Unlisted test motor';
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor }, launch: DEFAULT_CONDITIONS,
    savedAt: Date.now(), appVersion: APP_VERSION }));
  const host = await mountApp();
  await saveAs(host, 'Save .CDX1', false);
  await waitFor(() => !!host.querySelector('[role="dialog"]'), 'CDX1 loss preview');
  const preview = host.querySelector('[role="dialog"]')!;
  expect(preview.textContent).toMatch(/no motor that fits.*Unlisted test motor.*Estes.*Choose the motor on RASAero’s Flight Simulation screen/);
  await act(async () => { button(preview, 'Save .CDX1 anyway').click(); });
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'CDX1 save without the unlisted engine');
  const xml = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
  expect(xml).not.toContain('<SustainerEngine>');
}, 30_000);

it.each([['rkt', 'empty.rkt'], ['cdx1', 'empty.CDX1']])('offers no .ork fallback in the %s header for an empty design', async (format, name) => {
  const tree: RocketTree = { name: 'Empty', components: [{ type: 'stage', id: 'stage', children: [] }] };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    savedAt: Date.now(), appVersion: APP_VERSION, designFile: { name, format, via: 'opened' } }));
  const host = await mountApp();
  await waitFor(() => !!host.querySelector('.design-loss-warning'), 'empty design loss warning');
  const warning = host.querySelector<HTMLButtonElement>('.design-loss-warning')!;
  expect(warning.textContent).toContain("This design can't be saved");
  expect(warning.textContent).not.toContain('save as .ork');
  await act(async () => { warning.click(); });
  const dialog = host.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('Add at least one nose cone, body tube or transition before saving.');
  expect(dialog.textContent).not.toContain('Save .ork instead');
}, 30_000);

it('RAS r2 E4-1 omits a build-refused engine from CDX1 save and names it in the loss preview', async () => {
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const row = (await Promise.all(MOTOR_DB.filter(m => m.manufacturerAbbrev === 'Estes')
    .map(async m => await bundleHasCurve(m.motorId) ? m : null))).find(m => m !== null)!;
  const motor = (await loadCatalogueMotor(row.manufacturerAbbrev, row.designation, 0))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor }, launch: DEFAULT_CONDITIONS,
    savedAt: Date.now(), appVersion: APP_VERSION }));
  const build = designBuild.buildDesign;
  let dryMassKg = 0;
  vi.spyOn(designBuild, 'buildDesign').mockImplementation((input, factory) => {
    const result = build({ ...input, assigned: [] }, factory);
    if (!('error' in result)) dryMassKg = result.info.mass;
    return 'error' in result ? result : { ...result, motorFailures: [{ mountId: id, text: 'Rejected test motor' }] };
  });
  const host = await mountApp();
  await saveAs(host, 'Save .CDX1', false);
  await waitFor(() => !!host.querySelector('[role="dialog"]'), 'CDX1 loss preview');
  const preview = host.querySelector('[role="dialog"]')!;
  expect(preview.textContent).toContain(motor.spec.designation);
  expect(preview.textContent).toMatch(/engine is not saved.*build refused it/);
  expect(preview.textContent).toContain('The launch weight excludes this motor.');
  await act(async () => { button(preview, 'Save .CDX1 anyway').click(); });
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'refused-engine CDX1 save');
  const xml = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
  expect(xml).not.toContain('<SustainerEngine>');
  expect(dryMassKg).toBeGreaterThan(0);
  // Four decimal places in pounds allow less than 0.1 g of output rounding.
  expect(Number(/<SustainerLaunchWt>([^<]+)/.exec(xml)![1]) / 2.20462262).toBeCloseTo(dryMassKg, 4);
}, 30_000);

it('S13a-14-2 r3 skips prefix builds for a staged CDX1 live check with no omitted engine', async () => {
  const tree = defaultTree();
  tree.components = [...asStageNodes(tree), { type: 'stage', id: 'booster', children: [
    { type: 'bodytube', id: 'booster-tube', length: 0.4, outerRadius: 0.02 },
  ] }];
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1,
    designFile: { name: 'staged.CDX1', format: 'cdx1', via: 'opened' } }));
  const prefixes = vi.spyOn(cdx1Figures, 'cdx1StageFigures');
  const liveCheck = vi.spyOn(formatLoss, 'checkFormatLossOf');
  const host = await mountApp();
  await waitFor(() => liveCheck.mock.calls.length > 0, 'debounced CDX1 loss check');
  expect(liveCheck).toHaveBeenCalledWith('cdx1', expect.any(Function), false);
  expect(prefixes).not.toHaveBeenCalled();

  await saveAs(host, 'Save .CDX1');
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'staged CDX1 save');
  expect(prefixes).toHaveBeenCalled();
  const xml = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
  expect(Number(/<SustainerLaunchWt>([^<]+)/.exec(xml)![1])).toBeGreaterThan(0);
}, 30_000);

it('Dec21:S7c-1 reads the stage marks as they stand now for the loss note', async () => {
  const tree = defaultTree();
  tree.components = [...asStageNodes(tree), { type: 'stage', id: 'booster', children: [
    { type: 'bodytube', id: 'booster-tube', length: 0.4, outerRadius: 0.02, motorMount: true },
  ] }];
  const row = (await Promise.all(MOTOR_DB.filter(m => m.manufacturerAbbrev === 'Estes')
    .map(async m => await bundleHasCurve(m.motorId) ? m : null))).find(m => m !== null)!;
  const motor = (await loadCatalogueMotor(row.manufacturerAbbrev, row.designation, 0))!;
  // The file left the empty booster out; the motor loaded since has switched it on, which no save has written back yet.
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { 'booster-tube': motor }, launch: DEFAULT_CONDITIONS,
    appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1, activeConfigId: 'a',
    savedConfigs: [{ id: 'a', name: 'Left out', isDefault: true, motors: {}, stageActiveness: { booster: false } }],
    designFile: { name: 'staged.CDX1', format: 'cdx1', via: 'opened' } }));
  const liveCheck = vi.spyOn(formatLoss, 'checkFormatLossOf');
  await mountApp();
  await waitFor(() => liveCheck.mock.results.length > 0, 'debounced CDX1 loss check');
  const report = JSON.stringify(liveCheck.mock.results.at(-1)!.value);
  expect(report).toContain('losses');
  expect(report).not.toContain('Which stages each flight configuration switches off');
}, 30_000);

it('Dec21:S1a-5 and Dec21:S1a-b3 count omitted summaries through the App Save command', async () => {
  // Dec21:S5a-g6: the first row wins even when the second has a lower apogee.
  const sims = [222, 111].map((altitude, i) => `<simulation status="outdated"><name>Recorded ${i + 1}</name>
    <conditions><configid>A</configid></conditions><flightdata maxaltitude="${altitude}"/>
    <aeromodel runid="recorded-${i + 1}">classic</aeromodel></simulation>`).join('');
  const desktop = '<simulation status="uptodate"><name>Desktop flight</name><conditions><configid>A</configid></conditions>'
    + '<flightdata maxaltitude="333"/></simulation>';
  const xml = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket><name>Two historical simulations</name>
    <motorconfiguration configid="A" default="true"><name>A</name></motorconfiguration>
    <subcomponents><stage><name>Main</name><subcomponents><bodytube><length>0.3</length>
    <radius>0.02</radius><thickness>0.001</thickness></bodytube></subcomponents></stage></subcomponents>
    </rocket><simulations>${sims}${desktop}</simulations></openrocket>`;
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await pick(host, new File([xml], 'two-historical.ork'));
  await waitFor(() => shownName(host) === 'Two historical simulations', 'historical simulations to open');
  await saveAs(host, 'Save .ork');
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'historical simulation to save');
  const saved = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
  expect(importOrk(saved).storedSimulations).toEqual([
    expect.objectContaining({ configId: 'A', status: 'outdated', data: expect.objectContaining({ runId: 'recorded-1', maxAltitude: 222 }) }),
  ]);
  await waitFor(() => Boolean(host.textContent?.includes(
    'The file you opened held 1 stored prediction of desktop OpenRocket. This copy does not; run the simulations again in desktop OR if you need them, or keep the original file if you still have it. This copy leaves out 1 additional app flight summary. Keep the original .ork, if you still have it, to retain it.',
  )), 'save omission receipt');
}, 30_000);

it.each([false, true])('Dec21:S1a-5 re-saves an app-written summary without a loss caution (relaunch %s)', async relaunch => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    tree, mountMotors: { [mount]: motor }, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
    configLayers: 1, activeConfigId: 'A',
    savedConfigs: [{ id: 'A', name: 'Calm', isDefault: true, motors: { [mount]: motor } }],
  }));
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  const saveCopy = async (count: number) => {
    await saveAs(host, 'Save .ork');
    await waitFor(() => vi.mocked(saveFile).mock.calls.length === count, 'save copy');
    return (vi.mocked(saveFile).mock.calls[count - 1]![0] as Blob).text();
  };
  const initial = await saveCopy(1);
  await pick(host, new File([initial], 'Flight design.ork'));
  await waitFor(() => storedSession()?.designFile?.name === 'Flight design.ork'
    && !button(host, 'Launch').disabled, 'native design to open');
  const launch = async (count: number) => {
    await act(async () => { button(host, 'Launch').click(); });
    await waitFor(() => (JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as unknown[]).length === count, 'flight to save');
  };
  await launch(1);
  const first = await saveCopy(2);
  const runId = importOrk(first).storedSimulations?.[0]?.data.runId;
  expect(runId).toBeTruthy();
  await pick(host, new File([first], 'App flight.ork'));
  await waitFor(() => storedSession()?.importedDocument?.storedSimulations[0]?.data.runId === runId
    && !button(host, 'Launch').disabled, 'saved flight to reopen');
  if (relaunch) await launch(2);
  const second = await saveCopy(3);
  const saved = importOrk(second).storedSimulations!;
  expect(saved).toHaveLength(1);
  expect(saved[0]!.status).toBe('uptodate');
  expect(saved[0]!.data.runId === runId).toBe(!relaunch);
  await waitFor(() => host.textContent!.includes('download folder'), 'second save receipt');
  expect(host.textContent).not.toContain('additional app flight summary');
}, 30_000);

it.each([1, 2])('M3 allows a failed-build CDX1 save only with one stage (%i stages)', async count => {
  const tree = defaultTree();
  tree.components = asStageNodes(tree);
  if (count === 2) tree.components.push({ type: 'stage', id: 'booster', children: [
    { type: 'bodytube', length: 0.4, outerRadius: 0.02 },
  ] });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
    appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1 }));
  vi.spyOn(designBuild, 'buildDesign').mockReturnValue({ error: 'Test build unavailable' });
  const host = await mountApp();
  await saveAs(host, 'Save .CDX1');
  await waitFor(() => count === 1 ? vi.mocked(saveFile).mock.calls.length === 1
    : host.textContent!.includes('could not calculate the stage weights'), 'failed-build save outcome');
  expect(vi.mocked(saveFile).mock.calls).toHaveLength(count === 1 ? 1 : 0);
}, 30_000);
const RUNS_KEY = 'online-openrocket.sim-runs.v1';

let mounted: { root: Root; host: HTMLElement }[] = [];

async function settle(ms = 0): Promise<void> {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
}

async function waitFor(pred: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await settle(50);
  }
}

async function mountApp(strict = false): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  await act(async () => {
    const app = <PrefsProvider><App /></PrefsProvider>;
    root.render(strict ? <StrictMode>{app}</StrictMode> : app);
  });
  return host;
}
it('refuses an unreadable restored motor delay and leaves the mount empty with a caution', async () => {
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const db = MOTOR_DB.find(m => m.diameter === 18 && m.delays?.split(',').includes('5'))!;
  const motor = (await loadCatalogueMotor(db.manufacturerAbbrev, db.designation, 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: {
    ...motor, spec: { ...motor.spec, ejectionDelay: '5' },
  } }, launch: DEFAULT_CONDITIONS, savedAt: Date.now() }));
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  const plugged = [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
    .find(box => box.closest('label')?.textContent?.trim() === 'plugged')!;
  expect(plugged).toBeUndefined();
  expect(host.querySelector<HTMLInputElement>(`#ejection-delay-${id}`)).toBeNull();
  expect(host.textContent).toContain('Unreadable motor records were removed');
});

async function unmountAll(): Promise<void> {
  // pagehide first: it is what flushes the debounced autosave on a real close.
  window.dispatchEvent(new Event('pagehide'));
  for (const { root, host } of mounted) {
    await act(async () => { root.unmount(); });
    host.remove();
  }
  mounted = [];
}

it('J6 excludes a build-refused motor from nozzle follow, the image and its mass heading', async () => {
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor }, launch: DEFAULT_CONDITIONS,
    savedAt: Date.now(), appVersion: APP_VERSION }));
  const build = designBuild.buildDesign;
  vi.spyOn(designBuild, 'buildDesign').mockImplementation((input, factory) => {
    const result = build({ ...input, assigned: [] }, factory);
    return 'error' in result ? result : { ...result, motorFailures: [{ mountId: id, text: 'Rejected test motor' }] };
  });
  const host = await mountApp();
  expect(nozzleObserved.loadout!.flatMap(s => s.motors)).toHaveLength(0);
  expect(host.querySelector('svg rect[fill="var(--launch)"]')).toBeNull();
  await act(async () => { button(host, '⬇ SVG').click(); });
  const svg = vi.mocked(downloadImage).mock.calls.at(-1)![0];
  // J4 S2-b1: with a refused motor the header withholds mass and CG and says why (not "Dry mass": a motor was loaded).
  expect(String(svg)).toContain('Complete-loadout mass, CG and stability unavailable');
  expect(String(svg)).not.toContain('Launch mass');
  expect([...host.querySelectorAll('h2')].some(h => h.textContent === 'Drag analysis')).toBe(false);
  expect(host.textContent).toContain('Drag analysis unavailable');
  expect(host.querySelector('.vitals-item-stability')?.textContent).toContain('unavailable');
  expect(host.querySelector('.vitals-item-mass')?.textContent).toContain('unavailable');
  expect(host.querySelector('.vitals-motor-label')?.textContent).toContain('Motor omitted from build');
  expect(host.querySelector('.stats-chip')).toBeNull();
  expect(host.querySelectorAll('[data-loadout-figures]')).toHaveLength(0);
  const expandStats = host.querySelector<HTMLButtonElement>('.stats-drawer-chip');
  if (expandStats) await act(async () => expandStats.click());
  expect(host.querySelector('.stats-drawer')?.textContent).toContain('Complete-loadout mass, CG, CP and stability unavailable');
  expect(host.querySelector('.stats-drawer')?.textContent).not.toContain('CG (loaded)');
  await act(async () => { button(host, 'Motors & Configuration').click(); });
  expect(host.querySelector('.motors-schematic [data-loadout-figures]')).toBeNull();
  await act(async () => { button(host, 'Fly').click(); });
  expect(host.querySelector('.fly-stability')).toBeNull();
  expect(host.querySelector('.fly-screen [data-loadout-figures]')).toBeNull();
  expect(host.querySelector('.fly-motor')?.textContent).not.toContain(motor.label);
  expect(host.querySelector('.fly-screen')?.textContent).toContain('Motor omitted from build');
}, 30000);

it('ADV S2-g2 counts only installed copies beside a valid primary motor', async () => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  const parent = treeModel.findParent(tree, mount.id!)!;
  if (parent === 'stage') throw new Error('Expected a body-mounted starter motor tube');
  parent.children!.push({ ...mount, id: 'accepted-peer', name: 'Accepted peer' },
    { ...mount, id: 'refused-peer', name: 'Refused peer' });
  const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree,
    mountMotors: { [mount.id!]: motor, 'accepted-peer': motor, 'refused-peer': motor },
    launch: DEFAULT_CONDITIONS, savedAt: Date.now(), appVersion: APP_VERSION }));
  const build = designBuild.buildDesign;
  vi.spyOn(designBuild, 'buildDesign').mockImplementation((input, factory) => {
    const result = build({ ...input, assigned: input.assigned.filter(([id]) => id !== 'refused-peer') }, factory);
    return 'error' in result ? result : { ...result, motorFailures: [{ mountId: 'refused-peer', text: 'Rejected test motor' }] };
  });
  const host = await mountApp();
  expect(host.querySelector('.vitals-motor-label')?.textContent).toContain(motor.label);
  expect(host.querySelector('.vitals-motor-count')?.textContent).toBe(' +1');
  const recovery = [...host.querySelectorAll('.vitals-item')].find(el => el.querySelector('.vitals-label')?.textContent === 'Recovery')!;
  expect(recovery.querySelector('.vitals-value')?.textContent).toContain('n/a');
  expect(recovery.getAttribute('title')).toContain('motor omitted from build');
  expect(host.querySelector('.recovery-sizing')?.textContent).toContain('motor omitted from build');
  expect(host.querySelector('.recovery-size-line')).toBeNull();
  await act(async () => { button(host, 'Fly').click(); });
  expect(host.querySelector('.fly-motor-name')?.textContent).toBe(`${motor.label} +1`);
  const flyRecovery = [...host.querySelectorAll('.fly-stat')].find(el => el.textContent?.includes('Recovery weight'))!;
  expect(flyRecovery.getAttribute('title')).toContain('motor omitted from build');
  expect(flyRecovery.textContent).toContain('—');
  await act(async () => { button(host, 'Motors & Configuration').click(); });
  const padMass = host.querySelector<HTMLInputElement>('input[aria-label^="Weighed pad mass"]')!;
  expect(padMass.getAttribute('placeholder') ?? '').toBe('');
}, 30000);

it('ADV r2 keeps refused-primary counts and tooltip honest', async () => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  const parent = treeModel.findParent(tree, mount.id!)!;
  if (parent === 'stage') throw new Error('Expected a body-mounted tube');
  parent.children!.push({ ...mount, id: 'peer1', name: 'Accepted one' }, { ...mount, id: 'peer2', name: 'Accepted two' });
  const db = MOTOR_DB.find(m => m.diameter === 18 && m.delays?.split(',').includes('5'))!;
  const motor = (await loadCatalogueMotor(db.manufacturerAbbrev, db.designation, 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree,
    mountMotors: { [mount.id!]: motor, peer1: motor, peer2: motor }, launch: DEFAULT_CONDITIONS,
    savedAt: Date.now(), appVersion: APP_VERSION }));
  const build = designBuild.buildDesign;
  vi.spyOn(designBuild, 'buildDesign').mockImplementation((input, factory) => {
    const result = build({ ...input, assigned: input.assigned.filter(([id]) => id !== mount.id) }, factory);
    return 'error' in result ? result : { ...result, motorFailures: [{ mountId: mount.id!, text: 'Rejected test motor' }] };
  });
  const host = await mountApp();
  expect(host.querySelector('.vitals-motor-label')?.textContent).toBe('Motor omitted from build');
  expect(host.querySelector('.vitals-motor-count')).toBeNull();
  expect(host.querySelector('.vitals-item-flight')?.getAttribute('title')).toContain('omitted from build');
}, 30000);

it('ADV r2 keeps rail buttons on their fallback placement with an incomplete loadout', async () => {
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
  body.children!.push({ id: 'rail-test', type: 'railbutton', name: 'Test buttons', instanceCount: 2,
    position: { method: 'top', offset: 0.12 }, instanceSeparation: 0.1 });
  const db = MOTOR_DB.find(m => m.diameter === 18 && m.delays?.split(',').includes('5'))!;
  const motor = (await loadCatalogueMotor(db.manufacturerAbbrev, db.designation, 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [id]: motor },
    launch: DEFAULT_CONDITIONS, savedAt: Date.now(), appVersion: APP_VERSION }));
  const build = designBuild.buildDesign;
  vi.spyOn(designBuild, 'buildDesign').mockImplementation((input, factory) => {
    const result = build({ ...input, assigned: [] }, factory);
    return 'error' in result ? result : { ...result, motorFailures: [{ mountId: id, text: 'Rejected test motor' }] };
  });
  const add = vi.spyOn(addComponent, 'addNewComponent');
  const host = await mountApp();
  const row = [...host.querySelectorAll<HTMLElement>('.tree-row')].find(el => el.querySelector('.tree-label')?.textContent === 'Test buttons')!;
  await act(async () => row.click());
  const auto = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Auto-place rail buttons'))!;
  expect(auto.disabled).toBe(true);
  expect(auto.title).toContain('motor omitted from build');
  expect(auto.title).toContain('Keep');
  const addTo = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === `+ Add to ${body.name}`)!;
  await act(async () => addTo.click());
  const rail = [...host.querySelectorAll<HTMLButtonElement>('.add-menu-item')].find(b => b.textContent?.includes('Rail button'))!;
  await act(async () => rail.click());
  expect(add.mock.results.at(-1)?.value.railButtonRule).toMatch(/^tube-/);
}, 30000);

it.each(['csv', 'xlsx'])('J6 reports a component %s download failure locally', async kind => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  vi.mocked(saveFile).mockRejectedValueOnce(new Error('Blocked Blob URL'));
  await saveAs(host, `Export .${kind}`);
  expect(host.textContent).toContain(`Component ${kind.toUpperCase()} export failed: Blocked Blob URL`);
}, 30000);

it('J6 reports a raw autosave recovery download failure locally', async () => {
  localStorage.setItem(SESSION_KEY, '{broken');
  const host = await mountApp();
  expect(host.querySelector('.autosave-paused-alert')?.textContent).toContain('could not be read');
  expect(host.querySelector('.autosave-paused-alert')?.textContent).not.toContain('10,000');
  vi.mocked(saveFile).mockRejectedValueOnce(new Error('Blocked Blob URL'));
  await act(async () => button(host, 'Download the autosaved design').click());
  expect(host.textContent).toContain('Autosave download failed: Blocked Blob URL');
  expect(localStorage.getItem(SESSION_KEY)).toBe('{broken');
}, 30000);

describe('AS1 preserved autosave replacement', () => {
  const question = (host: HTMLElement) => host.querySelector<HTMLElement>('[aria-label="Replace the autosaved design"]');
  const flush = () => window.dispatchEvent(new Event('pagehide'));
  const raw = JSON.stringify({ tree: null, mountMotors: [{ old: 'motor' }], savedConfigs: [{ old: 'config' }],
    launch: { windAverage: 17 } });
  const doors = ['New', 'picker', 'Examples', 'Recent', 'share', 'motor link'] as const;
  const pendingReads = new Set<() => void>();
  afterEach(async () => {
    await act(async () => { for (const release of pendingReads) release(); });
    pendingReads.clear();
  });

  // A refused import must not leak any of its post-apply effects.
  const importReceipts = (host: HTMLElement) => host.querySelector('.notice-bar')?.textContent?.match(/Loaded “[^”]*”\./g) ?? [];
  function refusalCheckpoint(host: HTMLElement) {
    return { fileName: host.querySelector('.design-file-name')?.textContent,
      receipts: importReceipts(host), runs: localStorage.getItem(RUNS_KEY), record: vi.spyOn(sessionDebugLog, 'record') };
  }
  function expectNoImport(host: HTMLElement, before: ReturnType<typeof refusalCheckpoint>, fileName?: string) {
    if (fileName) expect(recentDesigns.rememberRecentDesign).not.toHaveBeenCalledWith(fileName, expect.anything());
    else expect(recentDesigns.rememberRecentDesign).not.toHaveBeenCalled();
    expect(before.record).not.toHaveBeenCalledWith('import-complete');
    expect(importReceipts(host)).toEqual(before.receipts);
    if (host.isConnected) expect(host.querySelector('.design-file-name')?.textContent).toBe(before.fileName);
    expect(localStorage.getItem(RUNS_KEY)).toBe(before.runs);
    expect(host.querySelector('[aria-label="Choose motors for this file"]')).toBeNull();
  }

  function sideEffectXml(name: string) {
    const tree = { ...defaultTree(), name };
    const db = MOTOR_DB.find(m => m.diameter === 18 && m.delays?.split(',').some(d => /^\d+$/.test(d)))!;
    const mount = motorMounts(tree)[0]!.id!;
    return exportOrk({ name, tree, launch: DEFAULT_CONDITIONS, configs: [{ id: 'stored', name: 'Stored flight', isDefault: true,
      motors: { [mount]: { manufacturer: 'AS2 missing maker', designation: db.designation,
        delay: Number(db.delays!.split(',').find(d => /^\d+$/.test(d))), diameter: db.diameter / 1000, length: db.length / 1000 } } }],
      flightData: { stored: { aeroModel: 'classic', maxAltitude: 123, importedSummary: true } } });
  }

  async function acceptedSlowOpen(door: 'picker' | 'share' | 'motor link', paused: boolean | 'over-limit' = true) {
    if (paused === 'over-limit') localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: { name: 'Preserved oversized design', components: [{ type: 'stage', children: [{ type: 'bodytube', children: [
        { type: 'podset', instanceCount: 32, children: [{ type: 'bodytube', children: [
          { type: 'podset', instanceCount: 32, children: [{ type: 'bodytube', children: [
            { type: 'podset', instanceCount: 32, children: [{ type: 'bodytube' }] },
          ] }] },
        ] }] },
      ] }] }] }, launch: DEFAULT_CONDITIONS, savedAt: Date.now(),
    }));
    else if (paused) localStorage.setItem(SESSION_KEY, raw);
    const enter = await prepareDoor(door);
    let release: () => void;
    let file = enter.file;
    if (door === 'picker') ({ file, release } = heldFile(enter.xml, 'Older.ork'));
    else vi.mocked(decodeShareFragment).mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve(enter.xml);
    }));
    const host = await mountApp();
    if (door === 'picker') await pick(host, file);
    if (paused) await act(async () => { button(question(host)!, 'Continue').click(); });
    const finish = () => { release?.(); pendingReads.delete(finish); };
    pendingReads.add(finish);
    return { host, release: finish, treeName: 'Replacement design' };
  }

  it.each(['picker', 'share'].flatMap(older => ['New', 'file'].flatMap(newer => ['Cancel', 'Continue']
    .map(answer => ({ older: older as 'picker' | 'share', newer, answer })))))(
    'r2 accepted $older survives $newer Cancel; Continue supersedes it ($answer)', async ({ older, newer, answer }) => {
      const { host, release, treeName } = await acceptedSlowOpen(older);
      const newerFile = new File([exportOrk({ name: 'Newer design', tree: { ...defaultTree(), name: 'Newer design' } })], 'Newer.ork');
      if (newer === 'New') await act(async () => { button(host, '✕ New').click(); });
      else await pick(host, newerFile);
      expect(question(host)).not.toBeNull();
      expect(button(question(host)!, 'Download the autosaved design (JSON)')).toBe(document.activeElement);
      await act(async () => { button(question(host)!, answer).click(); });
      await act(async () => { release(); });
      await waitFor(() => pageActivity.importsInProgress() === 0, 'both accepted actions finish');
      expect(shownName(host)).toBe(answer === 'Cancel' ? treeName : newer === 'New' ? 'New Rocket' : 'Newer design');
      flush();
      expect(localStorage.getItem(SESSION_KEY)).not.toBe(raw);
      expect(host.textContent).not.toContain('was not opened because');
    }, 30_000);

  it.each([true, 'over-limit'].flatMap(paused => ['picker', 'share'].flatMap(older => ['New', 'file']
    .flatMap(newer => ['Cancel', 'Continue'].map(answer => ({ paused: paused as true | 'over-limit', older: older as 'picker' | 'share', newer, answer }))))))(
    'r3 holds completed $older behind $newer replacement until $answer (paused: $paused)', async ({ paused, older, newer, answer }) => {
      const { host, release, treeName } = await acceptedSlowOpen(older, paused);
      const original = localStorage.getItem(SESSION_KEY);
      const preserved = autosavedDesignFile()!;
      const apply = vi.spyOn(importApply, 'applyImportPlan');
      const resolved = vi.spyOn(importApply, 'resolveImportMotors');
      const download = async () => {
        const dialog = question(host)!;
        expect(dialog).not.toBeNull();
        expect(dialog.textContent).toContain(paused === true ? 'could not be read' : 'exceeds the 10,000');
        await act(async () => { button(dialog, 'Download the autosaved design').click(); });
        const downloaded = vi.mocked(saveFile).mock.calls.at(-1)![0];
        // The recovery .ork writer mints ids for old nodes/configs without ids.
        const withoutGeneratedIds = (data: string) => data.replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/g, 'generated-id');
        expect(typeof downloaded).toBe('string');
        expect(paused === true ? downloaded : withoutGeneratedIds(String(downloaded)))
          .toBe(paused === true ? preserved.data : withoutGeneratedIds(preserved.data));
        expect(question(host)).toBe(dialog);
        flush();
        expect(localStorage.getItem(SESSION_KEY)).toBe(original);
      };
      const newerFile = new File([exportOrk({ name: 'Newer design', tree: { ...defaultTree(), name: 'Newer design' } })], 'Newer.ork');
      if (newer === 'New') await act(async () => { button(host, '✕ New').click(); });
      else await pick(host, newerFile);
      await download();
      const focused = document.activeElement;
      await act(async () => { release(); });
      await waitFor(() => resolved.mock.results.length > 0, 'older open reaches motor resolution');
      await act(async () => { await resolved.mock.results[0]!.value; });
      expect(apply).not.toHaveBeenCalled();
      expect(shownName(host)).not.toBe(treeName);
      expect(document.activeElement).toBe(focused);
      await download();
      await act(async () => { button(question(host)!, answer).click(); });
      await waitFor(() => pageActivity.importsInProgress() === 0, 'both accepted actions finish');
      expect(question(host)).toBeNull();
      expect(shownName(host)).toBe(answer === 'Cancel' ? treeName : newer === 'New' ? 'New Rocket' : 'Newer design');
      expect(apply).toHaveBeenCalledTimes(answer === 'Continue' && newer === 'New' ? 0 : 1);
      flush();
      expect(localStorage.getItem(SESSION_KEY)).not.toBe(original);
      expect(host.textContent).not.toContain('Autosave is paused');
    }, 30_000);

  it.each(['picker', 'share'].flatMap(older => ['Examples', 'Recent'].map(chooser => ({ older: older as 'picker' | 'share', chooser }))))(
    'r2 accepted $older finishes normally under the $chooser chooser', async ({ older, chooser }) => {
      const { host, release, treeName } = await acceptedSlowOpen(older);
      await act(async () => { button(host, chooser === 'Recent' ? 'Recent…' : 'Examples').click(); });
      await waitFor(() => !!host.querySelector(chooser === 'Recent' ? '.recent-design-list' : '.example-design-list'), 'chooser opens');
      const focused = document.activeElement;
      await act(async () => { release(); });
      await waitFor(() => pageActivity.importsInProgress() === 0, 'accepted read finishes');
      expect(shownName(host)).toBe(treeName);
      expect(document.activeElement).toBe(focused);
      expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
      expect(host.textContent).not.toContain('was not opened because');
      flush();
      expect(storedSession()!.tree.name).toBe(treeName);
    }, 30_000);

  it.each([false, true].flatMap(paused => ['share', 'motor link'].flatMap(door => ['New', 'loss', 'Examples', 'Recent', 'Scale', 'bundle']
    .map(blocker => ({ paused, door: door as 'share' | 'motor link', blocker })))))(
    'r2 $door offer waits behind $blocker and protects edits (paused: $paused)', async ({ paused, door, blocker }) => {
      const { host, release, treeName } = await acceptedSlowOpen(door, paused);
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited while decoding');
      if (blocker === 'New') await act(async () => { button(host, '✕ New').click(); });
      else if (blocker === 'loss') {
        vi.spyOn(formatLoss, 'checkFormatLossSafely').mockReturnValue({ format: 'rkt', refused: null, losses: ['Test format loss'] });
        await saveAs(host, 'Save .rkt', false);
      }
      else if (blocker === 'Scale') await act(async () => { button(host, 'Scale').click(); });
      else if (blocker === 'bundle') {
        const launch = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
        await waitFor(() => !launch.disabled, 'starter ready to fly');
        await act(async () => { launch.click(); });
        await waitFor(() => !![...host.querySelectorAll('button')].find(b => b.textContent === 'Export flight-data bundle'), 'flown run');
        await act(async () => { button(host, 'Export flight-data bundle').click(); });
      }
      else await act(async () => { button(host, blocker === 'Recent' ? 'Recent…' : 'Examples').click(); });
      await waitFor(() => host.querySelectorAll('[role="dialog"][aria-modal="true"]').length === 1, 'blocking dialog');
      if (blocker === 'Examples') await waitFor(() => !!host.querySelector('.example-design-list'), 'example chooser loaded');
      const visible = host.querySelector('[role="dialog"][aria-modal="true"]')!;
      const focused = document.activeElement;
      const apply = vi.spyOn(importApply, 'applyImportPlan');
      await act(async () => { release(); });
      await waitFor(() => pageActivity.importsInProgress() === 0, 'link ready');
      expect(apply).not.toHaveBeenCalled();
      expect(shownName(host)).toBe('Edited while decoding');
      expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
      expect(document.activeElement).toBe(focused);
      expect(host.querySelector('[aria-label="Open design from link"]')).toBeNull();
      await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      expect(visible.isConnected).toBe(false);
      await waitFor(() => !!host.querySelector('[aria-label="Open design from link"]'), 'deferred link offer');
      const offer = host.querySelector('[aria-label="Open design from link"]')!;
      expect(offer.contains(document.activeElement)).toBe(true);
      expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
      if (paused) expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
      await act(async () => { button(offer, `Open “${treeName}”`).click(); });
      await waitFor(() => shownName(host) === treeName, 'accepted offered link applies');
      expect(apply).toHaveBeenCalledOnce();
      expect(question(host)).toBeNull();
      flush();
      expect(storedSession()!.tree.name).toBe(treeName);
      expect(host.textContent).not.toContain('Autosave is paused');
    }, 30_000);

  it('r2 healthy file confirmation waits behind an existing link offer', async () => {
    const { host, release } = await acceptedSlowOpen('share', false);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited while decoding');
    await act(async () => { release(); });
    await waitFor(() => !!host.querySelector('[aria-label="Open design from link"]'), 'link offer');
    const focused = document.activeElement;
    await pick(host, new File(['not yet read'], 'Second.ork'));
    expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
    expect(host.querySelector('[aria-label="Unsaved changes"]')).toBeNull();
    expect(document.activeElement).toBe(focused);
    await act(async () => { button(host.querySelector('[aria-label="Open design from link"]')!, 'Keep my design').click(); });
    await waitFor(() => !!host.querySelector('[aria-label="Unsaved changes"]'), 'deferred file confirmation');
    expect(host.querySelector('[aria-label="Unsaved changes"]')!.contains(document.activeElement)).toBe(true);
  }, 30_000);

  it('r2 a plain link with motors protects edits before starting its held motor resolution', async () => {
    localStorage.setItem(SESSION_KEY, raw);
    const enter = await prepareDoor('share', true);
    let decode!: () => void;
    let motors!: () => void;
    const gate = new Promise<void>(resolve => { motors = resolve; });
    vi.mocked(decodeShareFragment).mockImplementationOnce(() => new Promise(resolve => { decode = () => resolve(enter.xml); }));
    const real = importApply.resolveImportMotors;
    const resolve = vi.spyOn(importApply, 'resolveImportMotors').mockImplementation(async (...args) => {
      await gate;
      return real(...args);
    });
    const cleanup = () => { decode?.(); motors(); };
    pendingReads.add(cleanup);
    const host = await mountApp();
    await act(async () => { button(question(host)!, 'Continue').click(); });
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited motor-link starter');
    await act(async () => { button(host, '✕ New').click(); });
    await act(async () => { decode(); });
    await waitFor(() => pageActivity.importsInProgress() === 0, 'plain link ready behind New');
    expect(resolve).not.toHaveBeenCalled();
    expect(shownName(host)).toBe('Edited motor-link starter');
    await act(async () => { button(host.querySelector('[aria-label="Start a new design"]')!, 'Cancel').click(); });
    await waitFor(() => !!host.querySelector('[aria-label="Open design from link"]'), 'protected motor link offer');
    await act(async () => { button(host.querySelector('[aria-label="Open design from link"]')!, 'Open “Replacement design”').click(); });
    expect(resolve).toHaveBeenCalledOnce();
    flush();
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    expect(shownName(host)).toBe('Edited motor-link starter');
    await act(async () => { motors(); });
    pendingReads.delete(cleanup);
    await waitFor(() => shownName(host) === 'Replacement design', 'motor link applies after permission and lookup');
    flush();
    expect(storedSession()!.tree.name).toBe('Replacement design');
  }, 30_000);

  it.each([false, true].flatMap(paused => ['New', 'file'].flatMap(newer => (paused ? ['Cancel', 'Continue'] : ['Continue'])
    .map(answer => ({ paused, newer, answer })))))(
    'AS3 r3 $newer $answer settles a waiting link offer (paused: $paused)', async ({ paused, newer, answer }) => {
      const { host, release, treeName } = await acceptedSlowOpen('share', paused);
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited starter');
      if (newer === 'New') await act(async () => { button(host, '✕ New').click(); });
      else await pick(host, new File([exportOrk({ name: 'Newer design', tree: { ...defaultTree(), name: 'Newer design' } })], 'Newer.ork'));
      await act(async () => { release(); });
      await waitFor(() => pageActivity.importsInProgress() === 0, 'offered link ready');
      expect(host.querySelector('[aria-label="Open design from link"]')).toBeNull();
      const ordinary = host.querySelector(newer === 'New' ? '[aria-label="Start a new design"]' : '[aria-label="Unsaved changes"]')!;
      await act(async () => { button(ordinary, newer === 'New' ? 'Discard & start new' : 'Open without saving').click(); });
      if (paused) {
        expect(question(host)).not.toBeNull();
        await act(async () => { button(question(host)!, answer).click(); });
      }
      if (answer === 'Cancel') {
        await waitFor(() => !!host.querySelector('[aria-label="Open design from link"]'), 'older offer survives Cancel');
        await act(async () => { button(host.querySelector('[aria-label="Open design from link"]')!, `Open “${treeName}”`).click(); });
      }
      await waitFor(() => shownName(host) === (answer === 'Cancel' ? treeName : newer === 'New' ? 'New Rocket' : 'Newer design'), 'winning action applies');
      expect(host.querySelector('[aria-label="Open design from link"]')).toBeNull();
      expect(question(host)).toBeNull();
      const notice = host.querySelector('.notice-bar')?.textContent ?? '';
      if (answer === 'Cancel') expect(notice).not.toContain('The link was not opened.');
      else expect(notice).toContain('The link was not opened.');
      flush();
      expect(storedSession()!.tree.name).toBe(shownName(host));
    }, 30_000);

  it('AS3 row 3a cancels a pending save-then-open continuation when its design is replaced', async () => {
    const { host, release, treeName } = await acceptedSlowOpen('picker');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited starter');
    const second = new File([exportOrk({ name: 'Second design', tree: { ...defaultTree(), name: 'Second design' } })], 'Second.ork');
    await pick(host, second);
    let finishSave!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
    await act(async () => { button(host.querySelector('[aria-label="Unsaved changes"]')!, 'Save .ork, then open').click(); });
    await waitFor(() => !!finishSave, 'save picker stays open');
    await act(async () => { release(); });
    await answerLateOpen(host, 'Continue opening');
    await waitFor(() => shownName(host) === treeName, 'earlier accepted design applies');
    expect(host.textContent).not.toContain('Autosave is paused');
    await act(async () => { finishSave({ kind: 'downloaded', name: 'Starter.ork' }); });
    await waitFor(() => pageActivity.importsInProgress() === 0, 'save continuation settled');
    expect(question(host)).toBeNull();
    expect(host.querySelector('[aria-label="Unsaved changes"]')).toBeNull();
    expect(shownName(host)).toBe(treeName);
    expect(host.textContent).toContain('“Second.ork” was not opened because');
    flush();
    expect(storedSession()!.tree.name).toBe(treeName);
  }, 30_000);

  it.each(['file + link', 'file + New', 'New + link'].flatMap(combination => [false, true].map(slow => ({ combination, slow }))))(
    'r4 retires queued door questions when another design wins: $combination (slow: $slow)', async ({ combination, slow }) => {
      const { host, release, treeName } = await acceptedSlowOpen('share', false);
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited starter');
      if (combination === 'file + New') await act(async () => { button(host, '✕ New').click(); });
      else {
        await act(async () => { release(); });
        await waitFor(() => !!host.querySelector('[aria-label="Open design from link"]'), 'link offer');
      }
      const second = new File(['must not be read'], 'Second.ork');
      const read = vi.spyOn(second, 'arrayBuffer');
      if (combination === 'New + link') await act(async () => { button(host, '✕ New').click(); });
      else await pick(host, second);
      let finishMotors!: () => void;
      if (slow && combination !== 'file + New') {
        const real = importApply.resolveImportMotors;
        vi.spyOn(importApply, 'resolveImportMotors').mockImplementationOnce(async (...args) => {
          await new Promise<void>(resolve => { finishMotors = resolve; });
          return real(...args);
        });
      }
      if (combination === 'file + New') {
        await act(async () => { release(); });
        await waitFor(() => pageActivity.importsInProgress() === 0, 'held link offer ready');
        await act(async () => { button(host.querySelector('[aria-label="Start a new design"]')!, 'Discard & start new').click(); });
      } else await act(async () => { button(host.querySelector('[aria-label="Open design from link"]')!, `Open “${treeName}”`).click(); });
      if (slow && combination !== 'file + New') {
        await waitFor(() => !!finishMotors, 'link motor resolution held');
        await act(async () => { finishMotors(); });
      }
      await waitFor(() => shownName(host) === (combination === 'file + New' ? 'New Rocket' : treeName), 'winning design applied');
      expect(host.querySelector('[aria-label="Unsaved changes"]')).toBeNull();
      expect(host.querySelector('[aria-label="Start a new design"]')).toBeNull();
      expect(host.querySelector('[aria-label="Open design from link"]')).toBeNull();
      expect(read).not.toHaveBeenCalled();
      const notice = host.querySelector('.notice-bar')?.textContent;
      expect(notice).toContain(combination === 'New + link' ? 'A new design was not started because' : '“Second.ork” was not opened because');
      expect(notice).toContain(combination === 'file + New' ? 'a new design started first' : 'the design from the link opened first');
      if (combination === 'file + New') expect(notice).toContain('The link was not opened.');
    }, 30_000);

  it.each(['share', 'motor link'].flatMap(door => ['Examples', 'Recent'].map(chooser => ({ door: door as 'share' | 'motor link', chooser }))))(
    'r4 reports a held $door offer discarded by a healthy $chooser pick', async ({ door, chooser }) => {
      const { host, release } = await acceptedSlowOpen(door, false);
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited starter');
      const file = new File([exportOrk({ name: 'Chosen design', tree: { ...defaultTree(), name: 'Chosen design' } })], 'Chosen.ork');
      vi.mocked(examples.loadExampleFile).mockResolvedValue(file);
      vi.mocked(recentDesigns.listRecentDesigns).mockResolvedValue([{ name: file.name, openedAt: 1, size: file.size }]);
      vi.mocked(recentDesigns.recentDesignFile).mockResolvedValue(file);
      await act(async () => { button(host, chooser === 'Recent' ? 'Recent…' : 'Examples').click(); });
      await waitFor(() => !!host.querySelector(chooser === 'Recent' ? '.recent-design-list button' : '.example-design-list button'), 'chooser loaded');
      await act(async () => { release(); });
      await waitFor(() => pageActivity.importsInProgress() === 0, 'held offer ready');
      await act(async () => { host.querySelector<HTMLButtonElement>(chooser === 'Recent' ? '.recent-design-list button' : '.example-design-list button')!.click(); });
      await waitFor(() => !!host.querySelector('[aria-label="Unsaved changes"]'), 'chosen file save question');
      await act(async () => { button(host.querySelector('[aria-label="Unsaved changes"]')!, 'Open without saving').click(); });
      await waitFor(() => shownName(host) === 'Chosen design', 'chosen file applies');
      expect(host.querySelector('[aria-label="Open design from link"]')).toBeNull();
      expect(host.querySelector('.notice-bar')?.textContent).toContain('The link was not opened.');
      expect(question(host)).toBeNull();
    }, 30_000);

  it.each(['file', 'New'] as const)('r4 retires a queued %s behind Scale when an accepted file applies', async queued => {
    const { host, release, treeName } = await acceptedSlowOpen('picker', false);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited starter');
    await act(async () => { button(host, 'Scale').click(); });
    const scale = host.querySelector('[aria-label="Scale rocket"]')!;
    expect(scale).not.toBeNull();
    if (queued === 'file') await pick(host, new File(['must not be read'], 'Queued.ork'));
    else await act(async () => { button(host, '✕ New').click(); });
    await act(async () => { release(); });
    await waitFor(() => pageActivity.importsInProgress() > 0, 'accepted file stays pending');
    expect(host.querySelector('[aria-label="Replace the current design"]')).toBeNull();
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await answerLateOpen(host, 'Continue opening');
    await waitFor(() => shownName(host) === treeName, 'accepted file applies');
    expect(scale.isConnected).toBe(false);
    expect(host.querySelector('[aria-label="Unsaved changes"]')).toBeNull();
    expect(host.querySelector('[aria-label="Start a new design"]')).toBeNull();
    expect(host.querySelector('.notice-bar')?.textContent).toContain(queued === 'file'
      ? '“Queued.ork” was not opened because “Older.ork” opened first.'
      : 'A new design was not started because “Older.ork” opened first.');
  }, 30_000);

  it.each([null, 'x', [], 7, {}, { components: 'x' }, { components: [null, 7] }].map(tree => [tree]))('offers the original JSON download for an unreadable tree %j', async tree => {
    const original = JSON.stringify({ tree, mountMotors: [{ old: 'motor' }], savedConfigs: [{ old: 'config' }],
      launch: { windAverage: 17 } });
    localStorage.setItem(SESSION_KEY, original);
    const host = await mountApp();
    expect(host.querySelector('.autosave-paused-alert')?.textContent).toContain('The autosave stored in this browser could not be read.');
    await act(async () => { button(host, 'Download the autosaved design (JSON)').click(); });
    expect(vi.mocked(saveFile).mock.calls.at(-1)![0]).toBe(original);
    expect(host.textContent).toContain('This is a recovery JSON file. Browser-only warning acknowledgements may be omitted.');
    flush();
    expect(localStorage.getItem(SESSION_KEY)).toBe(original);
  }, 30_000);

  it('also asks before replacing malformed JSON bytes', async () => {
    localStorage.setItem(SESSION_KEY, '{broken');
    const host = await mountApp();
    await act(async () => { button(host, '✕ New').click(); });
    expect(question(host)).not.toBeNull();
    await act(async () => { button(question(host)!, 'Cancel').click(); });
    flush();
    expect(localStorage.getItem(SESSION_KEY)).toBe('{broken');
  }, 30_000);

  async function prepareDoor(door: typeof doors[number], sideEffects = false) {
    const tree = { ...defaultTree(), name: 'Replacement design' };
    const xml = sideEffects ? sideEffectXml(tree.name) : exportOrk({ name: tree.name, tree });
    const file = new File([xml], 'Replacement.ork');
    vi.spyOn(examples, 'loadExampleFile').mockResolvedValue(file);
    vi.mocked(recentDesigns.listRecentDesigns).mockResolvedValue([{ name: file.name, openedAt: 1, size: file.size }]);
    vi.mocked(recentDesigns.recentDesignFile).mockResolvedValue(file);
    if (door === 'share' || door === 'motor link') {
      // main.tsx starts this check in a real page; this harness mounts App alone.
      vi.spyOn(catalogueAutoCheck, 'catalogueCheckSettled').mockResolvedValue();
      const motor = door === 'motor link' ? (await Promise.all(MOTOR_DB
        .filter(motor => motor.diameter === 18 && motor.delays?.split(',').includes('5')
          && /^[0-9a-f]{24}$/.test(motor.motorId))
        .map(async motor => await bundleHasCurve(motor.motorId) ? motor : null))).find(motor => motor !== null)! : null;
      const suffix = door === 'motor link'
        ? `&motor=${motor!.motorId}&delay=5` : '';
      window.location.hash = await encodeShareFragment(xml) + suffix;
    }
    const enter = async (host: HTMLElement, expectedDirty?: boolean) => {
      if (door === 'New') await act(async () => { button(host, '✕ New').click(); });
      else if (door === 'picker') await pick(host, file);
      else if (door === 'Examples') {
        await act(async () => { button(host, 'Examples').click(); });
        await waitFor(() => !!host.querySelector('.example-design-list button'), 'examples');
        await act(async () => { host.querySelector<HTMLButtonElement>('.example-design-list button')!.click(); });
      } else if (door === 'Recent') {
        await act(async () => { button(host, 'Recent…').click(); });
        await waitFor(() => !!host.querySelector('.recent-design-list button'), 'recent');
        await act(async () => { button(host, file.name).click(); });
      } else {
        await waitFor(() => question(host) !== null || !!host.querySelector('[aria-label="Open design from link"]') || shownName(host) === tree.name,
          'link decoded');
        const offer = host.querySelector('[aria-label="Open design from link"]');
        if (expectedDirty !== undefined) expect(offer !== null).toBe(expectedDirty);
        if (offer) await act(async () => { button(offer, `Open “${tree.name}”`).click(); });
      }
      if (expectedDirty !== undefined && door !== 'share' && door !== 'motor link') {
        const ordinary = host.querySelector(door === 'New'
          ? '[aria-label="Start a new design"]' : '[aria-label="Unsaved changes"]');
        expect(ordinary !== null).toBe(expectedDirty);
        if (ordinary) await act(async () => {
          button(ordinary, door === 'New' ? 'Discard & start new' : 'Open without saving').click();
        });
      }
    };
    return Object.assign(enter, { file, xml });
  }

  it.each([false, true].flatMap(paused => ['Recent', 'Examples'].map(door => ({ paused, door }))))(
    'AS3 row 1 keeps $door read failures inside the chooser (paused: $paused)', async ({ paused, door }) => {
      if (paused) localStorage.setItem(SESSION_KEY, raw);
      else {
        const state = { tree: defaultTree(), mountMotors: {}, launch: DEFAULT_CONDITIONS,
          measured: { massKg: null, cgM: null }, savedConfigs: [], activeConfigId: null };
        localStorage.setItem(SESSION_KEY, JSON.stringify({ ...state, appVersion: APP_VERSION,
          savedMark: designFingerprint(state), configLayers: 1, savedAt: Date.now() }));
      }
      const enter = await prepareDoor(door as 'Recent' | 'Examples');
      if (door === 'Recent') vi.mocked(recentDesigns.recentDesignFile).mockResolvedValueOnce(null);
      else vi.mocked(examples.loadExampleFile).mockRejectedValueOnce(new Error('Example download failed'));
      const host = await mountApp();
      await enter(host);
      const chooser = host.querySelector(`[aria-label="${door === 'Recent' ? 'Recent designs' : 'Example designs'}"]`);
      expect(chooser).not.toBeNull();
      expect(chooser!.textContent).toContain(door === 'Recent' ? 'no longer in Recent' : 'Example download failed');
      expect(question(host)).toBeNull();
      if (paused) { flush(); expect(localStorage.getItem(SESSION_KEY)).toBe(raw); }
      await act(async () => { chooser!.querySelector<HTMLButtonElement>(door === 'Recent'
        ? '.recent-design-list button' : '.example-design-list button')!.click(); });
      if (paused) {
        await waitFor(() => question(host) !== null, 'readable selection asks before applying');
        expect(shownName(host)).not.toBe('Replacement design');
        await act(async () => { button(question(host)!, 'Continue').click(); });
      }
      await waitFor(() => shownName(host) === 'Replacement design', 'retry opens readable selection');
    }, 30_000);

  it('AS3 row 2 clears only the successfully reopened file target', async () => {
    const { host, release, treeName } = await acceptedSlowOpen('picker');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Dirty starter');
    await act(async () => { button(host, 'Scale').click(); });
    await pick(host, new File(['unread'], 'Retry.ork'));
    await act(async () => { release(); });
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await answerLateOpen(host, 'Continue opening');
    await waitFor(() => shownName(host) === treeName, 'older design replaces starter');
    expect(host.textContent).toContain('“Retry.ork” was not opened because');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    const file = (name: string) => new File([exportOrk({ name, tree: { ...defaultTree(), name } })], name);
    await pick(host, file('Other.ork'));
    await waitFor(() => shownName(host) === 'Other.ork', 'unrelated design opens');
    expect(host.textContent).toContain('“Retry.ork” was not opened because');
    await pick(host, file('Retry.ork'));
    await waitFor(() => shownName(host) === 'Retry.ork', 'same target opens');
    expect(host.textContent).not.toContain('“Retry.ork” was not opened because');
  }, 30_000);

  it('AS3 r3 reports a declined startup link through the warning file note', async () => {
    const realNotices = noticeBar.NoticeBar;
    let notices!: noticeBar.Notice[];
    vi.spyOn(noticeBar, 'NoticeBar').mockImplementation(props => { notices = props.notices; return realNotices(props); });
    localStorage.setItem(SESSION_KEY, raw);
    const enterLink = await prepareDoor('share');
    const host = await mountApp();
    await enterLink(host);
    await waitFor(() => question(host) !== null, 'link consent');
    await act(async () => { button(question(host)!, 'Cancel').click(); });
    await waitFor(() => pageActivity.importsInProgress() === 0, 'declined link');
    expect(host.querySelector('.notice-bar')?.textContent).toContain('The link was not opened.');
    expect(notices.find(n => n.id === 'file-note')).toMatchObject({
      severity: 'warn',
      text: 'The link was not opened. To open it, download the autosaved design if you want it, then open the link again.',
    });
    expect(notices.some(n => n.id.startsWith('cancelled-design-action-'))).toBe(false);
    await saveAs(host, 'Save .ork');
    await waitFor(() => host.querySelector('.notice-bar')?.textContent?.includes('Saved') ?? false, 'save receipt replaces file note');
    expect(host.querySelector('.notice-bar')?.textContent ?? '').not.toContain('The link was not opened.');
  }, 30_000);

  it('AS3 r2 keeps cancellation identities and individual dismissals stable', async () => {
    const realConfirms = designConfirms.DesignConfirms;
    const realNotices = noticeBar.NoticeBar;
    let doors!: Parameters<typeof realConfirms>[0];
    let notices!: noticeBar.Notice[];
    vi.spyOn(designConfirms, 'DesignConfirms').mockImplementation(props => { doors = props; return realConfirms(props); });
    vi.spyOn(noticeBar, 'NoticeBar').mockImplementation(props => { notices = props.notices; return realNotices(props); });
    localStorage.setItem(SESSION_KEY, raw);
    const host = await mountApp();
    const first = new File(['unread'], 'First.ork');
    await pick(host, first);
    expect(question(host)).not.toBeNull();
    // Exercise the guarded callback itself; the picker normally refuses even earlier.
    await act(async () => { await doors.prepareOpenOrk(new File(['unread'], 'Second.ork'))(); });
    await act(async () => { await doors.prepareOpenOrk(new File(['unread'], 'Third.ork'))(); });
    await act(async () => { await doors.prepareOpenOrk(new File(['unread'], 'Third.ork'))(); });
    const entries = notices.filter(n => n.text.includes('was not opened. Answer'));
    expect(entries).toHaveLength(3);
    expect(new Set(entries.map(n => n.id)).size).toBe(3);
    const survivor = entries[1]!;
    await act(async () => { host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="true"]')!.click(); });
    const announcer = host.querySelector('.notice-announce[role="alert"]')!;
    expect(announcer.textContent).toContain('Third.ork');
    const alert = announcer.innerHTML;
    await act(async () => { entries[0]!.onDismiss!(); });
    expect(notices.find(n => n.id === survivor.id)?.text).toBe(survivor.text);
    expect(notices.some(n => n.id === entries[0]!.id)).toBe(false);
    expect(host.querySelector('.notice-toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect(announcer.innerHTML).toBe(alert);
    await act(async () => { button(question(host)!, 'Cancel').click(); });
    const file = (name: string) => new File([exportOrk({ name, tree: { ...defaultTree(), name } })], name);
    await pick(host, file('Other.ork'));
    await act(async () => { button(question(host)!, 'Continue').click(); });
    await waitFor(() => shownName(host) === 'Other.ork', 'unrelated file opens');
    expect(notices.find(n => n.id === survivor.id)?.text).toBe(survivor.text);
    await pick(host, file('Third.ork'));
    await waitFor(() => shownName(host) === 'Third.ork', 'matching refusal target opens');
    expect(notices.some(n => n.id === survivor.id)).toBe(false);
  }, 30_000);

  it('AS3 r3 keeps an unconfirmed link apply in the cancellation channel until dismissed', async () => {
    const real = designConfirms.DesignConfirms;
    let doors!: Parameters<typeof real>[0];
    vi.spyOn(designConfirms, 'DesignConfirms').mockImplementation(props => { doors = props; return real(props); });
    localStorage.setItem(SESSION_KEY, raw);
    const host = await mountApp();
    const imported = importOrk(exportOrk({ name: 'Unconfirmed', tree: { ...defaultTree(), name: 'Unconfirmed' } }));
    await act(async () => { await doors.applyImported(imported); });
    expect(host.querySelector('.notice-bar')?.textContent).toContain('The link was not opened because');
    await saveAs(host, 'Save .ork');
    await waitFor(() => host.querySelector('.notice-bar')?.textContent?.includes('Saved') ?? false, 'save receipt replaces file note');
    expect(host.querySelector('.notice-bar')?.textContent).toContain('The link was not opened because');
    expect(shownName(host)).not.toBe('Unconfirmed');
    await act(async () => { button(host, '✕ New').click(); });
    await act(async () => { button(question(host)!, 'Continue').click(); });
    await waitFor(() => shownName(host) === 'New Rocket', 'New replaces starter');
    expect(host.querySelector('.notice-bar')?.textContent).toContain('The link was not opened because');
    const item = [...host.querySelectorAll('.notice-item')].find(n => n.textContent?.includes('The link was not opened because'))!;
    await act(async () => { item.querySelector<HTMLButtonElement>('[aria-label^="Dismiss:"]')!.click(); });
    expect(host.querySelector('.notice-bar')?.textContent ?? '').not.toContain('The link was not opened because');
  }, 30_000);

  it('AS3 r2 keeps an unconfirmed file apply targeted across an unrelated replacement', async () => {
    const real = importApply.openShareLink;
    let releaseConsent!: Parameters<typeof real>[1]['onError'];
    vi.spyOn(importApply, 'openShareLink').mockImplementation((hash, deps) => {
      releaseConsent = deps.onError;
      return real(hash, deps);
    });
    localStorage.setItem(SESSION_KEY, raw);
    const enterLink = await prepareDoor('share');
    let rejectLink!: (error: Error) => void;
    vi.mocked(decodeShareFragment).mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectLink = reject; }));
    const host = await mountApp();
    await enterLink(host);
    await waitFor(() => question(host) !== null, 'link consent');
    await act(async () => { button(question(host)!, 'Continue').click(); });
    await waitFor(() => !!rejectLink, 'held link decode');
    const file = (name: string) => new File([exportOrk({ name, tree: { ...defaultTree(), name } })], name);
    const held = heldFile(exportOrk({ name: 'Unconfirmed', tree: { ...defaultTree(), name: 'Unconfirmed' } }), 'Retry.ork');
    pendingReads.add(held.release);
    await pick(host, held.file);
    await act(async () => { button(question(host)!, 'Continue').click(); });
    // Exercise the defensive missing-consent file branch through its real
    // callbacks. The normal sequencer blocks stale errors; invoke the captured
    // failure sink directly to release consent without superseding the read.
    await act(async () => { releaseConsent(new Error('test consent release')); rejectLink(new Error('finish held decode')); });
    await act(async () => { held.release(); });
    pendingReads.delete(held.release);
    await waitFor(() => pageActivity.importsInProgress() === 0, 'both reads finish');
    const warning = '“Retry.ork” was not opened because its autosave replacement was not confirmed.';
    expect(host.querySelector('.notice-bar')?.textContent).toContain(warning);
    await saveAs(host, 'Save .ork');
    await waitFor(() => host.querySelector('.notice-bar')?.textContent?.includes('Saved') ?? false, 'save receipt replaces file note');
    expect(host.querySelector('.notice-bar')?.textContent).toContain(warning);
    await pick(host, file('Other.ork'));
    await act(async () => { button(question(host)!, 'Continue').click(); });
    await waitFor(() => shownName(host) === 'Other.ork', 'unrelated replacement');
    expect(host.querySelector('.notice-bar')?.textContent).toContain(warning);
    await pick(host, file('Retry.ork'));
    await waitFor(() => shownName(host) === 'Retry.ork', 'matching replacement');
    expect(host.querySelector('.notice-bar')?.textContent).not.toContain(warning);
  }, 30_000);

  it.each([false, true])('AS3 row 3a retires the visible unsaved question (paused: %s)', async paused => {
    const { host, release, treeName } = await acceptedSlowOpen('picker', paused);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Dirty starter');
    const next = new File(['must not be read'], 'Next.ork');
    const read = vi.spyOn(next, 'arrayBuffer');
    await pick(host, next);
    expect(host.querySelector('[aria-label="Unsaved changes"]')).not.toBeNull();
    await act(async () => { release(); });
    await answerLateOpen(host, 'Continue opening');
    await waitFor(() => shownName(host) === treeName, 'older design replaces starter');
    expect(host.querySelector('[aria-label="Unsaved changes"]')).toBeNull();
    expect(host.textContent).toContain('“Next.ork” was not opened because “Older.ork” opened first.');
    expect(read).not.toHaveBeenCalled();
  }, 30_000);

  it.each(['motor', 'shroud'].flatMap(followup => ['parse failure', 'size refusal', 'success', 'New'].map(outcome => ({ followup, outcome }))))(
    'AS3 r2 preserves the current $followup question until replacement ($outcome)', async ({ followup, outcome }) => {
    const identities = vi.spyOn(openMotorChoices, 'collectOpenMotorIdentities');
    const applied = vi.spyOn(importApply, 'applyImportPlan');
    const { host, release } = await acceptedSlowOpen('picker', false);
    // Keep a dialog that belongs to the browser open across both replacements.
    // Scale now closes when the design it belongs to is replaced.
    await act(async () => { button(host, 'Preferences').click(); });
    const name = 'Follow-up design';
    const shroudTree = { name, components: [{ type: 'stage', children: [{ type: 'bodytube',
      length: 0.3, outerRadius: 0.02, thickness: 0.001, children: [{ type: 'freeformfinset',
        name: 'Camera Shroud', finCount: 1, thickness: 0.025, crossSection: 'rounded', overrideMass: 0.05,
        points: [[0, 0], [0, 0.02], [0.08, 0.02], [0.08, 0]] }] }] }] } as FlightTree;
    let xml = exportOrk({ name, tree: shroudTree });
    if (followup === 'motor') {
      const db = (await Promise.all(MOTOR_DB.filter(m => m.diameter === 18 && m.delays?.split(',').some(d => /^\d+$/.test(d)))
        .map(async m => await bundleHasCurve(m.motorId) ? m : null))).find(m => m !== null)!;
      const delay = Number(db.delays!.split(',').find(d => /^\d+$/.test(d))!);
      const motor = (await loadCatalogueMotor(db.manufacturerAbbrev, db.designation, delay))!;
      const tree = { ...defaultTree(), name };
      xml = exportOrk({ name, tree, motors: { [motorMounts(tree)[0]!.id!]: {
        manufacturer: 'AS3 missing maker', designation: db.designation, delay,
        diameter: motor.spec.diameter, length: motor.spec.length,
      } } });
    }
    const motorFile = new File([xml], 'Followup.ork');
    await act(async () => { release(); });
    await waitFor(() => pageActivity.importsInProgress() === 0, 'first open completes');
    await pick(host, motorFile);
    await waitFor(() => shownName(host) === name, 'design applies behind Preferences');
    if (followup === 'motor') expect(identities.mock.results.at(-1)!.value.length).toBeGreaterThan(0);
    else expect(applied.mock.calls.at(-1)![0].shrouds.length).toBeGreaterThan(0);
    const label = followup === 'motor' ? 'Choose motors for this file' : 'Convert camera shrouds';
    expect(host.querySelector(`[aria-label="${label}"]`)).toBeNull();
    if (outcome === 'New') {
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited follow-up design');
      await act(async () => { button(host, '✕ New').click(); });
      await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      await act(async () => { button(host.querySelector('[aria-label="Start a new design"]')!, 'Discard & start new').click(); });
      await waitFor(() => shownName(host) === 'New Rocket', 'New replaces follow-up design');
      expect(host.querySelector(`[aria-label="${label}"]`)).toBeNull();
      return;
    }
    const next = heldFile(outcome === 'parse failure' ? 'corrupt file'
      : exportOrk({ name: 'Newer design', tree: { ...defaultTree(), name: 'Newer design' } }), 'Newer.ork');
    if (outcome === 'size refusal') Object.defineProperty(next.file, 'size', { value: 1_000_000_000 });
    pendingReads.add(next.release);
    await pick(host, next.file);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    // Starting a read has not replaced the design that earned this question.
    expect(host.querySelector(`[aria-label="${label}"]`)).not.toBeNull();
    await act(async () => { next.release(); });
    pendingReads.delete(next.release);
    await waitFor(() => pageActivity.importsInProgress() === 0, 'newer open finishes');
    if (outcome === 'success') {
      expect(shownName(host)).toBe('Newer design');
      expect(host.querySelector(`[aria-label="${label}"]`)).toBeNull();
    } else {
      expect(shownName(host)).toBe(name);
      const prompt = host.querySelector(`[aria-label="${label}"]`)!;
      expect(prompt).not.toBeNull();
      await act(async () => { button(prompt, followup === 'motor' ? 'Apply' : 'Convert to camera shroud').click(); });
      await waitFor(() => !host.querySelector(`[aria-label="${label}"]`), 'current design can answer after failed open');
    }
  }, 30_000);

  it.each(doors.filter(door => door !== 'Recent' && door !== 'Examples'))('AS2 %s asks at the door before its first read or New plan', async door => {
    localStorage.setItem(SESSION_KEY, raw);
    const enter = await prepareDoor(door);
    let release = () => {};
    let firstWork;
    if (door === 'New') firstWork = vi.spyOn(importApply, 'planNewDesign');
    else if (door === 'share' || door === 'motor link') {
      firstWork = vi.mocked(decodeShareFragment).mockClear().mockImplementationOnce(() => new Promise<string>(resolve => {
        release = () => resolve(enter.xml);
      }));
    } else {
      const bytes = await enter.file.arrayBuffer();
      firstWork = vi.fn(() => new Promise<ArrayBuffer>(resolve => { release = () => resolve(bytes); }));
      Object.defineProperty(enter.file, 'arrayBuffer', { value: firstWork });
    }
    const apply = vi.spyOn(importApply, 'applyImportPlan');
    const host = await mountApp();
    await enter(host);
    expect(question(host)).not.toBeNull();
    expect(firstWork).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
    flush();
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    await act(async () => { button(question(host)!, 'Continue').click(); });
    expect(firstWork).toHaveBeenCalledOnce();
    if (door !== 'New') {
      expect(apply).not.toHaveBeenCalled();
      flush();
      expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
      await act(async () => { release(); });
    }
    await waitFor(() => !host.querySelector('.autosave-paused-alert')?.textContent, 'consented design applies');
    expect(shownName(host)).toBe(door === 'New' ? 'New Rocket' : 'Replacement design');
    if (door !== 'New') expect(apply).toHaveBeenCalledOnce();
    flush();
    expect(storedSession()!.tree.name).toBe(door === 'New' ? 'New Rocket' : 'Replacement design');
  }, 30_000);

  it.each(doors)('AS2 healthy %s starts its existing work synchronously at the door', async door => {
    const state = { tree: defaultTree(), mountMotors: {}, launch: DEFAULT_CONDITIONS,
      measured: { massKg: null, cgM: null }, savedConfigs: [], activeConfigId: null };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...state, appVersion: APP_VERSION,
      savedMark: designFingerprint(state), configLayers: 1, savedAt: Date.now() }));
    const enter = await prepareDoor(door);
    if (door === 'share' || door === 'motor link') {
      vi.mocked(decodeShareFragment).mockClear();
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      mounted.push({ root, host });
      act(() => {
        root.render(<PrefsProvider><App /></PrefsProvider>);
        // Effects flush at the end of act, before it returns to the caller.
      });
      expect(decodeShareFragment).toHaveBeenCalledOnce();
      expect(question(host)).toBeNull();
      await waitFor(() => shownName(host) === 'Replacement design', 'healthy link applies');
      return;
    }
    const firstWork = door === 'New' ? vi.spyOn(importApply, 'planNewDesign')
      : door === 'picker' ? vi.spyOn(enter.file, 'arrayBuffer')
      : door === 'Examples' ? vi.mocked(examples.loadExampleFile) : vi.mocked(recentDesigns.recentDesignFile);
    const host = await mountApp();
    let trigger: () => void;
    if (door === 'New') trigger = () => button(host, '✕ New').click();
    else if (door === 'picker') trigger = () => {
      const picker = input(host, 'Open a design file');
      Object.defineProperty(picker, 'files', { configurable: true, value: [enter.file] });
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    };
    else {
      await act(async () => { button(host, door === 'Examples' ? 'Examples' : 'Recent…').click(); });
      const selector = door === 'Examples' ? '.example-design-list button' : '.recent-design-list button';
      await waitFor(() => !!host.querySelector(selector), 'healthy chooser');
      trigger = () => host.querySelector<HTMLButtonElement>(selector)!.click();
    }
    act(() => {
      trigger();
      expect(firstWork).toHaveBeenCalledOnce();
    });
    expect(question(host)).toBeNull();
    await waitFor(() => shownName(host) === (door === 'New' ? 'New Rocket' : 'Replacement design'), 'healthy door applies');
  }, 30_000);

  it('AS2 refuses an apply without that open’s consent, with a notice and no late question', async () => {
    localStorage.setItem(SESSION_KEY, raw);
    await prepareDoor('share');
    const imported = importOrk(sideEffectXml('Replacement with stored flight'));
    expect(imported.storedSimulations).toHaveLength(1);
    expect(Object.keys(imported.motors)).toHaveLength(1);
    let beforeFileName: string | undefined;
    vi.spyOn(importApply, 'openShareLink').mockImplementation(async (_hash, deps) => {
      beforeFileName = document.querySelector('.design-file-name')?.textContent ?? undefined;
      await deps.apply(imported, deps.openSeq.begin());
    });
    const apply = vi.spyOn(importApply, 'applyImportPlan');
    // Capture before the mocked unconsented apply, which runs during mount.
    const record = vi.spyOn(sessionDebugLog, 'record');
    const runs = localStorage.getItem(RUNS_KEY);
    const host = await mountApp();
    expect(question(host)).toBeNull();
    expect(apply).not.toHaveBeenCalled();
    expect(host.textContent).toContain('The link was not opened');
    expectNoImport(host, { fileName: beforeFileName, receipts: [], runs, record });
    expect(host.querySelector('.design-file-name')?.textContent).not.toContain('Replacement');
    flush();
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
  }, 30_000);

  it('AS2 keeps the link’s door question through StrictMode effect replay', async () => {
    localStorage.setItem(SESSION_KEY, raw);
    await prepareDoor('share');
    vi.mocked(decodeShareFragment).mockClear();
    const host = await mountApp(true);
    expect(question(host)).not.toBeNull();
    expect(decodeShareFragment).not.toHaveBeenCalled();
    await act(async () => { button(question(host)!, 'Continue').click(); });
    await waitFor(() => shownName(host) === 'Replacement design', 'StrictMode link');
    expect(decodeShareFragment).toHaveBeenCalledOnce();
    flush();
    expect(storedSession()!.tree.name).toBe('Replacement design');
  }, 30_000);

  it('AS2 unmount cancels a door question before any file read', async () => {
    localStorage.setItem(SESSION_KEY, raw);
    const enter = await prepareDoor('picker');
    const read = vi.spyOn(enter.file, 'arrayBuffer');
    const host = await mountApp();
    await enter(host);
    expect(question(host)).not.toBeNull();
    await unmountAll();
    expect(read).not.toHaveBeenCalled();
    expect(pageActivity.importsInProgress()).toBe(0);
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
  }, 30_000);

  it.each(doors)('%s asks before replacing unreadable bytes; Cancel keeps them and opening again asks again', async door => {
    localStorage.setItem(SESSION_KEY, raw);
    const enter = await prepareDoor(door, true);
    const host = await mountApp();
    const record = vi.spyOn(sessionDebugLog, 'record');
    const before = refusalCheckpoint(host);
    expect(host.querySelector('.autosave-paused-alert')?.textContent).toContain('could not be read');
    await enter(host, door === 'share' || door === 'motor link' ? false : undefined);
    await waitFor(() => question(host) !== null, 'preserved autosave question');
    expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
    flush();
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    expect(question(host)!.textContent).toContain('cannot be recovered afterwards');
    expect(question(host)!.textContent).toContain('The autosave stored in this browser could not be read');
    expect(question(host)!.textContent).toContain(door === 'New' ? 'starts a new design'
      : door === 'share' || door === 'motor link' ? 'opens the design from the link'
      : 'opens “Replacement.ork”');
    await act(async () => { button(question(host)!, 'Download the autosaved design (JSON)').click(); });
    expect(vi.mocked(saveFile).mock.calls.at(-1)![0]).toBe(raw);
    expect(question(host)).not.toBeNull();
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    if (door === 'share' || door === 'motor link') {
      const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="true"]');
      if (toggle) await act(async () => { toggle.click(); });
      expect(host.querySelector('.notice-toggle')?.getAttribute('aria-expanded')).toBe('false');
    }
    await act(async () => { button(question(host)!, 'Cancel').click(); });
    flush();
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    expect(host.textContent).toContain('Autosave is paused');
    expect(question(host)).toBeNull();
    expect(sessionUnreadable()).toBe(true);
    expectNoImport(host, before);
    if (door === 'picker' || door === 'Examples' || door === 'Recent') {
      expect(record).toHaveBeenCalledWith('import-failed', expect.objectContaining({
        message: 'Import cancelled by the user at the autosave replacement question.',
      }));
    }
    if (door === 'share' || door === 'motor link') {
      expect(host.textContent).toContain('The link was not opened.');
      expect(host.querySelector('.notice-bar')?.textContent).toContain('The link was not opened.');
      expect(host.querySelector('.notice-toggle')?.getAttribute('aria-expanded')).toBe('true');
    }
    expect(host.querySelector('.autosave-paused-alert')?.textContent).toContain('could not be read');
    await act(async () => { button(host, 'Download the autosaved design (JSON)').click(); });
    expect(vi.mocked(saveFile).mock.calls.at(-1)![0]).toBe(raw);
    if (door === 'share' || door === 'motor link') {
      expect(window.location.hash).toBe('');
      // Open the link a second time: a plain reload has no fragment to retry.
      await unmountAll();
      const reopen = await prepareDoor(door);
      const reloaded = await mountApp();
      await reopen(reloaded);
      await waitFor(() => question(reloaded) !== null, 'link recovery question again');
      expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
      expect(question(reloaded)!.textContent).toContain('could not be read');
      expect(button(question(reloaded)!, 'Download the autosaved design (JSON)')).toBeTruthy();
      await act(async () => { button(question(reloaded)!, 'Continue').click(); });
      await waitFor(() => shownName(reloaded) === 'Replacement design', 'linked replacement');
      flush();
      expect(localStorage.getItem(SESSION_KEY)).not.toBe(raw);
      expect(reloaded.textContent).not.toContain('Autosave is paused');
      return;
    }
    expect(recentDesigns.rememberRecentDesign).not.toHaveBeenCalled();
    await enter(host);
    await waitFor(() => question(host) !== null, 'recovery question again');
    expect(question(host)!.textContent).toContain('could not be read');
    expect(button(question(host)!, 'Download the autosaved design (JSON)')).toBeTruthy();
    await act(async () => { button(question(host)!, 'Continue').click(); });
    await waitFor(() => question(host) === null && !host.textContent?.includes('Autosave is paused'), 'replacement');
    flush();
    expect(localStorage.getItem(SESSION_KEY)).not.toBe(raw);
    if (door !== 'New') expect(shownName(host)).toBe('Replacement design');
    // The preserved bytes were released once, so New has only the ordinary
    // dirty-design question, if any, from here on.
    await act(async () => { button(host, '✕ New').click(); });
    expect(question(host)).toBeNull();
  }, 30_000);

  it.each(['Cancel', 'Escape'] as const)('%s preserves the bytes and offers the question again with focus restored', async cancel => {
    localStorage.setItem(SESSION_KEY, raw);
    const host = await mountApp();
    const opener = button(host, '✕ New');
    opener.focus();
    await act(async () => { opener.click(); });
    expect(question(host)).not.toBeNull();
    await act(async () => {
      if (cancel === 'Cancel') button(question(host)!, 'Cancel').click();
      else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(question(host)).toBeNull();
    expect(document.activeElement).toBe(opener);
    flush();
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    expect(host.textContent).toContain('Autosave is paused');
    expect(sessionUnreadable()).toBe(true);
    expect(host.querySelector('.autosave-paused-alert')?.textContent).toContain('could not be read');
    await act(async () => { button(host, 'Download the autosaved design (JSON)').click(); });
    expect(vi.mocked(saveFile).mock.calls.at(-1)![0]).toBe(raw);
    await act(async () => { opener.click(); });
    expect(question(host)).not.toBeNull();
    expect(question(host)!.textContent).toContain('could not be read');
    expect(button(question(host)!, 'Download the autosaved design (JSON)')).toBeTruthy();
  }, 30_000);

  it('asks about dirty starter edits first; saving them does not release the old autosave', async () => {
    localStorage.setItem(SESSION_KEY, raw);
    const host = await mountApp();
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited starter');
    await act(async () => { button(host, '✕ New').click(); });
    expect(question(host)).toBeNull();
    const dirtyQuestion = host.querySelector('[aria-label="Start a new design"]')!;
    await act(async () => { button(dirtyQuestion, 'Save .ork first').click(); });
    await waitFor(() => vi.mocked(saveFile).mock.calls.length > 0, 'starter file');
    expect(vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0].tree.name).toBe('Edited starter');
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    await act(async () => { button(dirtyQuestion, 'Discard & start new').click(); });
    expect(host.querySelector('[aria-label="Start a new design"]')).toBeNull();
    expect(question(host)).not.toBeNull();
    await act(async () => { button(question(host)!, 'Cancel').click(); });
    expect(shownName(host)).toBe('Edited starter');
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
  }, 30_000);

  it.each(['Cancel', 'Continue'] as const)('AS2 refuses a competing New while a file awaits %s, without starting its read', async answer => {
    localStorage.setItem(SESSION_KEY, raw);
    const tree = { ...defaultTree(), name: 'Older pending open' };
    const bytes = new TextEncoder().encode(exportOrk({ name: tree.name, tree })).buffer;
    let finishRead!: (value: ArrayBuffer) => void;
    const read = vi.fn(() => new Promise<ArrayBuffer>(resolve => { finishRead = resolve; }));
    const file = new File([], 'Older.ork');
    Object.defineProperty(file, 'arrayBuffer', { value: read });
    const host = await mountApp();
    const before = refusalCheckpoint(host);
    await pick(host, file);
    expect(question(host)!.textContent).toContain('opens “Older.ork”');
    expect(read).not.toHaveBeenCalled();
    await act(async () => { button(host, '✕ New').click(); });
    expect(question(host)!.textContent).toContain('opens “Older.ork”');
    expect(host.textContent).toContain('New was not started');
    expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    expectNoImport(host, before, 'Older.ork');
    await act(async () => { button(question(host)!, answer).click(); });
    if (answer === 'Cancel') {
      expect(read).not.toHaveBeenCalled();
      expect(question(host)).toBeNull();
      flush();
      expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
      expectNoImport(host, before, 'Older.ork');
      return;
    }
    expect(read).toHaveBeenCalledOnce();
    expect(shownName(host)).not.toBe(tree.name);
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    await act(async () => { finishRead(bytes); });
    await waitFor(() => shownName(host) === tree.name, 'the named open applies');
    flush();
    expect(storedSession()!.tree.name).toBe(tree.name);
    expect(localStorage.getItem(SESSION_KEY)).not.toBe(raw);
    expect(question(host)).toBeNull();
  }, 30_000);

  it('AS2 a slow open cannot steal keyboard focus beneath the New question', async () => {
    localStorage.setItem(SESSION_KEY, raw);
    const tree = { ...defaultTree(), name: 'Slow older open' };
    const { file, release } = heldFile(exportOrk({ name: tree.name, tree }), 'Older.ork');
    const apply = vi.spyOn(importApply, 'applyImportPlan');
    const host = await mountApp();
    await pick(host, file);
    // Consent must precede this held read, rather than appear when it finishes.
    expect(question(host)!.textContent).toContain('opens “Older.ork”');
    await act(async () => { button(question(host)!, 'Continue').click(); });
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Dirty paused starter');
    await act(async () => { button(host, '✕ New').click(); });
    const visible = host.querySelector<HTMLElement>('[aria-label="Start a new design"]')!;
    expect(visible).not.toBeNull();
    const first = visible.querySelector<HTMLButtonElement>('button')!;
    const cancel = button(visible, 'Cancel');
    first.focus();
    await act(async () => { release(); });
    expect(host.querySelector('[aria-label="Replace the current design"]')).toBeNull();
    expect(question(host)).toBeNull();
    expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
    expect(document.activeElement).toBe(first);
    expect(visible.contains(document.activeElement)).toBe(true);
    expect(apply).not.toHaveBeenCalled();
    // Exercise the real trap's native wrap; happy-dom does not implement
    // the browser's default non-wrapping Tab or Enter button activation.
    cancel.focus();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); });
    expect(document.activeElement).toBe(first);
    await act(async () => cancel.click());
    await answerLateOpen(host, 'Continue opening');
    await waitFor(() => pageActivity.importsInProgress() === 0, 'accepted older open applied');
    expect(apply).toHaveBeenCalledOnce();
    expect(question(host)).toBeNull();
    flush();
    expect(storedSession()!.tree.name).toBe(tree.name);
    expect(shownName(host)).toBe(tree.name);
  }, 30_000);

  it('AS2 refuses a second file with a notice, and Continue opens the file named by the question', async () => {
    localStorage.setItem(SESSION_KEY, raw);
    const tree = { ...defaultTree(), name: 'First named design' };
    const { file, release } = heldFile(exportOrk({ name: tree.name, tree }), 'First.ork');
    const secondRead = vi.fn(async () => new ArrayBuffer(0));
    const second = new File([sideEffectXml('Second refused design')], 'Second.ork');
    Object.defineProperty(second, 'arrayBuffer', { value: secondRead });
    const apply = vi.spyOn(importApply, 'applyImportPlan');
    const host = await mountApp();
    const before = refusalCheckpoint(host);
    await pick(host, file);
    expect(question(host)!.textContent).toContain('opens “First.ork”');
    await pick(host, second);
    expect(secondRead).not.toHaveBeenCalled();
    expect(question(host)!.textContent).toContain('opens “First.ork”');
    expect(host.textContent).toContain('Opening “Second.ork” was not started');
    expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
    expectNoImport(host, before, 'Second.ork');
    await act(async () => { button(question(host)!, 'Continue').click(); });
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    expect(apply).not.toHaveBeenCalled();
    await act(async () => { release(); });
    await waitFor(() => shownName(host) === tree.name, 'first file applies');
    expect(apply).toHaveBeenCalledOnce();
    flush();
    expect(storedSession()!.tree.name).toBe(tree.name);
  }, 30_000);

  it('AS2 defers a healthy open’s motor question behind New and retires it when New wins', async () => {
    const tree = { ...defaultTree(), name: 'Older motor design' };
    const db = (await Promise.all(MOTOR_DB.filter(m => m.diameter === 18 && m.delays?.split(',').some(d => /^\d+$/.test(d)))
      .map(async m => await bundleHasCurve(m.motorId) ? m : null))).find(m => m !== null)!;
    const delay = Number(db.delays!.split(',').find(d => /^\d+$/.test(d))!);
    const motor = (await loadCatalogueMotor(db.manufacturerAbbrev, db.designation, delay))!;
    const xml = exportOrk({ name: tree.name, tree, motors: { [motorMounts(tree)[0]!.id!]: {
      manufacturer: 'AS2 missing maker', designation: db.designation, delay,
      diameter: motor.spec.diameter, length: motor.spec.length,
    } } });
    const { file, release } = heldFile(xml, 'Older.ork');
    const host = await mountApp();
    await waitFor(starterStored, 'healthy starter');
    await pick(host, file);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited starter');
    await act(async () => { button(host, '✕ New').click(); });
    const visible = host.querySelector('[aria-label="Start a new design"]')!;
    const focused = document.activeElement;
    await act(async () => { release(); });
    expect(host.querySelector('[aria-label="Choose motors for this file"]')).toBeNull();
    expect(host.querySelector('[aria-label="Replace the current design"]')).toBeNull();
    expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
    expect(document.activeElement).toBe(focused);
    await act(async () => { button(visible, 'Cancel').click(); });
    await answerLateOpen(host, 'Continue opening');
    await waitFor(() => shownName(host) === tree.name, 'healthy older open applied');
    await waitFor(() => !!host.querySelector('[aria-label="Choose motors for this file"]'), 'deferred motor question');
    // Start New programmatically to exercise replacement while a follow-up
    // exists; a browser pointer is normally held inside that motor question.
    await act(async () => { button(host, '✕ New').click(); });
    const next = host.querySelector('[aria-label="Start a new design"]');
    if (next) await act(async () => { button(next, 'Discard & start new').click(); });
    expect(shownName(host)).toBe('New Rocket');
    expect(host.querySelector('[aria-label="Choose motors for this file"]')).toBeNull();
    expect(question(host)).toBeNull();
  }, 30_000);

  it.each([false, true])('i1 superseded file reads do not log a user cancellation (paused: %s)', async paused => {
    if (paused) localStorage.setItem(SESSION_KEY, raw);
    const oldTree = { ...defaultTree(), name: 'Superseded file' };
    const bytes = new TextEncoder().encode(sideEffectXml(oldTree.name)).buffer;
    let finishRead!: (value: ArrayBuffer) => void;
    const older = new File([], 'Older.ork');
    Object.defineProperty(older, 'arrayBuffer', { value: () => new Promise<ArrayBuffer>(resolve => { finishRead = resolve; }) });
    const host = await mountApp();
    const record = vi.spyOn(sessionDebugLog, 'record');
    await pick(host, older);
    if (paused) await act(async () => { button(question(host)!, 'Continue').click(); });
    const newTree = { ...defaultTree(), name: 'Latest file' };
    await pick(host, new File([exportOrk({ name: newTree.name, tree: newTree })], 'Latest.ork'));
    if (paused) {
      await waitFor(() => question(host) !== null, 'latest file question');
      expect(question(host)!.textContent).toContain('opens “Latest.ork”');
    } else await waitFor(() => shownName(host) === newTree.name, 'latest file applied');
    if (paused) {
      expect(question(host)!.textContent).toContain('opens “Latest.ork”');
      flush();
      expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
      await act(async () => { button(question(host)!, 'Continue').click(); });
    }
    await waitFor(() => shownName(host) === newTree.name, 'latest accepted file applied');
    const before = refusalCheckpoint(host);
    before.record.mockClear();
    await act(async () => { finishRead(bytes); });
    await settle(100);
    expectNoImport(host, before, 'Older.ork');
    expect(shownName(host)).toBe(newTree.name);
    expect(record).not.toHaveBeenCalledWith('import-failed', expect.anything());
    flush();
    expect(storedSession()!.tree.name).toBe(newTree.name);
  }, 30_000);

  it.each(['import', 'New'] as const)('a failed %s apply keeps the pause, unreadable flag and original bytes', async door => {
    localStorage.setItem(SESSION_KEY, raw);
    const host = await mountApp();
    if (door === 'import') {
      const apply = importApply.applyImportPlan;
      vi.spyOn(importApply, 'applyImportPlan').mockImplementation((plan, sinks) => {
        apply(plan, sinks);
        throw new Error('Apply failed after setters');
      });
      const enter = await prepareDoor('picker');
      await enter(host);
      await waitFor(() => question(host) !== null, 'open question');
    } else {
      vi.spyOn(importApply, 'planNewDesign').mockImplementation(() => { throw new Error('New plan failed'); });
      await act(async () => { button(host, '✕ New').click(); });
    }
    await act(async () => { button(question(host)!, 'Continue').click(); });
    await settle(600);
    flush();
    expect(sessionUnreadable()).toBe(true);
    expect(host.querySelector('.autosave-paused-alert')?.textContent).toContain('could not be read');
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    expect(host.textContent).toContain(door === 'import' ? 'Apply failed after setters' : 'New plan failed');
  }, 30_000);

  it.each(['throw', 'missing'] as const)('reports a %s download failure inside the question and keeps it open', async failure => {
    localStorage.setItem(SESSION_KEY, raw);
    const host = await mountApp();
    await act(async () => { button(host, '✕ New').click(); });
    if (failure === 'throw') vi.mocked(saveFile).mockRejectedValueOnce(new Error('Blocked download'));
    else localStorage.removeItem(SESSION_KEY);
    await act(async () => { button(question(host)!, 'Download the autosaved design (JSON)').click(); });
    expect(question(host)!.textContent).toContain(failure === 'throw'
      ? 'Autosave download failed: Blocked download' : 'There is no autosaved design to download.');
    expect(sessionUnreadable()).toBe(true);
    if (failure === 'throw') expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
  }, 30_000);

  it('i1 clears a failed download on a successful retry in the question', async () => {
    localStorage.setItem(SESSION_KEY, raw);
    const host = await mountApp();
    await act(async () => { button(host, '✕ New').click(); });
    const alert = question(host)!.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert!.textContent).toBe('');
    vi.mocked(saveFile).mockRejectedValueOnce(new Error('Blocked download'));
    await act(async () => { button(question(host)!, 'Download the autosaved design (JSON)').click(); });
    expect(alert!.textContent).toContain('Autosave download failed: Blocked download');
    await act(async () => { button(question(host)!, 'Download the autosaved design (JSON)').click(); });
    expect(question(host)!.querySelector('[role="alert"]')).toBe(alert);
    expect(alert!.textContent).toBe('');
    expect(vi.mocked(saveFile).mock.calls.at(-1)![0]).toBe(raw);
  }, 30_000);

  it('a late open after unmount finishes its activity without recording a user cancellation', async () => {
    localStorage.setItem(SESSION_KEY, raw);
    const bytes = new TextEncoder().encode(sideEffectXml('Late')).buffer;
    let finishRead!: (value: ArrayBuffer) => void;
    const file = new File([], 'Late.ork');
    Object.defineProperty(file, 'arrayBuffer', { value: () => new Promise<ArrayBuffer>(resolve => { finishRead = resolve; }) });
    const host = await mountApp();
    const record = vi.spyOn(sessionDebugLog, 'record');
    const baseline = pageActivity.importsInProgress();
    const before = refusalCheckpoint(host);
    await pick(host, file);
    await act(async () => { button(question(host)!, 'Continue').click(); });
    expect(pageActivity.importsInProgress()).toBeGreaterThan(baseline);
    await unmountAll();
    await act(async () => { finishRead(bytes); });
    await waitFor(() => pageActivity.importsInProgress() === baseline, 'late import finished');
    expect(record).not.toHaveBeenCalledWith('import-failed', expect.any(Error));
    expectNoImport(host, before, 'Late.ork');
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
  }, 30_000);

  it.each(['picker', 'share'] as const)('AS2 %s preserves edited starter work with serial questions', async door => {
    localStorage.setItem(SESSION_KEY, raw);
    const enter = await prepareDoor(door);
    let finishDecode!: (value: string) => void;
    if (door === 'share') {
      vi.mocked(decodeShareFragment).mockClear();
      const xml = await decodeShareFragment(window.location.hash);
      vi.mocked(decodeShareFragment).mockImplementationOnce(() => new Promise(resolve => { finishDecode = resolve; }));
      const host = await mountApp();
      expect(question(host)).not.toBeNull();
      expect(vi.mocked(decodeShareFragment)).toHaveBeenCalledTimes(1); // fixture decode only
      await act(async () => { button(question(host)!, 'Continue').click(); });
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited starter');
      await act(async () => { finishDecode(xml); });
      await waitFor(() => !!host.querySelector('[aria-label="Open design from link"]'), 'dirty link offer');
      expect(question(host)).toBeNull();
      const offer = host.querySelector('[aria-label="Open design from link"]')!;
      await act(async () => { button(offer, 'Save mine first').click(); });
      expect(vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0].tree.name).toBe('Edited starter');
      expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
      await act(async () => { button(offer, 'Keep my design').click(); });
      expect(question(host)).toBeNull();
      expect(shownName(host)).toBe('Edited starter');
      expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    } else {
      const host = await mountApp();
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited starter');
      await enter(host);
      expect(question(host)).toBeNull();
      const offer = host.querySelector('[aria-label="Unsaved changes"]')!;
      await act(async () => { button(offer, 'Save .ork, then open').click(); });
      await waitFor(() => question(host) !== null, 'file preservation question');
      expect(vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0].tree.name).toBe('Edited starter');
      expect(host.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
      expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
      await act(async () => { button(question(host)!, 'Cancel').click(); });
      expect(shownName(host)).toBe('Edited starter');
    }
  }, 30_000);

  it.each(doors.flatMap(door => [false, true].map(dirty => ({ door, dirty }))))(
  'a readable restored session adds no preservation question on $door (dirty: $dirty)', async ({ door, dirty }) => {
    const state = { tree: defaultTree(), mountMotors: {}, launch: DEFAULT_CONDITIONS,
      measured: { massKg: null, cgM: null }, savedConfigs: [], activeConfigId: null };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...state, appVersion: APP_VERSION,
      savedMark: dirty ? 'older-unsaved-mark' : designFingerprint(state), configLayers: 1, savedAt: Date.now() }));
    const enter = await prepareDoor(door);
    const host = await mountApp();
    expect(host.querySelector('.autosave-paused-alert')?.textContent).toBe('');
    expect(host.querySelector('[aria-label="Design save status"]')?.textContent).toBe(dirty ? 'Unsaved changes' : 'No unsaved changes');
    await enter(host, dirty);
    await waitFor(() => door === 'New' || shownName(host) === 'Replacement design', 'healthy replacement');
    expect(question(host)).toBeNull();
    expect(host.querySelector('.autosave-paused-alert')?.textContent).toBe('');
    flush();
    expect(storedSession()!.tree.name).toBe(door === 'New' ? 'New Rocket' : 'Replacement design');
  }, 30_000);
});

it('J6 reuses an open other-mount offer while rolling the drawing', async () => {
  const tree = defaultTree();
  const m = motorMounts(tree)[0]!;
  const parent = treeModel.findParent(tree, m.id!)!;
  if (parent === 'stage') throw new Error('Expected a body-mounted starter motor tube');
  parent.children!.push({ ...m, id: 'peer', name: 'Peer mount' });
  const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [m.id!]: motor }, launch: DEFAULT_CONDITIONS,
    savedAt: Date.now(), appVersion: APP_VERSION }));
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  await act(async () => { button(host, 'Browse motors').click(); });
  await type(input(host, 'Search motor designation'), 'B6');
  const row = () => [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')].find(tr =>
    tr.cells[1]?.textContent === 'Estes' && tr.cells[0]?.textContent?.trim() === 'B6');
  await waitFor(() => !!row(), 'catalogue row');
  await act(async () => { row()!.click(); });
  await act(async () => { button(host, 'Load motor').click(); });
  await waitFor(() => !!host.querySelector('.other-mount-offer-status')?.textContent?.trim(), 'the other-mount offer');
  const shape = vi.spyOn(otherMountLoad, 'otherMountShape');
  await type(input(host, "Roll the view about the rocket's long axis"), '30');
  expect(shape).not.toHaveBeenCalled();
}, 30000);

it('J6 refreshes the loss preview after a catalogue change without a relabel', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await saveAs(host, 'Save .rkt');
  await settle(600);
  const check = vi.spyOn(formatLoss, 'checkFormatLossOf');
  await act(async () => setCatalogueOverlay({ baseGenerated: '', fetchedAt: '', liveCount: MOTOR_DB.length,
    added: [{ ...MOTOR_DB[0]!, motorId: 'j6-extra', designation: 'J6-extra' }], changed: [], removed: [], rejected: [] }));
  await settle(600);
  expect(check).toHaveBeenCalled();
}, 30000);

function storedSession(): SessionState | null {
  const raw = localStorage.getItem(SESSION_KEY);
  return raw ? JSON.parse(raw) as SessionState : null;
}

/** The starter motor has landed and been autosaved: a first visit is settled. */
const starterStored = () => Object.keys(storedSession()?.mountMotors ?? {}).length > 0;

it('Dec21:S1a-1 Save, share and bundle use the same fields with distinct flight omission notes', async () => {
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!.id!;
  const db = MOTOR_DB.find(m => m.diameter === 18 && m.delays?.split(',').some(d => /^\d+$/.test(d)))!;
  const loaded = (await loadCatalogueMotor(db.manufacturerAbbrev, db.designation, 5))!;
  const motor = { ...loaded, meta: { ...loaded.meta, autoDelay: true } };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: motor },
    launch: DEFAULT_CONDITIONS, savedAt: Date.now(), appVersion: APP_VERSION }));
  const host = await mountApp();
  const launch = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
  await waitFor(() => !launch.disabled, 'ready to fly');
  await act(async () => { launch.click(); });
  await waitFor(() => !![...host.querySelectorAll('button')].find(b => b.textContent === 'Export flight-data bundle'), 'flown run');
  const prepare = vi.spyOn(exportAssembly, 'prepareOrkExport');
  const writeText = vi.fn(async (_url: string) => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const dialog = vi.spyOn(bundleDialog, 'FlightDataBundleDialog').mockReturnValue(<></>);
  try {
    await saveAs(host, 'Save .ork');
    await saveAs(host, 'Copy share link');
    await waitFor(() => writeText.mock.calls.length === 1, 'copied link');
    await act(async () => { button(host, 'Export flight-data bundle').click(); });
    expect(prepare).toHaveBeenCalledTimes(3);
    const designs = prepare.mock.results.map(r => r.value.design);
    expect(designs[0]).toEqual(designs[1]);
    const note = /flight result from Working settings/;
    expect(designs[0].notes.join(' ')).toMatch(note);
    expect(designs[2]).toEqual({ ...designs[0], notes: designs[0].notes.filter((n: string) => !note.test(n)) });
    expect(designs[0].notes.join(' ')).toContain('Auto (optimal)');
    expect(dialog.mock.calls.at(-1)?.[0].source.design).toEqual(designs[2]);
  } finally {
    prepare.mockRestore();
    dialog.mockRestore();
    delete (navigator as { clipboard?: unknown }).clipboard;
  }
}, 30_000);

it('S2-3 closes an old bundle snapshot after a motor-deferred replacement wins', async () => {
  const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
  const db = MOTOR_DB.find(m => m.diameter === 18 && m.delays?.split(',').some(d => /^\d+$/.test(d)))!;
  const motor = (await loadCatalogueMotor(db.manufacturerAbbrev, db.designation, 5))!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: motor },
    launch: DEFAULT_CONDITIONS, savedAt: Date.now(), appVersion: APP_VERSION }));
  const host = await mountApp();
  const launch = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
  await waitFor(() => !launch.disabled, 'ready to fly');
  await act(async () => launch.click());
  await waitFor(() => !![...host.querySelectorAll('button')].find(b => b.textContent === 'Export flight-data bundle'), 'flown run');
  const real = importApply.resolveImportMotors;
  let release!: () => void, started = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const resolve = vi.spyOn(importApply, 'resolveImportMotors').mockImplementationOnce(async imported => {
    started = true; await gate; return real(imported);
  });
  try {
    await pick(host, new File([exportOrk({ name: 'Replacement bundle', tree: { ...tree, name: 'Replacement bundle' } })], 'Replacement.ork'));
    const discard = [...host.querySelectorAll('button')].find(b => b.textContent === 'Open without saving');
    if (discard) await act(async () => discard.click());
    await waitFor(() => started, 'motor resolution held');
    await act(async () => button(host, 'Export flight-data bundle').click());
    expect(host.querySelector('[aria-label="Export flight-data bundle"]')).not.toBeNull();
    await act(async () => release());
    await waitFor(() => shownName(host) === 'Replacement bundle', 'replacement');
    expect(host.querySelector('[aria-label="Export flight-data bundle"]')).toBeNull();
  } finally { release(); resolve.mockRestore(); }
}, 30_000);

function button(host: ParentNode, text: string): HTMLButtonElement {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.includes(text));
  if (!b) throw new Error(`no button "${text}"`);
  return b;
}

/**
 * The input named `words…`: by its aria-label, or — a Launch conditions box,
 * named by its visible label alone — through the label's real association
 * (`label.control`), the label's own words read without the unit chip.
 */
function input(host: HTMLElement, words: string): HTMLInputElement {
  const own = (l: HTMLLabelElement) => {
    const c = l.cloneNode(true) as HTMLLabelElement;
    c.querySelectorAll('select').forEach((x) => x.remove());
    return (c.textContent ?? '').replace(/\s+/g, ' ').trim();
  };
  const el = [...host.querySelectorAll('input')].find((i) => i.getAttribute('aria-label')?.startsWith(words))
    ?? [...host.querySelectorAll('label')].find((l) => own(l).startsWith(words))?.control;
  if (!(el instanceof HTMLInputElement)) throw new Error(`no input "${words}"`);
  return el;
}

/** Native setter + input event — how React sees a real keystroke. */
async function type(el: HTMLInputElement, text: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** The rocket's name as the vitals strip shows it, on every tab. */
const shownName = (host: HTMLElement) => host.querySelector('.vitals-item-name .vitals-value')?.textContent;

/** A workspace tab, pressed. */
async function openTab(host: HTMLElement, name: 'Design' | 'Motors & Configuration' | 'Results' | 'Fly'): Promise<void> {
  const b = [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')]
    .find((x) => x.textContent?.trim() === name);
  if (!b) throw new Error(`no tab "${name}"`);
  await act(async () => { b.click(); });
}

const openConfigOverview = (host: HTMLElement) => act(async () => {
  const details = host.querySelector<HTMLDetailsElement>('.config-overview')!;
  details.open = true;
  details.dispatchEvent(new Event('toggle'));
});

/**
 * IS THE DESIGN GUARDED AS UNSAVED WORK? ✕ New asks "Start a new design?" only
 * over work a file on disk does not have (hooks/useDesignDirty.ts) — the same
 * answer the Open prompt reads. A question is cancelled, so the design stays
 * for the next step; with nothing to lose ✕ New goes straight through, and the
 * design on screen is replaced by an empty one.
 */
async function guarded(host: HTMLElement, { allowLossySaved = false } = {}): Promise<boolean> {
  const status = host.querySelector('.app-header [role="status"][aria-label="Design save status"]');
  expect(status).not.toBeNull();
  const indicatedDirty = status!.textContent === 'Unsaved changes';
  await act(async () => { button(host, '✕ New').click(); });
  if (!(host.textContent ?? '').includes('Start a new design?')) {
    expect(indicatedDirty).toBe(false);
    expect(status!.textContent).toBe('No unsaved changes');
    return false;
  }
  expect(indicatedDirty || (allowLossySaved && status!.textContent?.startsWith('Saved as .'))).toBe(true);
  const modal = [...document.querySelectorAll('.modal-actions')]
    .find((m) => m.textContent?.includes('Discard & start new'))!;
  await act(async () => { button(modal, 'Cancel').click(); });
  return true;
}

/** An entry of the header's Save As / Export menu, pressed. */
async function saveAs(host: HTMLElement, entry: string, confirmLoss = true): Promise<void> {
  await act(async () => { button(host, 'Save As / Export').click(); });
  await act(async () => { button(host.querySelector('.file-menu')!, entry).click(); });
  const anyway = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.includes(' anyway'));
  if (confirmLoss && anyway) await act(async () => { anyway.click(); });
}

it('Dec21:S7c-b1 exports the active deployment setting through the component CSV and print buttons', async () => {
  const tree: RocketTree = { name: 'Active deployment', components: [{ type: 'stage', id: 'stage', children: [
    { type: 'bodytube', id: 'tube', length: 0.3, outerRadius: 0.025, children: [
      { type: 'parachute', id: 'main', name: 'Main', deployEvent: 'altitude', deployDelay: 0, deployAltitude: 91.44 },
    ] },
  ] }] };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, mountMotors: {},
    configLayers: 1, activeConfigId: 'flight', savedConfigs: [{ id: 'flight', name: 'Ejection flight', motors: {},
      deployments: { main: { deployEvent: 'ejection', deployDelay: 0, deployAltitude: 91.44 } } }],
    appVersion: APP_VERSION, savedAt: Date.now() }));
  const host = await mountApp();

  await saveAs(host, 'Export .csv');
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'the component CSV');
  const csv = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
  const [header, ...rows] = csv.split(/\r?\n/);
  const mainRow = rows.find(row => row.startsWith('Main,'));
  expect.soft(mainRow?.split(',')[header!.split(',').indexOf('Deploy at')]).toBe('Motor ejection charge');
  expect.soft(mainRow).toContain('Ejection flight');
  expect.soft(mainRow).toContain('Altitude (descending)');

  await saveAs(host, 'Print design / flight report');
  const html = vi.mocked(openPrintDocument).mock.lastCall?.[0];
  const printed = new DOMParser().parseFromString(html ?? '', 'text/html');
  const configuration = [...printed.querySelectorAll('p')].find(p => p.textContent?.startsWith('Deployment and separation settings'));
  const printedMain = [...printed.querySelectorAll('tbody tr')].find(row => row.firstElementChild?.textContent?.startsWith('Main'));
  expect.soft(configuration?.textContent).toContain('flight configuration: Ejection flight');
  expect.soft(printedMain?.textContent).toContain('Setting for flight: Deploy at: Motor ejection charge');
  expect.soft(printedMain?.textContent).toContain('Part’s own flight setting: Altitude (descending)');
});

it.each(['Export .obj — 3D geometry', 'Export .glb — 3D model with colors',
  'Export .stl — 3D shell (reference)'])('S4a-8 explains an omitted sole shroud in %s', async entry => {
  const tree: RocketTree = { name: 'Collapsed shroud design', components: [{ type: 'stage', id: 'stage',
    children: [{ type: 'bodytube', id: 'tube', length: 0.2, outerRadius: 0,
      children: [{ type: 'fairing', id: 'shroud', name: 'Camera', length: 0.08, height: 0.02, width: 0.025 }] }] }] };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS, savedAt: Date.now() }));
  const host = await mountApp();
  await saveAs(host, entry);
  await waitFor(() => !!host.querySelector('.file-operation-note'), 'the mesh export failure');
  expect(host.querySelector('.file-operation-note')!.textContent).toMatch(/Camera.*omitted.*no usable width/);
  expect(saveFile).not.toHaveBeenCalled();
});

/** `file` chosen in the header's Open… picker, as a user choosing it does. */
async function pick(host: HTMLElement, file: File): Promise<void> {
  const picker = input(host, 'Open a design file');
  Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
  await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
}

/** Accept the second question when a scenario needs the older read to apply. */
async function answerLateOpen(host: HTMLElement, answer: 'Continue opening' | 'Keep my design') {
  const dialog = () => host.querySelector('[aria-label="Replace the current design"]');
  await waitFor(() => dialog() !== null, 'the late Open confirmation', 2500);
  await act(async () => button(dialog()!, answer).click());
}

/**
 * A design file whose bytes arrive only when `release` is called: an open held
 * at its first await, so something else can happen while it is in flight.
 */
function heldFile(text: string, name: string): { file: File; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const file = new File([text], name);
  const bytes = file.arrayBuffer.bind(file);
  Object.defineProperty(file, 'arrayBuffer', { value: async () => { await gate; return bytes(); } });
  return { file, release };
}

const fixture = (name: string) => readFileSync(join(here, 'services', '__fixtures__', name), 'utf8');
/** rocksimTestRocket1.rkt opens as “FooBar Test”, with no launch conditions of its own. */
const RKT = 'rocksimTestRocket1.rkt';
const RKT_NAME = 'FooBar Test';

describe('lane H regressions', () => {
  it.each(['toString', 'constructor', '__proto__'])('does not invent a loaded or unresolved motor for mount %s', async id => {
    const tree = defaultTree(); motorMounts(tree)[0]!.id = id;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
      appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1 }));
    const host = await mountApp(); await openTab(host, 'Motors & Configuration');
    expect(host.textContent).not.toContain('Something went wrong');
    expect(host.querySelector(`#ignition-${id}`)).toBeNull();
    expect(host.querySelector('.unmatched-pad-mass-status')?.textContent).toBe('');
  }, 30000);
  it.each(['toString', 'constructor', '__proto__'])('prints an empty reserved mount %s without an invented unresolved motor', async id => {
    const tree = defaultTree(); motorMounts(tree)[0]!.id = id;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
      appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1 }));
    const host = await mountApp();
    await saveAs(host, 'Print design / flight report');
    expect(vi.mocked(openPrintDocument)).toHaveBeenCalled();
    expect(vi.mocked(openPrintDocument).mock.calls.at(-1)?.[0]).not.toContain('(unresolved; omitted from build)');
  }, 30000);
  it.each(['toString', 'constructor', '__proto__'])('keeps an own native ignition baseline when overriding mount %s', async id => {
    const tree = defaultTree(); motorMounts(tree)[0]!.id = id;
    const mm = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const motors = { [id]: mm };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: motors, launch: DEFAULT_CONDITIONS,
      appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1, activeConfigId: 'a',
      savedConfigs: [{ id: 'a', name: 'A', motors }, { id: 'b', name: 'B', motors }] }));
    const host = await mountApp(); await openTab(host, 'Motors & Configuration');
    const field = host.querySelector<HTMLSelectElement>(`#ignition-${id}`)!;
    expect(field.value).toBe('automatic');
    const scope = [...host.querySelectorAll('fieldset')].find(f => f.querySelector('legend')?.textContent === 'Ignition changes apply to')!;
    const radio = scope.querySelectorAll<HTMLInputElement>('input')[1]!;
    await act(async () => { radio.click(); });
    await act(async () => { field.value = 'launch'; field.dispatchEvent(new Event('change', { bubbles: true })); });
    await waitFor(() => storedSession()?.tree.ignitionDefaults?.[id]?.event === 'automatic', 'native ignition saved');
    expect(storedSession()?.tree.ignitionDefaults?.[id]).toEqual({ event: 'automatic', delay: 0 });
    expect(storedSession()?.savedConfigs?.find(c => c.id === 'a')?.ignitions?.[id]).toEqual({ event: 'launch', delay: 0 });
  }, 30000);
  it.each(['ork', 'rkt', 'cdx1'] as const)('keeps replacement notes after an unexpected delayed %s save rejection', async format => {
    const host = await mountApp(); await waitFor(starterStored, 'starter motor');
    let fail!: (error: Error) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    await saveAs(host, format === 'cdx1' ? 'Save .CDX1' : `Save .${format}`);
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    await waitFor(() => shownName(host) === RKT_NAME, 'replacement');
    const before = host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
    await act(async () => { fail(new Error('browser refused write')); });
    expect(host.querySelector('[aria-label="Notices"]')?.textContent ?? '').toBe(before);
    expect(host.querySelector('.earlier-save-note')?.textContent).toContain('failed');
  }, 30000);
  it('does not dirty New when an earlier save owns only the former document destination', async () => {
    const host = await mountApp(); await waitFor(starterStored, 'starter motor');
    const destination = {};
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: 'Old.ork', destination });
    await saveAs(host, 'Save .ork');
    let finish!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await saveAs(host, 'Save .ork');
    await act(async () => { button(host, '✕ New').click(); });
    await act(async () => { finish({ kind: 'saved', name: 'Old.ork', destination }); });
    expect(host.querySelector('[aria-label="Design save status"]')!.textContent).toBe('No unsaved changes');
  }, 30000);
  it('keeps opened Recent bytes when an earlier same-name save finishes', async () => {
    const host = await mountApp(); await waitFor(starterStored, 'starter motor');
    let finish!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await saveAs(host, 'Save .ork');
    const file = new File([fixture(RKT)], 'Rocket.rkt');
    await pick(host, file);
    await waitFor(() => shownName(host) === RKT_NAME, 'replacement');
    await waitFor(() => vi.mocked(recentDesigns.rememberRecentDesign).mock.calls.length === 1, 'opened Recent copy');
    await act(async () => { finish({ kind: 'saved', name: 'Rocket.rkt', destination: {} }); });
    await settle(30);
    expect(recentDesigns.rememberRecentDesign).toHaveBeenCalledTimes(1);
    expect(new TextDecoder().decode(vi.mocked(recentDesigns.rememberRecentDesign).mock.calls[0]![1])).toBe(fixture(RKT));
  }, 30000);
  it('retires the migration caution when the Time step is edited', async () => {
    const notice = 'Your saved session had a finer simulation time step setting';
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: defaultTree(), launch: { ...DEFAULT_CONDITIONS, timeStepS: 0.01 },
      appVersion: '0.070', savedAt: Date.now() }));
    const host = await mountApp();
    expect(host.textContent).toContain(notice);
    await openTab(host, 'Motors & Configuration');
    const timeStep = input(host, 'Time step');
    expect(timeStep).toBeDefined();
    await type(timeStep, '0.01');
    expect(host.querySelector('[aria-label="Notices"]')?.textContent ?? '').not.toContain(notice);
  }, 30000);
  it('names an archived EX snapshot in the stale pad-mass clause', async () => {
    const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
    const ex = { ...parseEng('E20 29 100 5 0.05 0.1 Home\n0 0\n0.5 40\n1 0')[0]!, flightSnapshot: {
      designation: 'H100', diameter: 0.054, length: 0.3, cgX: 0.15,
      times: [0, 1, 2], thrusts: [0, 200, 0], masses: [0.5, 0.4, 0.3],
    } };
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([ex]));
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      mountMotors: { [mount]: { ...c6, padMassKg: 0.1, padMassWeighedWith: JSON.stringify([[mount, ex.motorId, 1]]) } } }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const line = host.querySelector('[id^="pad-mass-"][id$="-line"]')!;
    expect(line.textContent).toContain('H100');
    expect(line.textContent).not.toContain('E20');
  }, 30000);
  it('serializes the active motor table once for both configuration memos', async () => {
    const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const motors = { [mount]: c6 };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, mountMotors: motors,
      appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1, activeConfigId: 'a',
      savedConfigs: [{ id: 'a', name: 'A', isDefault: true, motors }] }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const serialize = vi.spyOn(dirtyState, 'stableJson');
    try {
      await type(host.querySelector<HTMLInputElement>('input[aria-label^="Weighed pad mass"]')!, '100');
      const tables = serialize.mock.calls.filter(([v]) => !!v && typeof v === 'object' && !Array.isArray(v)
        && !!(v as Record<string, MountMotor>)[mount]?.spec);
      expect(tables).toHaveLength(3);
    } finally { serialize.mockRestore(); }
  }, 30000);
  it.each(['ork', 'rkt', 'cdx1'] as const)('invalidates a replacement save overwritten by an earlier %s document', async format => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const entry = format === 'cdx1' ? 'Save .CDX1' : `Save .${format}`;
    const destination = {};
    let finish!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await saveAs(host, entry);
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    const discard = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Open without saving'));
    if (discard) await act(async () => { discard.click(); });
    await waitFor(() => shownName(host) === RKT_NAME, 'replacement');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: `Same.${format}`, destination });
    await saveAs(host, entry);
    expect(host.querySelector('[aria-label="Design save status"]')!.textContent).not.toBe('Unsaved changes');
    await act(async () => { finish({ kind: 'saved', name: `Same.${format}`, destination }); });
    expect(host.querySelector('[aria-label="Design save status"]')!.textContent).toBe('Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);
  it('dirties the native save when a same-document foreign export overwrites its destination', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const destination = {};
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: 'Rocket.ork', destination });
    await saveAs(host, 'Save .ork');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: 'Rocket.rkt', destination });
    await saveAs(host, 'Save .rkt');
    expect(await guarded(host, { allowLossySaved: true })).toBe(true);
  }, 30000);
  it('keeps a separate native save clean after an earlier document overwrites its foreign destination', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const native = {}, foreign = {};
    let finish!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await saveAs(host, 'Save .rkt');
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    const discard = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Open without saving'));
    if (discard) await act(async () => { discard.click(); });
    await waitFor(() => shownName(host) === RKT_NAME, 'replacement');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: 'Replacement.ork', destination: native });
    await saveAs(host, 'Save .ork');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: 'Replacement.rkt', destination: foreign });
    await saveAs(host, 'Save .rkt');
    await act(async () => { finish({ kind: 'saved', name: 'Replacement.rkt', destination: foreign }); });
    expect(host.querySelector('[aria-label="Design save status"]')!.textContent).toBe('No unsaved changes');
    expect(await guarded(host, { allowLossySaved: true })).toBe(false);
  }, 30000);
  it('keeps the newer same-name Recent bytes after an older save finishes', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let finish!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await saveAs(host, 'Save .ork');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Newer work');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: 'Rocket.ork', destination: {} });
    await saveAs(host, 'Save .ork');
    await waitFor(() => vi.mocked(recentDesigns.rememberRecentDesign).mock.calls.length === 1, 'newer Recent copy');
    await act(async () => { finish({ kind: 'saved', name: 'Rocket.ork', destination: {} }); });
    await settle(30);
    expect(vi.mocked(recentDesigns.rememberRecentDesign).mock.calls).toHaveLength(1);
    expect(new TextDecoder().decode(vi.mocked(recentDesigns.rememberRecentDesign).mock.calls[0]![1])).toContain('Newer work');
  }, 30000);
  it('keeps the newer Recent caution after an older copy succeeds', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let finish!: (note: string | null) => void;
    vi.mocked(recentDesigns.rememberRecentDesign).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce('The newer design could not be kept in Recent.');
    await saveAs(host, 'Save .ork');
    await waitFor(() => vi.mocked(recentDesigns.rememberRecentDesign).mock.calls.length === 1, 'first Recent copy');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Newer work');
    await saveAs(host, 'Save .ork');
    await waitFor(() => !!host.textContent?.includes('newer design could not'), 'newer Recent caution');
    await act(async () => { finish(null); });
    expect(host.textContent).toContain('newer design could not');
  }, 30000);
  it.each(['Open', 'New'])('keeps replacement notes after a late hero image failure and %s', async replace => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let fail!: (e: Error) => void;
    vi.mocked(svgToImage).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    await act(async () => { button(host, '⬇ Image').click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="8K PNG, 7680 px wide"]')!.click(); });
    if (replace === 'Open') {
      await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
      await waitFor(() => shownName(host) === RKT_NAME, 'replacement');
    } else await act(async () => { button(host, '✕ New').click(); });
    const notes = host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
    await act(async () => { fail(new Error('browser refused canvas')); });
    expect(host.querySelector('[aria-label="Notices"]')?.textContent ?? '').toBe(notes);
    expect(host.querySelector('.earlier-save-note')?.textContent).toContain('Image export failed');
  }, 30000);
  it.each(['2D', '3D'])('W3C r2 reports a failing %s encode after Preferences opens', async view => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let fail: ((error: Error) => void) | undefined;
    const pending = () => new Promise<never>((_resolve, reject) => { fail = reject; });
    const label = view === '2D' ? '⬇ Image' : '📷 Image';
    if (view === '2D') vi.mocked(svgToImage).mockImplementationOnce(pending);
    else {
      vi.mocked(snapshotWithHeader).mockImplementationOnce(pending);
      await act(async () => { button(host, '3D').click(); });
      await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.trim() === label), '3D image menu');
    }
    await act(async () => { button(host, label).click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="8K PNG, 7680 px wide"]')!.click(); });
    expect(fail).toBeTypeOf('function');
    await act(async () => { host.querySelector<HTMLButtonElement>('button[title="Preferences"]')!.click(); });
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => { fail!(new Error('encoder refused the image')); });
    expect(host.querySelector('.notice-bar')?.textContent ?? '').toContain('encoder refused the image');
  }, 30000);
  it.each([['2D', 'Aft'], ['3D', 'Aft'], ['2D', 'Motors & Configuration'], ['3D', 'Motors & Configuration']] as const)(
    'W3C r3 reports a failing %s encode after switching to %s', async (view, destination) => {
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      let fail: ((error: Error) => void) | undefined;
      const pending = () => new Promise<never>((_resolve, reject) => { fail = reject; });
      const label = view === '2D' ? '⬇ Image' : '📷 Image';
      if (view === '2D') vi.mocked(svgToImage).mockImplementationOnce(pending);
      else {
        vi.mocked(snapshotWithHeader).mockImplementationOnce(pending);
        await act(async () => { button(host, '3D').click(); });
        await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.trim() === label), '3D image menu');
      }
      await act(async () => { button(host, label).click(); });
      await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="8K PNG, 7680 px wide"]')!.click(); });
      expect(fail).toBeTypeOf('function');
      if (destination === 'Aft') await act(async () => { button(host, destination).click(); });
      else await openTab(host, destination);
      expect([...host.querySelectorAll('button')].some(b => b.textContent?.trim() === label)).toBe(false);
      await act(async () => { fail!(new Error('encoder refused the switched image')); });
      expect(host.querySelector('.notice-bar')?.textContent ?? '').toContain('encoder refused the switched image');
    }, 30000);

  it('W3C r3 lets a newer 3D export supersede the earlier 2D attempt', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let fail!: (error: Error) => void;
    vi.mocked(svgToImage).mockImplementationOnce(() => new Promise<never>((_resolve, reject) => { fail = reject; }));
    await act(async () => { button(host, '⬇ Image').click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="8K PNG, 7680 px wide"]')!.click(); });
    await act(async () => { button(host, '3D').click(); });
    await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.trim() === '📷 Image'), '3D image menu');
    vi.mocked(snapshotWithHeader).mockRejectedValueOnce(new Error('newer 3D encoder failure'));
    await act(async () => { button(host, '📷 Image').click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="8K PNG, 7680 px wide"]')!.click(); });
    await act(async () => { fail(new Error('older 2D encoder failure')); });
    expect(host.querySelector('.notice-bar')?.textContent ?? '').toContain('newer 3D encoder failure');
    expect(host.textContent).not.toContain('older 2D encoder failure');
  }, 30000);

  it.each(['Rename', 'Walls', 'Grid', 'Rulers'])('W3-r14 retires a pending image failure after %s changes', async change => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let fail!: (error: Error) => void;
    vi.mocked(svgToImage).mockImplementationOnce(() => new Promise<never>((_resolve, reject) => { fail = reject; }));
    await act(async () => { button(host, '⬇ Image').click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="8K PNG, 7680 px wide"]')!.click(); });
    if (change === 'Rename') await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed design');
    else {
      const label = { Walls: 'Show schematic walls', Grid: 'Hide grid', Rulers: 'Hide rulers' }[change];
      await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
    }
    await act(async () => { fail(new Error('encoder failed for the earlier drawing')); });
    expect(host.textContent).not.toContain('encoder failed for the earlier drawing');
  }, 30000);

  it('W3-r14 retires a pending 3D image failure when the exported markers change', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let fail!: (error: Error) => void;
    vi.mocked(snapshotWithHeader).mockImplementationOnce(() => new Promise<never>((_resolve, reject) => { fail = reject; }));
    await act(async () => button(host, '3D').click());
    await waitFor(() => [...host.querySelectorAll('button')].some(b => b.textContent?.trim() === '📷 Image'), 'the 3D export button');
    await act(async () => button(host, '📷 Image').click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="8K PNG, 7680 px wide"]')!.click());
    await act(async () => button(host, '◉ CG/CP').click());
    await act(async () => fail(new Error('encoder failed before hiding the markers')));
    expect(host.textContent).not.toContain('encoder failed before hiding the markers');
  }, 30000);
  it.each(['fallback', 'Auto delay'] as const)('a late Recent warning keeps the same save\'s %s warning', async warning => {
    if (warning === 'Auto delay') {
      const tree = defaultTree();
      const mount = motorMounts(tree)[0]!.id!;
      const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        tree, mountMotors: { [mount]: { ...c6, meta: { ...c6.meta, autoDelay: true } } },
        launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      }));
    }
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let finishWrite!: (out: SaveOutcome) => void;
    const status = host.querySelector('.earlier-save-note');
    expect(status).not.toBeNull();
    expect(status!.textContent).toBe('');
    expect(status!.classList.contains('sr-only')).toBe(true);
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve; }));
    let finishCopy!: (note: string | null) => void;
    const copy = new Promise<string | null>(resolve => { finishCopy = resolve; });
    vi.mocked(recentDesigns.rememberRecentDesign).mockImplementation(async name => name === 'Earlier.ork' ? copy : null);
    await saveAs(host, 'Save .ork');
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    const discard = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Open without saving'));
    if (discard) await act(async () => { discard.click(); });
    await waitFor(() => shownName(host) === RKT_NAME, 'opened design');
    await act(async () => {
      finishWrite(warning === 'fallback'
        ? { kind: 'downloaded', name: 'Earlier.ork', fellBack: 'Folder unavailable' }
        : { kind: 'saved', name: 'Earlier.ork' });
    });
    await waitFor(() => vi.mocked(recentDesigns.rememberRecentDesign).mock.calls.some(([name]) => name === 'Earlier.ork'), 'pending save copy');
    const originalWarning = warning === 'fallback'
      ? "Couldn't write to the folder you chose (Folder unavailable)"
      : 'it is saved at its provisional 5 s';
    expect(host.querySelector('.earlier-save-note')?.textContent).toContain(originalWarning);
    await act(async () => { finishCopy('The app could not keep a copy in Recent.'); });
    const receipt = host.querySelector('.earlier-save-note')!;
    expect(receipt).toBe(status);
    expect(receipt.classList.contains('sr-only')).toBe(false);
    expect(receipt.textContent).toContain(originalWarning);
    expect(receipt.textContent).toContain('could not keep a copy in Recent');
    expect(receipt.textContent).toContain('Earlier.ork');
    expect(receipt.textContent).toContain('Caution:');
    expect(receipt.getAttribute('role')).toBe('status');
    if (warning === 'fallback') expect(receipt.textContent).toContain("your browser's download folder instead");
    const dismiss = host.querySelector<HTMLButtonElement>('[aria-label="Dismiss earlier save note"]')!;
    dismiss.focus();
    await act(async () => { dismiss.click(); });
    expect(document.activeElement === button(host, 'Save As / Export')).toBe(true);
    expect(host.querySelector('.earlier-save-note')).toBe(status);
    expect(status!.textContent).toBe('');
  }, 30000);

  it.each(['ork', 'rkt', 'cdx1'] as const)('the last write to Same.%s owns the saved snapshot', async format => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const entry = format === 'cdx1' ? 'Save .CDX1' : `Save .${format}`;
    let finish!: (out: SaveOutcome) => void;
    const destination = {};
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await saveAs(host, entry);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Newer work');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: `Same.${format}`, ...{ destination } });
    await saveAs(host, entry);
    window.dispatchEvent(new Event('pagehide'));
    const newer = storedSession()!;
    expect(host.querySelector('[aria-label="Design save status"]')!.textContent).not.toBe('Unsaved changes');
    await act(async () => { finish({ kind: 'saved', name: `Same.${format}`, ...{ destination } }); });
    window.dispatchEvent(new Event('pagehide'));
    const older = storedSession()!;
    if (format === 'ork') expect(older.savedMark).not.toBe(newer.savedMark);
    else {
      expect(newer.lossySaved).toBeDefined();
      // Autosave retains a lossy mark only while it matches the live design.
      expect(older.lossySaved).toBeUndefined();
    }
    expect(host.querySelector('[aria-label="Design save status"]')!.textContent).toBe('Unsaved changes');
    expect(await guarded(host)).toBe(true);
  }, 30000);

  it.each(['ork', 'rkt', 'cdx1'] as const)('S2-1 keeps the newer save to a different folder with basename Rocket.%s', async format => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const entry = format === 'cdx1' ? 'Save .CDX1' : `Save .${format}`;
    let finish!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await saveAs(host, entry);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Newer work');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: `Rocket.${format}`, ...{ destination: {} } });
    await saveAs(host, entry);
    window.dispatchEvent(new Event('pagehide'));
    const newer = storedSession()!;
    await act(async () => { finish({ kind: 'saved', name: `Rocket.${format}`, ...{ destination: {} } }); });
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.savedMark).toBe(newer.savedMark);
    expect(storedSession()!.lossySaved).toEqual(newer.lossySaved);
    expect(host.querySelector('.design-save-status')?.textContent).not.toBe('Unsaved changes');
  }, 30000);

  it.each([['obj', 'Open'], ['glb', 'New'], ['stl', 'Open']])(
    'S2-2/S2-g2 keeps replacement notes after a delayed %s failure and %s', async (ext, replace) => {
      const module = ext === 'obj' ? './services/objExport.js' : ext === 'glb' ? './services/gltfExport.js' : './services/stlExport.js';
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let started!: () => void;
      const loading = new Promise<void>(resolve => { started = resolve; });
      vi.doMock(module, async () => {
        started();
        await gate;
        return Object.defineProperty({}, ext === 'obj' ? 'rocketToObj' : ext === 'glb' ? 'rocketToGlb' : 'piecesToStl', {
          get() { throw new TypeError('Failed to fetch dynamically imported module'); },
        });
      });
      try {
        // Start this mocked import explicitly: under the whole-suite load,
        // Vite's first STL import can otherwise remain queued behind App's
        // other dynamic imports. App still awaits the same unresolved chunk.
        if (ext === 'stl') void import('./services/stlExport.js');
        const host = await mountApp();
        await waitFor(starterStored, 'starter motor');
        await saveAs(host, `Export .${ext}`);
        await loading; // Dec21:S5a-14: wait for the import factory to enter.
        if (replace === 'Open') {
          await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
          await waitFor(() => shownName(host) === RKT_NAME, 'replacement');
        } else await act(async () => { button(host, '✕ New').click(); });
        const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
        if (toggle) await act(async () => { toggle.click(); });
        const notes = host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
        await act(async () => { release(); });
        await waitFor(() => !!host.textContent?.includes('export failed:'), 'export failure');
        expect(host.querySelector('[aria-label="Notices"]')?.textContent ?? '').toBe(notes);
        expect(host.querySelector('.earlier-save-note')?.textContent).toContain('export failed:');
        expect(host.querySelector('.earlier-save-note')?.textContent).toContain('Save this tab’s design as an .ork file');
        expect(host.querySelector('.earlier-save-note')?.textContent).toContain('reload the page');
        expect(host.querySelector('.earlier-save-note')?.textContent).not.toContain('click Reload to finish the update');
      } finally { release(); vi.doUnmock(module); }
    }, 60000,
  );

  it.each(['encode', 'clipboard'].flatMap(stage => ['success', 'failure'].map(outcome => [stage, outcome])))(
    'S2-g2 keeps opened import notes after delayed share %s %s', async (stage, outcome) => {
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const writeText = vi.fn(async () => {
        if (stage === 'clipboard') { await gate; if (outcome === 'failure') throw new Error('clipboard refused'); }
      });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
      const prompt = vi.fn(() => null);
      const previousPrompt = window.prompt;
      Object.defineProperty(window, 'prompt', { configurable: true, value: prompt });
      const real = vi.mocked(encodeShareFragment).getMockImplementation()!;
      if (stage === 'encode') vi.mocked(encodeShareFragment).mockImplementationOnce(async xml => {
        await gate;
        if (outcome === 'failure') throw new Error('encoding refused');
        return real(xml);
      });
      if (stage === 'clipboard' && outcome === 'failure') {
        const writer = vi.mocked(exportOrk).getMockImplementation()!;
        vi.mocked(exportOrk).mockImplementationOnce(data => {
          data.notes?.push('The earlier share could not keep a motor.');
          data.onOmittedMotor?.();
          return writer(data);
        });
      }
      try {
        await saveAs(host, 'Copy share link');
        if (stage === 'clipboard') await waitFor(() => writeText.mock.calls.length > 0, 'clipboard await');
        await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
        await waitFor(() => shownName(host) === RKT_NAME, 'replacement');
        const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
        if (toggle) await act(async () => { toggle.click(); });
        const notes = host.querySelector('[aria-label="Notices"]')!.textContent;
        await act(async () => { release(); });
        await waitFor(() => !!host.querySelector('.earlier-save-note')?.textContent || prompt.mock.calls.length > 0, 'share completion');
        expect(host.querySelector('[aria-label="Notices"]')!.textContent).toBe(notes);
        if (stage === 'clipboard' && outcome === 'failure') {
          expect(prompt).not.toHaveBeenCalled();
          expect(host.querySelector('.earlier-save-note')?.textContent).toMatch(/^An earlier export was stopped because another design was opened\. Nothing was written or copied\./);
        }
        if (stage === 'encode' && outcome === 'success') {
          expect(writeText).not.toHaveBeenCalled();
          expect(host.querySelector('.earlier-save-note')?.textContent).toMatch(/^An earlier export was stopped because another design was opened\. Nothing was written or copied\./);
        }
      } finally {
        release();
        delete (navigator as { clipboard?: unknown }).clipboard;
        Object.defineProperty(window, 'prompt', { configurable: true, value: previousPrompt });
      }
    }, 30000,
  );

  it.each(['New', 'share'])('S2-g4 clears an old Recent caution on %s', async replace => {
    let host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    if (replace === 'share') {
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Earlier unsaved design');
      await unmountAll();
      window.location.hash = await encodeShareFragment(exportOrk({ name: 'Linked', tree: defaultTree() }));
      host = await mountApp();
      await waitFor(() => !!host.querySelector('[aria-label="Open design from link"]'), 'share offer');
    }
    vi.mocked(recentDesigns.rememberRecentDesign).mockResolvedValue('Old file could not be kept in Recent.');
    if (replace === 'share') await act(async () => { button(host, 'Save mine first').click(); });
    else await saveAs(host, 'Save .ork');
    await waitFor(() => !!host.querySelector('.recent-storage-note')?.textContent, 'Recent caution');
    const recentRegion = host.querySelector('.recent-storage-note');
    await act(async () => { button(host, replace === 'New' ? '✕ New' : 'Open “Linked”').click(); });
    await waitFor(() => shownName(host) === (replace === 'New' ? 'New Rocket' : 'Linked'), 'replacement');
    expect(host.querySelector('.recent-storage-note')).toBe(recentRegion);
    expect(recentRegion?.textContent).toBe('');
  }, 30000);

  it('W4-r24 keeps focus in the header when the Recent caution is dismissed', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    vi.mocked(recentDesigns.rememberRecentDesign).mockResolvedValue('The file could not be kept in Recent.');
    await saveAs(host, 'Save .ork');
    await waitFor(() => !!host.querySelector('[aria-label="Dismiss recent storage note"]'), 'Recent caution');
    const dismiss = host.querySelector<HTMLButtonElement>('[aria-label="Dismiss recent storage note"]')!;
    dismiss.focus();
    await act(async () => dismiss.click());
    expect(dismiss.isConnected).toBe(false);
    expect(document.activeElement === button(host, 'Recent…')).toBe(true);
  }, 30000);

  it('S2-g2 keeps import cautions when an autosave recovery picker settles late', async () => {
    let body: ComponentNode = { type: 'bodytube', id: 'original', length: 0.1, outerRadius: 0.01 };
    for (let i = 0; i < 4; i++) body = { type: 'podset', instanceCount: 32, children: [body] };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: { name: 'Over limit', components: [
      { type: 'stage', children: [body] },
    ] }, launch: DEFAULT_CONDITIONS, savedAt: 0 }));
    const host = await mountApp();
    let finish!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { button(host, 'Download the autosaved design').click(); });
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    const discard = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(b => b.textContent?.includes('Discard & open'));
    if (discard) await act(async () => { discard.click(); });
    await waitFor(() => !!host.querySelector('[aria-label="Replace the autosaved design"]'), 'preservation question');
    await act(async () => { button(host.querySelector('[aria-label="Replace the autosaved design"]')!, 'Continue').click(); });
    await waitFor(() => shownName(host) === RKT_NAME, 'replacement');
    const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
    if (toggle) await act(async () => { toggle.click(); });
    const notes = host.querySelector('[aria-label="Notices"]')!.textContent;
    await act(async () => { finish({ kind: 'saved', name: 'Recovered.ork' }); });
    expect(host.querySelector('[aria-label="Notices"]')!.textContent).toBe(notes);
    expect(host.querySelector('.earlier-save-note')?.textContent).toContain('Recovered.ork');
  }, 30000);

  it.each([
    ['downloaded', 'downloaded'], ['saved', 'downloaded'], ['downloaded', 'saved'],
  ] as const)('overlapping %s/%s outcomes with the same name treat downloads separately', async (older, newer) => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let finish!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await saveAs(host, 'Save .ork');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Newer work');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: newer, name: 'Same.ork' });
    await saveAs(host, 'Save .ork');
    await act(async () => { finish({ kind: older, name: 'Same.ork' }); });
    expect(host.querySelector('[aria-label="Design save status"]')!.textContent).toBe('No unsaved changes');
    expect(await guarded(host)).toBe(false);
  }, 30000);

  it.each(['write', 'copy'].flatMap(stage => ['success', 'warning', 'reject'].map(outcome => [stage, outcome])))(
    'Round 3: a delayed Recent %s (%s) preserves the opened design storage note', async (stage, outcome) => {
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      let finishWrite!: (out: SaveOutcome) => void;
      vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve; }));
      let finishCopy!: (note: string | null) => void;
      let failCopy!: (error: Error) => void;
      const copy = new Promise<string | null>((resolve, reject) => { finishCopy = resolve; failCopy = reject; });
      const openedWarning = 'The app could not keep the opened file in Recent.';
      vi.mocked(recentDesigns.rememberRecentDesign).mockImplementation(async name => name === 'Earlier.ork' ? copy : openedWarning);
      await saveAs(host, 'Save .ork');
      if (stage === 'copy') {
        await act(async () => { finishWrite({ kind: 'saved', name: 'Earlier.ork' }); });
        await waitFor(() => vi.mocked(recentDesigns.rememberRecentDesign).mock.calls.some(([name]) => name === 'Earlier.ork'), 'pending save copy');
      }
      await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
      await waitFor(() => shownName(host) === RKT_NAME && !!host.querySelector('.recent-storage-note')?.textContent, 'opened design warning');
      const before = host.querySelector('.recent-storage-note')!.textContent;
      if (stage === 'write') await act(async () => { finishWrite({ kind: 'saved', name: 'Earlier.ork' }); });
      await waitFor(() => vi.mocked(recentDesigns.rememberRecentDesign).mock.calls.some(([name]) => name === 'Earlier.ork'), 'save copy');
      await act(async () => {
        if (outcome === 'reject') failCopy(new Error('storage blocked'));
        else finishCopy(outcome === 'warning' ? 'The app could not keep a copy in Recent.' : null);
      });
      expect(host.querySelector('.recent-storage-note')!.textContent).toBe(before);
      if (outcome !== 'success') {
        const receipt = host.querySelector('.earlier-save-note')!;
        expect(receipt.textContent).toContain('Earlier.ork');
        expect(receipt.textContent).toContain('could not keep a copy in Recent');
        expect(receipt.textContent).toContain('Caution:');
      }
    }, 30000);

  it('a delayed omitted-motor receipt retains its caution tier without loss lines', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const real = vi.mocked(exportOrk).getMockImplementation()!;
    vi.mocked(exportOrk).mockImplementationOnce(data => { data.onOmittedMotor?.(); return real(data); });
    let finish!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await saveAs(host, 'Save .ork');
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    await waitFor(() => shownName(host) === RKT_NAME, 'opened design');
    await act(async () => { finish({ kind: 'saved', name: 'Omitted.ork' }); });
    expect(host.querySelector('.earlier-save-note')?.textContent).toContain('Caution:');
    expect(host.querySelector('.earlier-save-note')?.textContent).toContain('Omitted.ork');
  }, 30000);

  it.each(['Folder unavailable', ''])('Dec21:S1d-g6 a plain delayed receipt cannot replace a fallback warning (%j)', async reason => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const finishes: ((out: SaveOutcome) => void)[] = [];
    for (let i = 0; i < 2; i++) {
      vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finishes.push(resolve); }));
      await saveAs(host, 'Save .ork');
    }
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    await waitFor(() => shownName(host) === RKT_NAME, 'opened design');
    await act(async () => { finishes[0]!({ kind: 'downloaded', name: 'Fallback.ork', fellBack: reason }); });
    const warning = host.querySelector('.earlier-save-note')!.textContent;
    await act(async () => { finishes[1]!({ kind: 'saved', name: 'Plain.ork' }); });
    expect(host.querySelector('.earlier-save-note')!.textContent).toBe(warning);
    expect(warning).toContain('Caution:');
    expect(warning).toContain("your browser's download folder instead");
    await act(async () => { button(host.querySelector('.earlier-save-note')!, 'Dismiss').click(); });
    expect(host.querySelector('.earlier-save-note')?.textContent).toContain('Plain.ork');
  }, 30000);

  it('shares fp1 across Batch after choosing None, native Save and /describe', async () => {
    const input = new Uint8Array(readFileSync(join(here, 'services', '__fixtures__', 'reference.ork')));
    const original = await describeFile(input, 'reference.ork');
    expect(original.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await pick(host, new File([input], 'reference.ork'));
    await waitFor(() => shownName(host) === 'Reference Rocket', 'the reference design');
    await openTab(host, 'Motors & Configuration');
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    const none = [...chooser.options].find(option => option.textContent === 'None (no motors)')!;
    await waitFor(() => !chooser.disabled && chooser.value !== none.value, 'the saved configuration');
    await chooseConfiguration(host, none.value);
    await waitFor(() => !chooser.disabled && chooser.value === none.value, 'None to settle');

    const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockResolvedValue({ stopped: false, rows: [] });
    await act(async () => button(host, 'Batch simulate motors').click());
    const batch = host.querySelector('[aria-label="Batch simulate motors"]')!;
    await act(async () => button(batch, 'Simulate').click());
    expect(sweep).toHaveBeenCalledOnce();
    const batchHash = await sweep.mock.calls[0]![1].designFingerprint;
    expect(batchHash).toBe(original.designFingerprint);
    await act(async () => button(batch, 'Close').click());

    await saveAs(host, 'Save .ork');
    await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'the saved file');
    const saved = vi.mocked(saveFile).mock.calls[0]![0] as Blob;
    const described = await describeFile(new Uint8Array(await saved.arrayBuffer()), 'saved.ork');
    expect(described.designFingerprint).toBe(batchHash);
  }, 30000);

  it('hashes a live nozzle exit masked by a saved C6 configuration under None', async () => {
    const tree = defaultTree();
    const stage = tree.components[0]!;
    stage.nozzleExitDiameter = 0.012;
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const saved: SavedConfig = { id: 'C6', name: 'Saved C6', isDefault: true,
      motors: { [motorMounts(tree)[0]!.id!]: motor }, nozzles: { [stage.id!]: 0.012 } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
      savedConfigs: [saved], activeConfigId: null, configLayers: 1, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    expect(chooser.selectedOptions[0]?.textContent).toBe('None (no motors)');

    const sweep = vi.spyOn(batchSweep, 'runBatchSweep').mockResolvedValue({ stopped: false, rows: [] });
    const hashBatch = async () => {
      await act(async () => button(host, 'Batch simulate motors').click());
      const batch = host.querySelector('[aria-label="Batch simulate motors"]')!;
      await act(async () => button(batch, 'Simulate').click());
      const hash = await sweep.mock.lastCall?.[1].designFingerprint;
      expect(hash).toMatch(/^fp1:[a-f0-9]{64}$/);
      await act(async () => button(batch, 'Close').click());
      return hash;
    };
    const saveAndDescribe = async () => {
      vi.mocked(saveFile).mockClear();
      await saveAs(host, 'Save .ork');
      await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'native Save');
      const file = vi.mocked(saveFile).mock.lastCall![0] as Blob;
      return new Uint8Array(await file.arrayBuffer());
    };
    const twelve = await hashBatch();
    expect((await describeFile(await saveAndDescribe(), 'saved.ork')).designFingerprint).toBe(twelve);

    await type(input(host, 'Nozzle exit diameter for Sustainer'), '8');
    const eight = await hashBatch();
    expect(eight).not.toBe(twelve);

    // The saved row and the detached working value travel in separate configurations.
    const data = await saveAndDescribe();
    const reopened = importOrk(data);
    expect(reopened.tree.components[0]!.nozzleExitDiameter).toBe(0.008);
    expect(reopened.configs).toHaveLength(2);
    expect(reopened.configs[0]?.nozzles?.[reopened.tree.components[0]!.id!]).toBe(0.012);
    const described = await describeFile(data, 'saved.ork');
    expect(host.querySelector('[aria-label="Notices"]')?.textContent ?? '').not.toContain('Nozzle exit diameters differ');
    expect(described.designFingerprint).toBe(eight);
    expect(described.designFingerprint).not.toBe(twelve);
  }, 30000);

  it('W2-s keeps both Batch folder fallbacks after Batch closes and another design opens', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await act(async () => button(host, 'Launch').click());
    const storedRuns = () => JSON.parse(localStorage.getItem('online-openrocket.sim-runs.v1') ?? '[]') as SimRun[];
    await waitFor(() => storedRuns().length === 1, 'a fixture flight for the Batch table');
    const [flight] = storedRuns();
    const entry = MOTOR_DB.find(m => m.diameter === 18)!;
    vi.spyOn(batchSweep, 'runBatchSweep').mockResolvedValue({ stopped: false, rows: [
      { key: entry.motorId, entry, label: entry.designation, combo: false, run: { ...flight!, id: 'batch-export-fixture' } },
    ] });
    await openTab(host, 'Motors & Configuration');
    await act(async () => button(host, 'Batch simulate motors').click());
    const batch = host.querySelector('[aria-label="Batch simulate motors"]')!;
    await act(async () => button(batch, 'Simulate').click());
    await waitFor(() => [...batch.querySelectorAll('button')].some(b => b.textContent === '⬇ CSV'), 'Batch export buttons');
    const writes: ((error: Error) => void)[] = [];
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('showSaveFilePicker', vi.fn(async ({ suggestedName }: { suggestedName: string }) => ({
      name: suggestedName, createWritable: async () => ({
        write: () => new Promise<void>((_resolve, reject) => { writes.push(reject); }),
        close: async () => {},
      }),
    })));
    const downloads = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await act(async () => { button(batch, '⬇ CSV').click(); button(batch, '⬇ XLSX').click(); });
    expect(writes).toHaveLength(2);
    await act(async () => button(batch, 'Close').click());
    expect(host.contains(batch)).toBe(false);
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    const discard = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Open without saving'));
    if (discard) await act(async () => discard.click());
    await waitFor(() => shownName(host) === RKT_NAME, 'opened design');
    await act(async () => {
      writes[0]!(new Error('CSV folder unavailable'));
      writes[1]!(new Error('XLSX folder unavailable'));
    });
    expect(downloads).toHaveBeenCalledTimes(2);
    const receipt = host.querySelector('.earlier-save-note')!;
    expect(receipt.textContent).toMatch(/CSV folder unavailable.*\.csv/);
    await act(async () => button(receipt, 'Dismiss').click());
    expect(receipt.textContent).toMatch(/XLSX folder unavailable.*\.xlsx/);
    await act(async () => button(receipt, 'Dismiss').click());
    expect(receipt.textContent).toBe('');
  }, 30000);

  it.each(['obj', 'glb', 'stl'] as const)('Dec21:V257-2 / Dec21:S5a-14 cancels a delayed %s export after opening another design', async ext => {
    const module = ext === 'obj' ? './services/objExport.js' : ext === 'glb' ? './services/gltfExport.js' : './services/stlExport.js';
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const loading = new Promise<void>(resolve => { started = resolve; });
    const convert = vi.fn((_geometry: unknown, _name: string) => ext === 'obj' ? 'geometry' : new Uint8Array([1, 2, 3]));
    vi.doMock(module, async () => {
      started();
      await gate;
      return ext === 'obj' ? { rocketToObj: convert }
        : ext === 'glb' ? { rocketToGlb: async (tree: RocketTree, name: string) => convert(tree, name) } : { piecesToStl: convert };
    });
    try {
      // Prime the STL converter's mocked chunk so Vite can start it before save.
      if (ext === 'stl') void import('./services/stlExport.js');
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      await saveAs(host, `Export .${ext}`);
      await loading;
      expect(saveFile).not.toHaveBeenCalled();
      await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
      await waitFor(() => shownName(host) === RKT_NAME, 'opened design');
      const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
      if (toggle) await act(async () => { toggle.click(); });
      const before = host.querySelector('[aria-label="Notices"]')!.textContent;
      expect(before).toContain(`Loaded “${RKT_NAME}”.`);
      await act(async () => { release(); });
      await waitFor(() => !!host.querySelector('.earlier-save-note')?.textContent, 'cancelled geometry export');
      expect(convert).toHaveBeenCalledOnce();
      expect(saveFile).not.toHaveBeenCalled();
      expect(host.querySelector('[aria-label="Notices"]')!.textContent).toBe(before);
      expect(host.querySelector('.earlier-save-note')?.textContent).toMatch(/^An earlier export was stopped because another design was opened\. Nothing was written or copied\./);
      expect(host.querySelector('.design-file-name')?.textContent).toContain('Replacement.rkt');
    } finally { release(); vi.doUnmock(module); }
  }, 60000);

  it.each(['Save .ork', 'Save .rkt', 'Save .CDX1', 'Export .csv'].flatMap(entry =>
    ['Open', 'New'].flatMap(replacement =>
      ['saved', 'downloaded', 'fallback', 'cancelled'].map(outcome => [entry, replacement, outcome]))))(
    'S2-1: deferred %s cannot rename or mark a replacement after %s (%s)', async (entry, replacement, outcome) => {
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      let finish!: (out: SaveOutcome) => void;
      vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await saveAs(host, entry);
      expect(finish).toBeTypeOf('function');
      if (replacement === 'Open') {
        await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
        await waitFor(() => shownName(host) === RKT_NAME, 'replacement open');
      } else {
        await act(async () => { button(host, '✕ New').click(); });
      }
      window.dispatchEvent(new Event('pagehide'));
      const before = storedSession()!;
      const label = host.querySelector('.design-file-name')!.textContent;
      const importNotes = async () => {
        const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
        if (toggle) await act(async () => { toggle.click(); });
        return host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
      };
      let notesBefore = '';
      if (replacement === 'Open') {
        notesBefore = await importNotes();
        expect(notesBefore).toContain(`Loaded “${RKT_NAME}”.`);
        expect(notesBefore).toContain('No launch site was taken from this record');
        expect(notesBefore).toContain('settings you had');
      }
      const result: SaveOutcome = outcome === 'cancelled' ? { kind: 'cancelled' }
        : outcome === 'saved' ? { kind: 'saved', name: 'Obsolete.ork' }
        : { kind: 'downloaded', name: 'Obsolete.ork', ...(outcome === 'fallback' ? { fellBack: 'Folder unavailable' } : {}) };
      await act(async () => { finish(result); });
      window.dispatchEvent(new Event('pagehide'));
      expect(host.querySelector('.design-file-name')!.textContent).toBe(label);
      expect(storedSession()!.savedMark).toBe(before.savedMark);
      expect(storedSession()!.lossySaved).toEqual(before.lossySaved);
      expect(storedSession()!.designFile).toEqual(before.designFile);
      expect(host.querySelector('[aria-label="Design save status"]')!.textContent).toBe('No unsaved changes');
      if (replacement === 'Open') {
        expect(await importNotes()).toBe(notesBefore);
        expect(await importNotes()).not.toContain('Obsolete.ork');
      }
      const receipt = host.querySelector('.earlier-save-note');
      if (outcome === 'cancelled') expect(receipt?.textContent).toBe('');
      else {
        expect(receipt?.getAttribute('role')).toBe('status');
        expect(receipt?.textContent).toContain('Obsolete.ork');
        if (outcome !== 'saved') expect(receipt?.textContent).toContain("your browser's download folder");
        if (outcome === 'fallback') {
          expect(receipt?.textContent).toContain("Couldn't write to the folder you chose (Folder unavailable)");
          expect(receipt?.textContent).toContain('Caution:');
        }
        await act(async () => { button(receipt!, 'Dismiss').click(); });
        expect(host.querySelector('.earlier-save-note')).toBe(receipt);
        expect(receipt!.textContent).toBe('');
        if (replacement === 'Open') expect(await importNotes()).toBe(notesBefore);
      }
    }, 30000);

  it.each(['Save .ork', 'Save .rkt', 'Save .CDX1'].flatMap(entry =>
    ['cancelled', 'throws'].map(outcome => [entry, outcome])))(
    'S2-1 Round 1: a newer %s that %s cannot supersede a successful deferred .ork', async (entry, outcome) => {
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Work to save');
      expect(host.querySelector('[aria-label="Design save status"]')!.textContent).toBe('Unsaved changes');
      let finish!: (out: SaveOutcome) => void;
      vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await saveAs(host, 'Save .ork');
      expect(finish).toBeTypeOf('function');
      if (outcome === 'cancelled') vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'cancelled' });
      else vi.mocked(saveFile).mockRejectedValueOnce(new Error('Newer save failed'));
      await saveAs(host, entry);
      expect(vi.mocked(saveFile)).toHaveBeenCalledTimes(2);
      await act(async () => { finish({ kind: 'saved', name: 'Successful.ork' }); });
      expect(host.querySelector('.design-file-name')!.textContent).toBe('Successful.ork');
      expect(host.querySelector('[aria-label="Design save status"]')!.textContent).toBe('No unsaved changes');
      window.dispatchEvent(new Event('pagehide'));
      expect(storedSession()!.designFile).toMatchObject({ name: 'Successful.ork', format: 'ork' });
      expect(storedSession()!.lossySaved ?? null).toBeNull();
      expect(await guarded(host)).toBe(false);
    }, 30000);

  it.each(['rkt', 'cdx1'].flatMap(format =>
    ['cancelled', 'saved'].map(outcome => [format, outcome])))(
    'S2-1 Round 1: .%s bookkeeping survives an overlapping %s save', async (format, outcome) => {
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Work to save');
      const entry = format === 'rkt' ? 'Save .rkt' : 'Save .CDX1';
      let finish!: (out: SaveOutcome) => void;
      vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await saveAs(host, outcome === 'cancelled' ? entry : 'Save .ork');
      const name = `Successful.${format}`;
      vi.mocked(saveFile).mockResolvedValueOnce(outcome === 'cancelled'
        ? { kind: 'cancelled' } : { kind: 'saved', name });
      await saveAs(host, outcome === 'cancelled' ? 'Save .ork' : entry);
      expect(vi.mocked(saveFile)).toHaveBeenCalledTimes(2);
      await act(async () => { finish({ kind: 'saved', name: outcome === 'cancelled' ? name : 'Obsolete.ork' }); });
      expect(host.querySelector('.design-file-name')!.textContent).toContain(name);
      const status = host.querySelector('[aria-label="Design save status"]')!.textContent;
      expect(status).toMatch(format === 'rkt' ? /^Saved as \.rkt/ : /^Saved as \.CDX1/);
      window.dispatchEvent(new Event('pagehide'));
      expect(storedSession()!.designFile).toMatchObject({ name, format });
      expect(storedSession()!.lossySaved).toMatchObject({ format });
      expect(await guarded(host, { allowLossySaved: true })).toBe(outcome !== 'saved');
    }, 30000);

  it.each(['Save .ork', 'Save .rkt', 'Save .CDX1'])(
    'S2-1: an older deferred %s cannot overwrite a newer save of edited work', async entry => {
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      let finish!: (out: SaveOutcome) => void;
      vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await saveAs(host, entry);
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Newer work');
      vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: 'Latest.ork' });
      await saveAs(host, 'Save .ork');
      window.dispatchEvent(new Event('pagehide'));
      const before = storedSession()!;
      await act(async () => { finish({ kind: 'saved', name: 'Obsolete.ork' }); });
      window.dispatchEvent(new Event('pagehide'));
      expect(storedSession()!.designFile).toEqual(before.designFile);
      expect(storedSession()!.savedMark).toBe(before.savedMark);
      expect(storedSession()!.lossySaved).toEqual(before.lossySaved);
      expect(host.querySelector('[aria-label="Design save status"]')!.textContent).toBe('No unsaved changes');
    }, 30000);

  it('S2-g1: New from detached settings stays saved after switching away and back', async () => {
    const tree = defaultTree();
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const motors = { [motorMounts(tree)[0]!.id!]: motor };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: motors, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      configLayers: 1, activeConfigId: null,
      detachedOverrides: { deployments: { removed: { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 } } },
      savedConfigs: [{ id: 'B', name: 'Other', isDefault: false, motors }],
    }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await act(async () => { button(host, '+ New from loaded motors').click(); });
    window.dispatchEvent(new Event('pagehide'));
    const id = storedSession()!.activeConfigId!;
    expect(storedSession()!.detachedOverrides).toEqual({});
    await saveAs(host, 'Save .ork');
    await chooseConfiguration(host, 'B');
    await chooseConfiguration(host, id);
    expect(host.querySelector('[aria-label="Design save status"]')!.textContent).toBe('No unsaved changes');
  }, 30000);

  it('S2-g2: name and provenance edits keep the completed stability range and its physics input', async () => {
    const tree: FlightTree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    tree.ignitionDefaults = { [mount]: { event: 'launch', delay: 0.4 } };
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: { [mount]: motor }, launch: DEFAULT_CONDITIONS,
      configLayers: 1, savedConfigs: [], activeConfigId: null, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const requests: StabilityRangeInput[] = [];
    class RangeWorker {
      onmessage?: (event: { data: unknown }) => void;
      terminate() {}
      postMessage(message: { id: number; input?: StabilityRangeInput }) {
        if (!message.input) return;
        requests.push(message.input);
        this.onmessage?.({ data: { id: message.id, result: {
          cases: [], min: null, max: null, complete: true, builds: 1,
        } } });
      }
    }
    vi.stubGlobal('Worker', RangeWorker);
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const range = () => host.querySelector('.config-stability-range')!;
    await waitFor(() => range().querySelector('details')?.getAttribute('aria-busy') === 'false', 'completed range');
    const count = requests.length;
    const physics = requests.at(-1)!;
    expect(Object.keys(physics.tree).sort()).toEqual(['components', 'ignitionDefaults']);
    expect((physics.tree as FlightTree).ignitionDefaults).toEqual(tree.ignitionDefaults);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Cosmetic name');
    await type(input(host, 'Designer'), 'Designer');
    await type(input(host, 'Kit name'), 'Kit');
    const comments = host.querySelector<HTMLTextAreaElement>('.design-notes textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(comments, 'Comments');
      comments.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(range().querySelector('details')!.getAttribute('aria-busy')).toBe('false');
    await settle(300);
    expect(requests).toHaveLength(count);
    expect(requests.at(-1)).toBe(physics);
    await openTab(host, 'Motors & Configuration');
    const beforeIgnitionEdit = requests.length;
    await type(input(host, 'Ignition delay for'), '0.8');
    await act(async () => { input(host, 'Ignition delay for').dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    await openTab(host, 'Design');
    await waitFor(() => requests.length > beforeIgnitionEdit, 'range after ignition edit');
    const changed = requests.at(-1)!;
    expect(changed.tree.components).toBe(physics.tree.components);
    expect((changed.tree as FlightTree).ignitionDefaults).toEqual({ [mount]: { event: 'launch', delay: 0.8 } });
  }, 30000);

  it('S2-g4: App hashes an edited design snapshot once for both save status and dirty state', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const hash = vi.spyOn(dirtyState, 'designFingerprint');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'One hash');
    expect(hash).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[aria-label="Design save status"]')!.textContent).toBe('Unsaved changes');
  }, 30000);

  it('S2-g5: a winning Open clears the old session time-step migration caution', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree: defaultTree(), mountMotors: {}, savedConfigs: [], activeConfigId: null,
      launch: { ...DEFAULT_CONDITIONS, timeStepS: 0.01 }, appVersion: '0.070', savedAt: Date.now(),
    }));
    const host = await mountApp();
    const oldNotice = 'Your saved session had a finer simulation time step setting';
    expect(host.textContent).toContain(oldNotice);
    await pick(host, new File([fixture(RKT)], 'Replacement.rkt'));
    const discard = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Open without saving'));
    if (discard) await act(async () => { discard.click(); });
    await waitFor(() => shownName(host) === RKT_NAME, 'replacement open');
    const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle');
    if (toggle?.getAttribute('aria-expanded') === 'false') await act(async () => { toggle.click(); });
    expect(host.textContent).not.toContain(oldNotice);
  }, 30000);

  it('S2-3: rolling the Motors view reuses the already synchronized configurations', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await openTab(host, 'Motors & Configuration');
    await act(async () => { button(host, '+ New from loaded motors').click(); });
    const sync = vi.spyOn(configSync, 'syncActiveConfig');
    const card = vi.spyOn(treeModel, 'autoDelayBox');
    const stage = vi.spyOn(treeModel, 'stageIndexOf');
    await type(input(host, "Roll the view about the rocket's long axis"), '30');
    expect(sync).not.toHaveBeenCalled();
    expect(card).not.toHaveBeenCalled();
    expect(stage).not.toHaveBeenCalled();
  }, 30000);
});

describe('flight configuration editing in App', () => {
  it('CFG-1b Delete then None clears unresolved working motors from the saved file', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const refs = { [mount]: { designation: 'ZQ9999X', manufacturer: 'AeroTech', diameter: 0.018, length: 0.07, delay: 6 } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: {}, unmatchedRefs: refs, launch: DEFAULT_CONDITIONS,
      appVersion: APP_VERSION, savedAt: Date.now(), activeConfigId: 'unresolved',
      savedConfigs: [
        { id: 'unresolved', name: 'Unresolved', isDefault: true, motors: {}, unmatchedRefs: refs },
        { id: 'empty', name: 'Empty', isDefault: false, motors: {} },
      ],
    }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await press(host, 'Delete Unresolved');
    await press(host, 'Confirm delete Unresolved');
    flush();
    expect(storedSession()!.unmatchedRefs).toEqual(refs);
    expect(storedSession()!.savedConfigs).toHaveLength(1);
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    expect(chooser.value).toBe('__working__');
    await chooseConfiguration(host, '');
    flush();
    expect(chooser.value).toBe('');
    expect(storedSession()!.unmatchedRefs).toEqual({});
    await saveAs(host, 'Save .ork');
    const xml = lastSaveXml();
    expect(xml).not.toContain('ZQ9999X');
    const reopened = importOrk(xml);
    expect(reopened.configs).toHaveLength(1);
    expect(reopened.configs[0]!.motors).toEqual({});
  });

  const press = async (host: HTMLElement, label: string) => {
    const b = [...host.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === label
      || el.getAttribute('aria-label')?.startsWith(`${label} — configuration `));
    expect(b, label).toBeDefined();
    await act(async () => { b!.click(); });
  };
  const enter = async (host: HTMLElement, value: string) => {
    const el = input(host, 'Rename ');
    await type(el, value);
    await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  };
  const flush = () => window.dispatchEvent(new Event('pagehide'));

  it.each(['undo', 'redo', 'delete active', 'delete inactive'] as const)(
    'round 4: scale companions stay consistent after configuration actions (%s)', async action => {
      const tree = defaultTree();
      const stage = tree.components[0]!;
      const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
      const motors = { [motorMounts(tree)[0]!.id!]: c6 };
      Object.assign(stage, { overrideMass: 3, overrideCGX: 0.8 });
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        tree, mountMotors: motors, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
        activeConfigId: 'A', savedConfigs: ['A', 'B'].map((id, i) => ({
          id, name: id, isDefault: i === 0, motors,
          stageMassOverrides: { [stage.id!]: { overrideMass: 3 + i, overrideCGX: 0.8 } },
        })),
      }));
      const host = await mountApp();
      if (action === 'delete inactive') {
        await openTab(host, 'Motors & Configuration');
        await chooseConfiguration(host, 'B');
        await openTab(host, 'Design');
      }
      await act(async () => { button(host, 'Scale').click(); });
      await type(document.getElementById('scale-factor') as HTMLInputElement, '2');
      await act(async () => { button(document, 'Scale to 200').click(); });
      const key = async (redo = false) => act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: redo }));
      });
      flush();
      expect(storedSession()!.tree.components[0]!.overrideMass).toBe(action === 'delete inactive' ? 32 : 24);
      if (action === 'redo') await key();
      await openTab(host, 'Motors & Configuration');
      if (action.startsWith('delete')) {
        const id = action === 'delete active' ? 'A' : 'B';
        const position = id === 'A' ? 1 : 2;
        await press(host, `Delete ${id} — configuration ${position}`);
        await press(host, `Confirm delete ${id} — configuration ${position}`);
        await key();
        flush();
        expect(storedSession()!.tree.components[0]!.overrideMass).toBe(id === 'B' ? 4 : 3);
        expect(storedSession()!.savedConfigs!.map(c => c.id)).toEqual([id === 'A' ? 'B' : 'A']);
        expect(storedSession()!.savedConfigs![0]!.stageMassOverrides![stage.id!]!.overrideMass)
          .toBe(id === 'A' ? 4 : 3);
        expect(storedSession()!.activeConfigId).toBeNull();
        await key(true);
        flush();
        expect(storedSession()!.tree.components[0]!.overrideMass).toBe(action === 'delete inactive' ? 32 : 24);
        expect(storedSession()!.savedConfigs![0]!.stageMassOverrides![stage.id!]!.overrideMass)
          .toBe(id === 'A' ? 32 : 24);
      } else {
        for (const name of ['C', 'D']) {
          await act(async () => { button(host, '+ New from loaded motors').click(); });
          await enter(host, name);
        }
        flush();
        const before = storedSession()!;
        await key();
        flush();
        expect(storedSession()!.tree).toEqual(before.tree);
        expect(storedSession()!.savedConfigs).toEqual(before.savedConfigs);
        await key(true);
        flush();
        expect(storedSession()!.tree).toEqual(before.tree);
        expect(storedSession()!.savedConfigs).toEqual(before.savedConfigs);
        expect(button(host, '↩ Undo').disabled).toBe(true);
        expect(button(host, '↪ Redo').disabled).toBe(true);
        await chooseConfiguration(host, 'C');
        flush();
        const expected = action === 'redo' ? { overrideMass: 3, overrideCGX: 0.8 }
          : { overrideMass: 24, overrideCGX: 1.6 };
        expect(storedSession()!.tree.components[0]).toMatchObject(expected);
        await saveAs(host, 'Save .ork');
        const reopened = importOrk(lastSaveXml());
        expect(reopened.tree.components[0]).toMatchObject(expected);
        expect(reopened.configs.find(c => c.name === 'C')!.stageMassOverrides![reopened.tree.components[0]!.id!])
          .toEqual(expected);
      }
    }, 30000);

  it.each(['Open', 'share link', 'New'] as const)(
    'round 4: %s clears a pending configuration deletion', async replacement => {
      const tree = defaultTree();
      const configs: SavedConfig[] = [{ id: 'reused-id', name: 'A', isDefault: true, motors: {} }];
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        tree, mountMotors: {}, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
        activeConfigId: 'reused-id', savedConfigs: configs,
        designFile: { name: 'Previous.ork', via: 'opened' },
      }));
      const xml = exportOrk({ name: 'Replacement', tree: { ...tree, name: 'Replacement' },
        configs: configs.map(c => ({ ...c, motors: {} })) });
      let release: (() => void) | undefined;
      if (replacement === 'share link') {
        window.location.hash = (await encodeShareFragment(xml)).replace(/^#/, '');
        const gate = new Promise<void>(resolve => { release = resolve; });
        vi.mocked(decodeShareFragment).mockImplementationOnce(async () => { await gate; return xml; });
      }
      const host = await mountApp();
      if (replacement !== 'share link') await saveAs(host, 'Save .ork');
      await openTab(host, 'Motors & Configuration');
      await press(host, 'Delete A — configuration 1');
      expect(host.querySelector('[aria-label^="Confirm delete"]')).toBeTruthy();
      if (replacement === 'Open') {
        await pick(host, new File([xml], 'replacement.ork'));
        await waitFor(() => shownName(host) === 'Replacement', 'replacement file');
      } else if (replacement === 'share link') {
        expect(host.querySelector('.design-file-name')?.textContent).toBe('Previous.ork');
        await act(async () => { release!(); });
        await waitFor(() => host.textContent?.includes('This link opens') === true, 'share offer');
        await act(async () => { button(document, 'Open “Replacement”').click(); });
        await waitFor(() => shownName(host) === 'Replacement', 'replacement link');
        expect(host.querySelector('.design-file-name')?.textContent).toBe('Not saved to a file');
        expect(document.title).toBe('Replacement — MMRocket Sim');
      } else {
        await openTab(host, 'Design');
        await act(async () => { button(host, '✕ New').click(); });
        await openTab(host, 'Motors & Configuration');
      }
      expect(host.querySelector('[aria-label^="Confirm delete"]')).toBeNull();
      expect(host.querySelector('.config-panel input')).toBeNull();
      flush();
      expect(storedSession()!.savedConfigs).toHaveLength(replacement === 'New' ? 0 : 1);
    }, 30000);

  it('round 7: a dry App save reopens empty and two Creates produce exactly two configurations', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await act(async () => { button(host, 'Unload').click(); });
    await saveAs(host, 'Save .ork');
    const dry = lastSaveXml();
    expect(dry.match(/<motorconfiguration /g)).toHaveLength(1);
    expect(dry.match(/<simulation /g)).toHaveLength(1);
    expect(importOrk(dry).configs).toEqual([]);
    await pick(host, new File([dry], 'dry.ork'));
    await openTab(host, 'Motors & Configuration');
    flush();
    expect(storedSession()!.savedConfigs).toEqual([]);
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!.value).toBe('');
    for (const designation of ['C6', 'B6']) {
      await act(async () => { button(host, 'Browse motors').click(); });
      await type(input(host, 'Search motor designation'), designation);
      const row = () => [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')].find(tr =>
        tr.cells[1]?.textContent === 'Estes' && tr.cells[0]?.textContent?.trim() === designation);
      await waitFor(() => !!row(), 'catalogue row');
      await act(async () => { row()!.click(); });
      await act(async () => { button(host, 'Load motor').click(); });
      await waitFor(() => { flush(); return Object.values(storedSession()!.mountMotors ?? {}).some(m => m.spec.designation === designation); }, 'chosen motor');
      await act(async () => { button(host, '+ New from loaded motors').click(); });
      await act(async () => { input(host, 'Rename ').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    }
    flush();
    expect(storedSession()!.savedConfigs).toHaveLength(2);
    await saveAs(host, 'Save .ork');
    const reopened = importOrk(lastSaveXml());
    expect(reopened.configs.map(c => Object.values(c.motors).map(m => m.designation))).toEqual([['C6'], ['B6']]);
    expect(reopened.chosenConfigId).toBe(storedSession()!.activeConfigId);
  }, 30000);

  it('untouched Create editor preserves its notice; unchanged rename stays saved; delete and unload preserve focus', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await openTab(host, 'Motors & Configuration');
    await act(async () => { button(host, '+ New from loaded motors').click(); });
    await act(async () => { input(host, 'Rename ').blur(); });
    expect(host.textContent).toContain('New flight configuration created from the loaded motors.');
    expect(host.textContent).not.toContain('Flight configuration renamed.');
    await saveAs(host, 'Save .ork');
    const note = host.querySelector('.file-note')?.textContent;
    const rename = host.querySelector<HTMLButtonElement>('button[aria-label^="Rename "]')!;
    await act(async () => rename.click());
    await enter(host, '   ');
    expect(host.querySelector('.file-note')?.textContent).toBe(note);
    expect(host.textContent).not.toContain('Flight configuration renamed.');
    // The actual unsaved-work guard must see this as saved. It starts New,
    // so check that last, after the independent focus regression below.
    flush();
    const saved = storedSession()!;
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label^="Delete "]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label^="Confirm delete "]')!.click(); });
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    expect(document.activeElement === chooser).toBe(true);
    act(() => {
      chooser.value = '';
      chooser.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await waitFor(() => !chooser.disabled, 'unload to settle');
    expect(chooser.value).toBe('');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Sort configurations');
    expect(document.activeElement?.isConnected).toBe(true);
    await unmountAll();
    localStorage.setItem(SESSION_KEY, JSON.stringify(saved));
    const restored = await mountApp();
    await saveAs(restored, 'Save .ork');
    await openTab(restored, 'Motors & Configuration');
    await act(async () => { restored.querySelector<HTMLButtonElement>('button[aria-label^="Rename "]')!.click(); });
    await enter(restored, '   ');
    await openTab(restored, 'Design');
    expect(await guarded(restored)).toBe(false);
  }, 30000);

  it.each([
    ['Motors & Configuration', 'select[aria-label="Sort configurations"]'],
    ['Fly', 'button.fly-motor'],
  ] as const)('W4-r44 hands off a focused %s configuration chooser while unloading a settled motor', async (tab, destination) => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await openTab(host, tab);
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    await waitFor(() => !chooser.disabled, 'configuration chooser to settle');
    const empty = [...chooser.options].find(option => option.textContent === 'None (no motors)')!;
    expect(chooser.value).not.toBe(empty.value);
    chooser.focus();
    expect(document.activeElement === chooser).toBe(true);
    act(() => {
      chooser.value = empty.value;
      chooser.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(chooser.disabled).toBe(true);
    expect(document.activeElement === host.querySelector(destination)).toBe(true);
    await waitFor(() => !chooser.disabled, 'unload to settle');
    expect(chooser.value).toBe(empty.value);
    expect(document.activeElement === host.querySelector(destination)).toBe(true);
  }, 30000);

  it('create, rename and delete each guard unsaved work; autosave, share and .ork retain the new row', async () => {
    let host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveAs(host, 'Save .ork');
    await openTab(host, 'Motors & Configuration');
    expect(host.querySelector('.config-panel')).not.toBeNull();
    await act(async () => { button(host, '+ New from loaded motors').click(); });
    expect(document.activeElement).toBe(input(host, 'Rename '));
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    flush();
    const id = storedSession()!.activeConfigId!;
    expect(storedSession()!.savedConfigs).toHaveLength(1);
    expect(storedSession()!.savedConfigs![0]!.name).toBeNull();
    await openTab(host, 'Design');
    expect(await guarded(host)).toBe(true);
    await saveAs(host, 'Save .ork');
    await openTab(host, 'Motors & Configuration');
    const rename = [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label')?.startsWith('Rename '))!;
    await act(async () => { rename.click(); });
    const name = 'Club <field> & "Été"';
    await enter(host, name);
    await openTab(host, 'Design');
    expect(await guarded(host)).toBe(true);
    await saveAs(host, 'Save .ork');
    const xml = lastSaveXml();
    expect(importOrk(xml).configs).toMatchObject([{ id, name, isDefault: true }]);
    const writeText = vi.fn(async (_url: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      await saveAs(host, 'Copy share link');
      await waitFor(() => writeText.mock.calls.length > 0, 'share link');
      const url = writeText.mock.calls[0]![0];
      const shared = importOrk(await decodeShareFragment(new URL(url).hash));
      expect(shared.configs).toMatchObject([{ id, name, isDefault: true }]);
    } finally { delete (navigator as { clipboard?: unknown }).clipboard; }
    await unmountAll();
    host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!.selectedOptions[0]!.textContent).toContain(name);
    flush();
    const before = storedSession()!;
    await press(host, `Delete ${name} — configuration 1`);
    await press(host, `Confirm delete ${name} — configuration 1`);
    flush();
    const after = storedSession()!;
    expect(after.savedConfigs).toEqual([]);
    expect(after.activeConfigId).toBeNull();
    expect(after.mountMotors).toEqual(before.mountMotors);
    expect(after.tree).toEqual(before.tree);
    expect(after.launch).toEqual(before.launch);
    expect(after.unmatchedRefs).toEqual(before.unmatchedRefs);
    expect(host.textContent).toContain(`Flight configuration “${name}” deleted.`);
    await openTab(host, 'Design');
    expect(await guarded(host)).toBe(true);
    await saveAs(host, 'Save .ork');
    const reopened = importOrk(lastSaveXml());
    expect(reopened.configs).toHaveLength(1);
    expect(reopened.configs[0]).toMatchObject({ name: null, isDefault: true });
    expect(reopened.configs[0]!.id).not.toBe(id);
  }, 30000);

  it('opens three unnamed configurations, renames one and deletes another, then saves and reopens two', async () => {
    const tree = defaultTree();
    const m = motorMounts(tree)[0]!.id!;
    const xml = exportOrk({ name: 'Three configurations', tree, launch: DEFAULT_CONDITIONS,
      flightData: { b: { aeroModel: 'classic', maxAltitude: 123, importedSummary: true } },
      configs: ['a', 'b', 'c'].map(id => ({ id, name: null, isDefault: id === 'a', motors: {
        [m]: { designation: 'C6', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 5 },
      } })) });
    let host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await pick(host, new File([xml], 'three.ork'));
    await settle(50);
    await openTab(host, 'Motors & Configuration');
    await openConfigOverview(host);
    expect(host.querySelectorAll('.config-table tbody tr')).toHaveLength(3);
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label^="Rename "]')!.click(); });
    await enter(host, 'Club field');
    await chooseConfiguration(host, 'b');
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label^="Delete "]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label^="Confirm delete "]')!.click(); });
    flush();
    expect(storedSession()!.importedDocument?.storedSimulations).toEqual([]);
    // Deleting the selected owner leaves a detached set; select a survivor before saving two.
    await chooseConfiguration(host, 'a');
    await saveAs(host, 'Save .ork');
    const saved = lastSaveXml();
    expect(saved).not.toContain('<flightdata');
    await pick(host, new File([saved], 'two.ork'));
    await settle(50);
    await openTab(host, 'Motors & Configuration');
    await openConfigOverview(host);
    expect(host.querySelectorAll('.config-table tbody tr')).toHaveLength(2);
    // Club field is the active row, whose name is text rather than an Apply button (review of b9-int, finding 2).
    expect(host.querySelector('.config-table tbody th')?.textContent).toBe('Club field — file default — active');
    flush();
    expect(storedSession()!.savedConfigs!.map((c: SavedConfig) => c.id)).toEqual(['a', 'c']);
    await unmountAll();
    host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await openConfigOverview(host);
    expect(host.querySelectorAll('.config-table tbody tr')).toHaveLength(2);
  }, 30000);
});

beforeEach(() => {
  (window as unknown as HappyWindow).happyDOM.setURL('https://mmrsim.mountainmanrockets.com/');
  // Keep only the latest lightweight loadout, never live tree refs or App closures.
  nozzleObserved.loadout = null;
  localStorage.clear();
  // Start on the Design tab with the tour off, as a returning desktop user would.
  localStorage.setItem('online-openrocket.workspace.v1', 'design');
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
  vi.mocked(saveFile).mockClear();
  vi.mocked(exportOrk).mockClear();
  vi.mocked(recentDesigns.rememberRecentDesign).mockClear().mockResolvedValue(null);
  vi.mocked(recentDesigns.listRecentDesigns).mockClear().mockResolvedValue([]);
  vi.mocked(recentDesigns.recentDesignFile).mockReset();
});

describe('C-A2 and C-B8 file workflow', () => {
  it.each(['Open', 'New'] as const)('W3-r8 asks before %s discards an already-loading Quick pick', async door => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await openTab(host, 'Motors & Configuration');
    const old = Object.values(storedSession()!.mountMotors!)[0]!;
    const motor = { ...old, label: 'Held replacement', spec: { ...old.spec, ejectionDelay: old.spec.ejectionDelay + 1 } };
    let finishPick!: (result: MountMotor) => void;
    const curve = new Promise<MountMotor>(resolve => { finishPick = resolve; });
    vi.mocked(loadCatalogueMotor).mockReturnValueOnce(curve);
    const select = [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
    await act(async () => {
      select.value = [...select.options].find(o => o.value && o.value !== select.value)!.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await openTab(host, 'Design');
    try {
      if (door === 'Open') await pick(host, new File([fixture(RKT)], RKT));
      else await act(async () => { button(host, '✕ New').click(); });
      const label = door === 'Open' ? 'Unsaved changes' : 'Start a new design';
      const dialog = host.querySelector(`[aria-label="${label}"]`);
      expect(dialog).not.toBeNull();
      await act(async () => { button(dialog!, 'Cancel').click(); });
    } finally { await act(async () => { finishPick(motor); await curve; }); }
    expect(shownName(host)).toBe('My Rocket');
    window.dispatchEvent(new Event('pagehide'));
    expect(Object.values(storedSession()!.mountMotors!)).toContainEqual(expect.objectContaining({ label: motor.label }));
  }, 15000);

  it('W4G post-cap holds Save .ork, then open while the selected motor is loading', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await openTab(host, 'Motors & Configuration');
    const old = Object.values(storedSession()!.mountMotors!)[0]!;
    const motor = { ...old, label: 'Held replacement', spec: { ...old.spec, ejectionDelay: old.spec.ejectionDelay + 1 } };
    let finishPick!: (result: MountMotor) => void;
    const curve = new Promise<MountMotor>(resolve => { finishPick = resolve; });
    vi.mocked(loadCatalogueMotor).mockReturnValueOnce(curve);
    const select = [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
    await act(async () => {
      select.value = [...select.options].find(o => o.value && o.value !== select.value)!.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await openTab(host, 'Design');
    try {
      await pick(host, new File([fixture(RKT)], RKT));
      const dialog = host.querySelector('[aria-label="Unsaved changes"]');
      expect(dialog).not.toBeNull();
      const saveThenOpen = button(dialog!, 'Save .ork, then open');
      expect(saveThenOpen.disabled).toBe(true);
      expect(saveThenOpen.title).toBe('Wait for the selected motor to load before saving');
    } finally { await act(async () => { finishPick(motor); await curve; }); }
    await waitFor(() => !button(host.querySelector('[aria-label="Unsaved changes"]')!, 'Save .ork, then open').disabled,
      'Save .ork, then open re-enabled once the motor loads');
    await act(async () => { button(host.querySelector('[aria-label="Unsaved changes"]')!, 'Cancel').click(); });
    expect(shownName(host)).toBe('My Rocket');
  }, 15000);

  it.each(['starting', 'resuming'] as const)('W3-r8 does not ask when only the starter motor lands as Open is %s', async phase => {
    const starter = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    let finishStarter!: (result: MountMotor) => void;
    const curve = new Promise<MountMotor>(resolve => { finishStarter = resolve; });
    vi.mocked(loadCatalogueMotor).mockReturnValueOnce(curve);
    const host = await mountApp();
    const file = new File([exportOrk({ name: 'Incoming', tree: { ...defaultTree(), name: 'Incoming' } })], 'Incoming.ork');
    let finishOpen!: (resolved: importApply.ResolvedImportMotors) => void;
    if (phase === 'resuming') {
      const resolver = vi.spyOn(importApply, 'resolveImportMotors').mockReturnValueOnce(new Promise(resolve => { finishOpen = resolve; }));
      await pick(host, file);
      await waitFor(() => resolver.mock.calls.length > 0, 'incoming motor resolution');
    }
    await act(async () => {
      finishStarter(starter);
      await curve;
      if (phase === 'resuming') finishOpen({ working: {}, configs: {} });
      else await pick(host, file);
    });
    expect(host.querySelector('[aria-label="Unsaved changes"], [aria-label="Replace the current design"]')).toBeNull();
    await waitFor(() => shownName(host) === 'Incoming', 'incoming design without a replacement question');
  }, 15000);

  it.each(['resuming Open', 'starting Open', 'starting New'] as const)('W3-r8 asks when a motor curve settles in the same batch as %s', async phase => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const xml = exportOrk({ name: 'Incoming design', tree: { ...defaultTree(), name: 'Incoming design' } });
    const file = new File([xml], 'Incoming.ork');
    let finishOpen!: (design: importApply.ResolvedImportMotors) => void;
    const openGate = new Promise<importApply.ResolvedImportMotors>(resolve => { finishOpen = resolve; });
    if (phase === 'resuming Open') {
      const resolver = vi.spyOn(importApply, 'resolveImportMotors').mockReturnValueOnce(openGate);
      await pick(host, file);
      await waitFor(() => resolver.mock.calls.length > 0, 'incoming motor resolution');
    }
    await openTab(host, 'Motors & Configuration');
    const treeBefore = storedSession()!.tree;
    const old = Object.values(storedSession()!.mountMotors!)[0]!;
    // Match the old ignition and geometry so the assignment writes only motor records.
    const motor = { ...old, label: 'Replacement motor', spec: { ...old.spec, ejectionDelay: old.spec.ejectionDelay + 1 } };
    let finishPick!: (result: MountMotor) => void;
    const curve = new Promise<MountMotor>(resolve => { finishPick = resolve; });
    vi.mocked(loadCatalogueMotor).mockReturnValueOnce(curve);
    const select = [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
    await act(async () => {
      select.value = [...select.options].find(o => o.value && o.value !== select.value)!.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    if (phase === 'starting New') await openTab(host, 'Design');
    await act(async () => {
      finishPick(motor);
      await curve;
      if (phase === 'resuming Open') finishOpen({ working: {}, configs: {} });
      else if (phase === 'starting New') button(host, '✕ New').click();
      else await pick(host, file);
    });
    if (phase === 'resuming Open') await answerLateOpen(host, 'Keep my design');
    else {
      const dialog = phase === 'starting New' ? host.querySelector('[aria-label="Start a new design"]')!
        : host.querySelector('[aria-label="Unsaved changes"]')!;
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toContain(phase === 'starting New' ? 'Discard & start new' : 'Open without saving');
      await act(async () => button(dialog, 'Cancel').click());
    }
    expect(shownName(host)).toBe('My Rocket');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.tree).toEqual(treeBefore);
    expect(Object.values(storedSession()!.mountMotors!)[0]!.spec.ejectionDelay).toBe(motor.spec.ejectionDelay);
  }, 15000);

  it('W3-r8 protects a Quick pick that starts while the incoming file is read', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const { file, release } = heldFile(fixture(RKT), RKT);
    await pick(host, file);
    await openTab(host, 'Motors & Configuration');
    let finishPick!: () => void;
    const gate = new Promise<void>(resolve => { finishPick = resolve; });
    const load = vi.mocked(loadCatalogueMotor).getMockImplementation()!;
    vi.mocked(loadCatalogueMotor).mockImplementationOnce(async (...args) => { await gate; return load(...args); });
    const select = [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
    try {
      await act(async () => {
        select.value = [...select.options].find(o => o.value && o.value !== select.value)!.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await act(async () => release());
      await answerLateOpen(host, 'Keep my design');
      expect(shownName(host)).toBe('My Rocket');
    } finally { await act(async () => { finishPick(); await gate; }); }
  }, 15000);

  it('W3-r9 waits for Preferences to close before asking about a late change', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const { file, release } = heldFile(fixture(RKT), RKT);
    await pick(host, file);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited with Preferences pending');
    await act(async () => button(host, 'Preferences').click());
    const confirms = vi.spyOn(designConfirms, 'DesignConfirms');
    const native = vi.fn(() => false);
    vi.stubGlobal('confirm', native);
    await act(async () => release());
    await waitFor(() => native.mock.calls.length > 0
      || confirms.mock.calls.some(([props]) => props.lateOpen != null), 'the final Open guard');
    expect(native).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="Replace the current design"]')).toBeNull();
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await answerLateOpen(host, 'Keep my design');
    expect(shownName(host)).toBe('Edited with Preferences pending');
  }, 15000);
  it('S2-1 reconfirms replacement after an edit during the preceding save', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const name = host.querySelector<HTMLInputElement>('#rocket-name')!;
    await type(name, 'Snapshot to save');
    const { file, release } = heldFile(fixture(RKT), RKT);
    let finishSave!: (outcome: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
    await pick(host, file);
    await act(async () => button(host, 'Save .ork, then open').click());
    await waitFor(() => !!finishSave, 'the preceding save to start');
    await type(name, 'Edited during save');
    await act(async () => finishSave({ kind: 'saved', name: 'Snapshot to save.ork' }));
    await waitFor(() => pageActivity.importsInProgress() > 0, 'the pending read');
    await act(async () => release());
    await answerLateOpen(host, 'Keep my design');
    await waitFor(() => pageActivity.importsInProgress() === 0, 'pending open to settle');
    expect(shownName(host)).toBe('Edited during save');
  }, 30000);

  it.each([false, true])('S2-1 reconfirms replacement after a late edit (saved first: %s)', async saveFirst => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const name = host.querySelector<HTMLInputElement>('#rocket-name')!;
    if (saveFirst) await type(name, 'Before opening');
    const { file, release } = heldFile(fixture(RKT), RKT);
    await pick(host, file);
    if (saveFirst) {
      await act(async () => button(host, 'Save .ork, then open').click());
      await waitFor(() => !host.querySelector('[aria-label="Unsaved changes"]'), 'save prompt closed');
    }
    await type(name, 'Edited during open');
    await act(async () => release());
    await answerLateOpen(host, 'Keep my design');
    await waitFor(() => pageActivity.importsInProgress() === 0, 'pending open to settle');
    expect(shownName(host)).toBe('Edited during open');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.tree.name).toBe('Edited during open');
  }, 30000);

  it('S2-1 reconfirms replacement while a late tree edit is queued for commit', async () => {
    const useTreeHistory = treeHistory.useTreeHistory;
    vi.spyOn(treeHistory, 'useTreeHistory').mockImplementation((initial, options) => {
      const history = useTreeHistory(initial, options);
      return { ...history, setTree: next => startTransition(() => history.setTree(next)) };
    });
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const before = shownName(host);
    const name = host.querySelector<HTMLInputElement>('#rocket-name')!;
    const { file, release } = heldFile(fixture(RKT), RKT);
    const confirms = vi.spyOn(designConfirms, 'DesignConfirms');
    await pick(host, file);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Queued rename');
      name.dispatchEvent(new Event('input', { bubbles: true }));
      release();
      // Keep the act batch open until the file has reached the final Open guard.
      // The bookmark is read synchronously even if the transition hasn't painted.
      await vi.waitFor(() => expect(pageActivity.importsInProgress()).toBeGreaterThan(0));
      expect(shownName(host)).toBe(before);
    });
    await answerLateOpen(host, 'Keep my design');
    expect(confirms.mock.calls.some(([props]) => props.lateOpen != null)).toBe(true);
    expect(shownName(host)).toBe('Queued rename');
  }, 30000);

  it('BH-7 undoes a quick rename and New as separate steps', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const original = shownName(host);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    await act(async () => button(host, '✕ New').click());
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed immediately');
    await act(async () => button(host, '↩ Undo').click());
    expect(shownName(host)).toBe('New Rocket');
    await act(async () => button(host, '↩ Undo').click());
    expect(shownName(host)).toBe(original);
  }, 30000);

  it.each([null, 'The app could not keep a copy in Recent.'])('C-A2 / C-H3: logs the applied import before Recent storage settles with %s', async note => {
    let finishStorage!: (note: string | null) => void;
    vi.mocked(recentDesigns.rememberRecentDesign).mockImplementationOnce(() =>
      new Promise<string | null>(resolve => { finishStorage = resolve; }));
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const file = new File([fixture(RKT)], 'Private-recent.rkt');
    const status = host.querySelector('.recent-storage-note[role="status"]');
    expect(status).not.toBeNull();
    expect(status!.classList.contains('sr-only')).toBe(true);
    // The diagnostic ring is bounded; earlier tests can already have filled it.
    // Count this action's records, and still check that the receipt reached it.
    const recorded = vi.spyOn(sessionDebugLog, 'record');
    const completeCount = () => recorded.mock.calls.filter(([event]) => event === 'import-complete').length;
    const before = completeCount();
    await pick(host, file);
    await waitFor(() => vi.mocked(recentDesigns.rememberRecentDesign).mock.calls.length === 1, 'pending recent copy');
    expect(shownName(host)).toBe(RKT_NAME);
    expect(completeCount()).toBe(before + 1);
    expect(sessionDebugLog.text()).toMatch(/ms import-complete\n/);
    expect(sessionDebugLog.text()).not.toContain(file.name);
    const [name, bytes] = vi.mocked(recentDesigns.rememberRecentDesign).mock.calls[0]!;
    expect(name).toBe(file.name);
    expect(new TextDecoder().decode(bytes)).toBe(fixture(RKT));
    await act(async () => { finishStorage(note); });
    expect(host.querySelector('.recent-storage-note[role="status"]')).toBe(status);
    expect(status!.textContent).toContain(note ?? '');
    expect(status!.classList.contains('sr-only')).toBe(note === null);
    expect(completeCount()).toBe(before + 1);
    expect(host.querySelector('.notice-bar')?.textContent).toContain('states its launch site as latitude 43°');
    expect(host.querySelector('.recent-storage-note')?.textContent).toEqual(note === null ? '' : expect.stringContaining(note));
  }, 30_000);

  it.each(['Close', 'Escape'])('C-A2: %s cancels a pending Recent read without losing later edits or history', async dismissal => {
    const file = new File([fixture(RKT)], 'pending.rkt');
    let resolveRead!: (file: File) => void;
    vi.mocked(recentDesigns.listRecentDesigns).mockResolvedValue([{ name: file.name, openedAt: 1, size: file.size }]);
    vi.mocked(recentDesigns.recentDesignFile).mockImplementation(() => new Promise<File>(resolve => { resolveRead = resolve; }));
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveAs(host, 'Save .ork');
    expect(host.textContent).toContain('No unsaved changes');
    const savedName = host.querySelector<HTMLInputElement>('#rocket-name')!.value;
    vi.mocked(recentDesigns.rememberRecentDesign).mockClear();
    await act(async () => { button(host, 'Recent').click(); });
    await act(async () => { button(host, 'pending.rkt').click(); });
    await act(async () => {
      if (dismissal === 'Close') button(host.querySelector('[role="dialog"]')!, 'Close').click();
      else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Unsaved edits after cancellation');
    await act(async () => { resolveRead(file); });
    await settle(50);
    expect(host.querySelector<HTMLInputElement>('#rocket-name')!.value).toBe('Unsaved edits after cancellation');
    expect(host.textContent).toContain('Unsaved changes');
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(recentDesigns.rememberRecentDesign).not.toHaveBeenCalled();
    await act(async () => { button(host, 'Undo').click(); });
    expect(host.querySelector<HTMLInputElement>('#rocket-name')!.value).toBe(savedName);
    await act(async () => { button(host, 'Redo').click(); });
    expect(host.querySelector<HTMLInputElement>('#rocket-name')!.value).toBe('Unsaved edits after cancellation');
  });

  it.each(['Recent', 'file picker'])('C-A2: a newer %s selection wins over a cancelled Recent read', async selection => {
    const oldFile = new File([fixture(RKT)], 'old.rkt');
    const newFile = new File([exportOrk({ name: 'Newer selection', tree: defaultTree(), launch: DEFAULT_CONDITIONS })], 'new.ork');
    let resolveRead!: (file: File) => void;
    vi.mocked(recentDesigns.listRecentDesigns).mockResolvedValue([oldFile, newFile].map(file => ({ name: file.name, openedAt: 1, size: file.size })));
    vi.mocked(recentDesigns.recentDesignFile)
      .mockImplementationOnce(() => new Promise<File>(resolve => { resolveRead = resolve; }))
      .mockResolvedValueOnce(newFile);
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveAs(host, 'Save .ork');
    vi.mocked(recentDesigns.rememberRecentDesign).mockClear();
    await act(async () => { button(host, 'Recent').click(); });
    await act(async () => { button(host, 'old.rkt').click(); });
    await act(async () => { button(host.querySelector('[role="dialog"]')!, 'Close').click(); });
    if (selection === 'Recent') {
      await act(async () => { button(host, 'Recent').click(); });
      await act(async () => { button(host, 'new.ork').click(); });
    } else await pick(host, newFile);
    await waitFor(() => host.querySelector<HTMLInputElement>('#rocket-name')!.value === 'Newer selection', 'newer import');
    await act(async () => { resolveRead(oldFile); });
    await settle(50);
    expect(host.querySelector<HTMLInputElement>('#rocket-name')!.value).toBe('Newer selection');
    expect(recentDesigns.rememberRecentDesign).toHaveBeenCalledOnce();
    expect(vi.mocked(recentDesigns.rememberRecentDesign).mock.calls[0]![0]).toBe('new.ork');
  });

  it('C-A2: a pending Recent read checks current unsaved work when accepted', async () => {
    const file = new File([fixture(RKT)], 'pending.rkt');
    let resolveRead!: (file: File) => void;
    vi.mocked(recentDesigns.listRecentDesigns).mockResolvedValue([{ name: file.name, openedAt: 1, size: file.size }]);
    vi.mocked(recentDesigns.recentDesignFile).mockImplementation(() => new Promise<File>(resolve => { resolveRead = resolve; }));
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await saveAs(host, 'Save .ork');
    expect(host.textContent).toContain('No unsaved changes');
    vi.mocked(recentDesigns.rememberRecentDesign).mockClear();
    await act(async () => { button(host, 'Recent').click(); });
    await act(async () => { button(host, 'pending.rkt').click(); });
    // A committed design change while storage is pending must reach the save guard.
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Current unsaved work');
    await act(async () => { resolveRead(file); });
    await settle(50);
    expect(host.querySelector<HTMLInputElement>('#rocket-name')!.value).toBe('Current unsaved work');
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain('Open without saving');
    expect(recentDesigns.rememberRecentDesign).not.toHaveBeenCalled();
    await act(async () => { button(host.querySelector('[role="dialog"]')!, 'Cancel').click(); });
    expect(host.querySelector<HTMLInputElement>('#rocket-name')!.value).toBe('Current unsaved work');
  });

  it('Recent uses the same file door and unsaved-work prompt, and keeps the original import bytes', async () => {
    const file = new File([fixture(RKT)], 'Recent.rkt');
    vi.mocked(recentDesigns.listRecentDesigns).mockResolvedValue([{ name: file.name, openedAt: 1, size: file.size }]);
    vi.mocked(recentDesigns.recentDesignFile).mockResolvedValue(file);
    const host = await mountApp();
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Unsaved current design');
    await act(async () => { button(host, 'Recent…').click(); });
    await act(async () => { button(host, 'Recent.rkt').click(); });
    expect(host.textContent).toContain('Save');
    expect(vi.mocked(recentDesigns.rememberRecentDesign)).not.toHaveBeenCalled();
    await act(async () => { button(host.querySelector('[role="dialog"]')!, 'Cancel').click(); });
    expect(host.querySelector<HTMLInputElement>('#rocket-name')!.value).toBe('Unsaved current design');
    await act(async () => { button(host, 'Recent…').click(); });
    await act(async () => { button(host, 'Recent.rkt').click(); });
    await act(async () => { button(host, 'Open without saving').click(); });
    await waitFor(() => vi.mocked(recentDesigns.rememberRecentDesign).mock.calls.length === 1, 'recent copy');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.tree.name).toBe(RKT_NAME);
    const [name, bytes] = vi.mocked(recentDesigns.rememberRecentDesign).mock.calls[0]!;
    expect(name).toBe('Recent.rkt');
    expect(new TextDecoder().decode(bytes)).toBe(fixture(RKT));
    expect(host.querySelector('.notice-bar')?.textContent).toContain('states its launch site as latitude 43°');
  });

  it('copies successful saved bytes but never a cancelled or failed save; storage failure leaves Save successful', async () => {
    const host = await mountApp();
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Recent save');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'cancelled' });
    await saveAs(host, 'Save .ork');
    expect(recentDesigns.rememberRecentDesign).not.toHaveBeenCalled();
    vi.mocked(exportOrk).mockImplementationOnce(() => { throw new Error('writer failed'); });
    await saveAs(host, 'Save .ork');
    expect(recentDesigns.rememberRecentDesign).not.toHaveBeenCalled();
    vi.mocked(recentDesigns.rememberRecentDesign).mockResolvedValue('The app could not keep a copy in Recent.');
    await saveAs(host, 'Save .ork');
    await waitFor(() => vi.mocked(recentDesigns.rememberRecentDesign).mock.calls.length === 1, 'saved copy');
    const [name, bytes] = vi.mocked(recentDesigns.rememberRecentDesign).mock.calls[0]!;
    expect(name).toBe('Recent_save.ork');
    expect(new TextDecoder().decode(bytes)).toBe(lastSaveXml());
    expect(host.textContent).toContain('No unsaved changes');
    expect(host.textContent).toContain('could not keep a copy in Recent');
  });

  it.each(['.rkt', '.CDX1'])('Recent keeps exactly the saved %s bytes, including that format’s limits', async ext => {
    const host = await mountApp();
    await saveAs(host, `Save ${ext}`);
    await waitFor(() => vi.mocked(recentDesigns.rememberRecentDesign).mock.calls.length === 1, 'foreign saved copy');
    const [name, bytes] = vi.mocked(recentDesigns.rememberRecentDesign).mock.calls[0]!;
    expect(name.endsWith(ext)).toBe(true);
    const blob = vi.mocked(saveFile).mock.calls.at(-1)![0];
    expect(new TextDecoder().decode(bytes)).toBe(await new Blob([blob]).text());
  });

  it('part comment edits survive undo/redo, autosave reload and .ork save', async () => {
    let host = await mountApp();
    const row = [...host.querySelectorAll<HTMLElement>('.tree-row')].find(r => r.querySelector('.tree-label')?.textContent === 'Sustainer')!;
    await act(async () => { row.click(); });
    const textarea = host.querySelector<HTMLTextAreaElement>('[aria-label="Part comment"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'As built\n钛 & <epoxy>');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.tree.components[0]!['comment']).toBe('As built\n钛 & <epoxy>');
    await act(async () => { button(host, 'Undo').click(); });
    window.dispatchEvent(new Event('pagehide')); expect(storedSession()!.tree.components[0]!['comment']).toBeUndefined();
    await act(async () => { button(host, 'Redo').click(); });
    await saveAs(host, 'Save .ork');
    expect(importOrk(lastSaveXml()).tree.components[0]!['comment'])
      .toBe('As built\n钛 & <epoxy>');
    await unmountAll(); host = await mountApp(); window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.tree.components[0]!['comment']).toBe('As built\n钛 & <epoxy>');
    expect([...host.querySelectorAll('.tree-badge')].some(e => e.textContent === 'note')).toBe(true);
  });
});

afterEach(async () => {
  await unmountAll();
  flushTestAutosave();
  nozzleObserved.loadout = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
  setCatalogueOverlay(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', window.location.pathname);
});

describe('RECOVERY-CHARGES-1 through App', () => {
  function fixtureWithCharges(deviceType: 'parachute' | 'streamer' = 'parachute') {
    let tree = defaultTree();
    const tube = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
    const main = tube.children!.find(n => n.type === 'parachute')!;
    tree = updateNode(tree, main.id!, { name: 'Main', type: deviceType });
    tree = addDeploymentCharge(tree, main.id!, 'primary', 'charge-primary');
    tree = updateNode(tree, 'charge-primary', { mass: 0.002, overrideMass: 0.004, chargeAltimeter: 'RRC3', comment: 'Field note' });
    tree = addChild(tree, tube.id!, { ...treeModel.makeNode('masscomponent'), id: 'loose-charge',
      name: 'Spare charge', massComponentType: 'deploymentcharge', mass: 0.001 });
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: {}, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    return { tube, main };
  }

  it('edits charge data in Recovery, focuses the changing row and undoes each action', async () => {
    const { main } = fixtureWithCharges();
    const host = await mountApp();
    const current = () => { window.dispatchEvent(new Event('pagehide')); return chargePlan(storedSession()!.tree); };
    const undo = () => act(async () => { button(host, 'Undo').click(); });
    await openTab(host, 'Motors & Configuration');
    const row = host.querySelector<HTMLElement>(`#cfg-part-${main.id!}`)!;
    const primaryWeight = row.querySelector<HTMLInputElement>('[aria-label="Primary charge weight (g) for Main"]')!;
    expect(primaryWeight.value).toBe('4');
    await act(async () => { primaryWeight.focus(); });
    await type(primaryWeight, '2');
    await type(primaryWeight, '2,5');
    await act(async () => { primaryWeight.blur(); });
    expect(current().byDevice.get(main.id!)?.primary).toMatchObject({ mass: 0.0025 });
    expect(current().byDevice.get(main.id!)?.primary?.['overrideMass']).toBeUndefined();
    await undo();
    expect(current().byDevice.get(main.id!)?.primary?.['overrideMass']).toBe(0.004);

    const add = () => row.querySelector<HTMLButtonElement>('[aria-label="Add backup charge for Main"]')!;
    const announcement = () => [...host.querySelectorAll('[role="status"]')]
      .find(el => el.textContent === 'Added backup charge for Main.');
    await act(async () => { add().click(); });
    const firstAnnouncement = announcement();
    expect(firstAnnouncement).toBeDefined();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Backup charge weight (g) for Main');
    expect(row.textContent).toContain('Weight not entered');
    expect(current().byDevice.get(main.id!)?.backup?.['mass']).toBe(0);
    await undo();
    expect(current().byDevice.get(main.id!)?.backup).toBeUndefined();
    await act(async () => { add().click(); });
    expect.soft(firstAnnouncement?.textContent).toBe('');
    expect.soft(announcement()).toBeDefined();
    await act(async () => { row.querySelector<HTMLButtonElement>('[aria-label="Remove backup charge for Main"]')!.click(); });
    expect(document.activeElement).toBe(add());
    await undo();
    expect(current().byDevice.get(main.id!)?.backup).toBeDefined();
    await undo();
    expect(current().byDevice.get(main.id!)?.backup).toBeUndefined();

    const group = host.querySelector<HTMLElement>('[aria-label="Charges without a parachute or streamer"]')!;
    const select = group.querySelector('select')!;
    expect(Array.from(select.options).map(option => option.textContent)).toContain('Main, backup');
    await act(async () => {
      select.value = Array.from(select.options).find(option => option.textContent === 'Main, backup')!.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => { button(group, 'Assign').click(); });
    expect(current().byDevice.get(main.id!)?.backup?.id).toBe('loose-charge');
    await undo();
    expect(current().unassigned.map(n => n.id)).toContain('loose-charge');
  });

  it('RECOVERY-CHARGES-1 calculates a charge, and only Use changes the design, in one Undo step', async () => {
    const { main } = fixtureWithCharges();
    const host = await mountApp();
    const current = () => { window.dispatchEvent(new Event('pagehide')); return storedSession()!.tree; };
    await openTab(host, 'Motors & Configuration');
    const row = host.querySelector<HTMLElement>(`#cfg-part-${main.id!}`)!;
    const input = (label: string) => row.querySelector<HTMLInputElement>(`input[aria-label^="${label}"]`)!;
    const press = async (label: string) => act(async () => { row.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!.click(); });
    const before = JSON.stringify(current());
    await press('Calculate backup');
    await type(input('Bay inner diameter'), '99');
    await type(input('Bay length'), '300');
    await type(input('Opening height'), '200');
    await act(async () => {
      const pins = row.querySelector<HTMLSelectElement>('select[aria-label^="Shear pins"]')!;
      pins.value = 'none';
      pins.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(JSON.stringify(current())).toBe(before);
    const use = row.querySelector<HTMLButtonElement>('button[aria-label^="Use "]')!;
    const grams = Number(/^Use ([0-9.]+) g$/.exec(use.textContent)![1]);
    expect(grams).toBeGreaterThan(0);
    await act(async () => { use.click(); });
    const charges = chargePlan(current()).byDevice.get(main.id!)!;
    expect(Number(charges.backup!['mass']) * 1000).toBeCloseTo(grams, 9);
    expect(charges.primary).toEqual(chargePlan(JSON.parse(before) as ReturnType<typeof current>).byDevice.get(main.id!)!.primary);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Backup charge weight (g) for Main');
    expect(row.querySelector('.charge-calculator')).toBeNull();
    await act(async () => { button(host, 'Undo').click(); });
    expect(JSON.stringify(current())).toBe(before);
    // An existing charge starts from what was typed for the other one, and keeps everything but its weight.
    const old = chargePlan(current()).byDevice.get(main.id!)!.primary!;
    await press('Calculate primary');
    await act(async () => { row.querySelector<HTMLButtonElement>('button[aria-label^="Use "]')!.click(); });
    const { mass, overrideMass, ...rest } = chargePlan(current()).byDevice.get(main.id!)!.primary!;
    const { mass: oldMass, overrideMass: oldOverride, ...oldRest } = old;
    expect(rest).toEqual(oldRest);
    expect(overrideMass).toBeUndefined();
    expect(Number(mass)).toBeGreaterThan(0);
    expect([mass, undefined]).not.toEqual([oldMass, oldOverride]);
    await act(async () => { button(host, 'Undo').click(); });
    expect(JSON.stringify(current())).toBe(before);
  });

  it('clears occupied copy links, and reconnects a cut recovery device on only one paste', async () => {
    const { tube, main } = fixtureWithCharges();
    const rendered = vi.spyOn(componentTree, 'ComponentTree');
    const host = await mountApp();
    const props = () => rendered.mock.lastCall![0];
    const plan = () => chargePlan(props().tree);
    const undo = () => act(async () => { button(host, 'Undo').click(); });
    await act(async () => { props().onDuplicate('charge-primary'); });
    await act(async () => { props().onCut('charge-primary'); });
    expect(plan().byDevice.get(main.id!)?.primary).toBeUndefined();
    await undo();
    expect(plan().byDevice.get(main.id!)?.primary?.id).toBe('charge-primary');
    await act(async () => { props().onCut(main.id!); });
    await act(async () => { props().onPaste(tube.id!); });
    const moved = [...plan().byDevice.values()].find(entry => entry.device.name === 'Main')!;
    expect(moved.device.id).not.toBe(main.id);
    expect(moved.primary?.id).toBe('charge-primary');
    await undo();
    expect(plan().unassigned.some(n => n.id === 'charge-primary')).toBe(true);
    await act(async () => { props().onPaste(tube.id!); });
    expect([...plan().links.keys()].some(n => n.id === 'charge-primary')).toBe(false);
    await undo();
    await undo();
    expect(plan().byDevice.get(main.id!)?.primary?.id).toBe('charge-primary');
  });

  it.each(['parachute', 'streamer'] as const)('shows current charges on Fly and in the print design and protects linked %s names and types', async deviceType => {
    fixtureWithCharges(deviceType);
    const rendered = vi.spyOn(componentTree, 'ComponentTree');
    const host = await mountApp();
    await act(async () => { rendered.mock.lastCall![0].onSelect('charge-primary'); });
    expect(input(host, 'Component name').readOnly).toBe(true);
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Type"]')?.disabled).toBe(true);
    expect.soft(host.textContent).toContain(`Named after its ${deviceType}. Change its weight, altimeter and note in Recovery on Motors & Configuration. To give it to another ${deviceType}, remove it there and add a new one.`);
    await act(async () => { rendered.mock.lastCall![0].onSelect('loose-charge'); });
    expect(input(host, 'Component name').readOnly).toBe(false);
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Type"]')?.disabled).toBe(false);

    await openTab(host, 'Fly');
    const charges = host.querySelector('[aria-label="Deployment charges"]')!;
    expect.soft(charges.querySelector('h3.stat-label')?.textContent).toBe('Deployment charges');
    expect.soft(charges.querySelector('.fly-charge-device .fly-motor-name')?.textContent).toBe('Main');
    expect(charges.textContent).toContain('Primary 4 g, RRC3');
    expect(charges.textContent).toContain('Field note');
    expect(charges.textContent).not.toContain('Spare charge');
    expect(host.textContent).toContain('1 charge without a parachute or streamer');
    expect(charges.querySelector('input, select, textarea')).toBeNull();
    await act(async () => { button(host, 'Save As / Export').click(); });
    await act(async () => { button(host, 'Print design / flight report').click(); });
    const html = vi.mocked(openPrintDocument).mock.lastCall![0];
    expect(html).toContain('Deployment charges (current design)');
    expect(html).toContain('<td>Primary</td><td>4 g</td><td>RRC3</td><td>Field note</td>');
    expect(html.indexOf('Deployment charges (current design)')).toBeLessThan(html.indexOf('Selected flight / range card'));
  });
});

describe('lane C2 save and share fidelity', () => {
  it('round 2: ordinary undo after Apply None keeps saved configuration edits', async () => {
    const tree = defaultTree();
    const stage = tree.components[0]!;
    Object.assign(stage, { overrideMass: 3, overrideSubcomponentsMass: true });
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: {}, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      activeConfigId: 'A', savedConfigs: [{ id: 'A', name: 'A', isDefault: true, motors: {},
        stageMassOverrides: { [stage.id!]: { overrideMass: 3, overrideSubcomponentsMass: true } } },
      { id: 'B', name: 'B', isDefault: false, motors: {}, stageMassOverrides: { [stage.id!]: {} } }],
    }));
    const host = await mountApp();
    const row = [...host.querySelectorAll<HTMLElement>('.tree-row')]
      .find(r => r.querySelector('.tree-label')?.textContent === stage.name)!;
    await act(async () => { row.click(); });
    await type(input(host, 'Mass override'), '5000'); // default display is grams
    await openTab(host, 'Motors & Configuration');
    await chooseConfiguration(host, '');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.savedConfigs![0]!.stageMassOverrides![stage.id!]!.overrideMass).toBe(5);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })); });
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.tree.components[0]!['overrideMass']).toBe(3);
    expect(storedSession()!.savedConfigs![0]!.stageMassOverrides![stage.id!]!.overrideMass).toBe(5);
  });

  it('round 2: scale transforms inactive snapshots, and undo/redo restores them with the tree', async () => {
    const tree = defaultTree();
    const stage = tree.components[0]!;
    const a = { overrideMass: 3, overrideCGX: 0.8, overrideSubcomponentsMass: true, overrideSubcomponentsCG: true };
    const b = { ...a, overrideMass: 4, overrideCGX: 0.9 };
    const pending = { ...b, overrideIncludesMotor: 'Z999TEST' };
    Object.assign(stage, a);
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: {}, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      activeConfigId: 'A', savedConfigs: [a, b, pending].map((snapshot, i) => ({
        id: ['A', 'B', 'C'][i], name: ['A', 'B', 'C'][i], isDefault: i === 0, motors: {},
        stageMassOverrides: { [stage.id!]: snapshot },
      })),
    }));
    const host = await mountApp();
    await act(async () => { button(host, 'Scale').click(); });
    await waitFor(() => document.getElementById('scale-factor') !== null, 'scale dialog');
    await type(document.getElementById('scale-factor') as HTMLInputElement, '2');
    await act(async () => { button(document, 'Scale to 200').click(); });
    const snapshots = async () => {
      const saves = vi.mocked(saveFile).mock.calls.length;
      await saveAs(host, 'Save .ork');
      await waitFor(() => vi.mocked(saveFile).mock.calls.length > saves, 'scaled configuration .ork save');
      const r = importOrk(lastSaveXml());
      return r.configs.map(c => c.stageMassOverrides?.[r.tree.components[0]!.id!]);
    };
    const scaled: StageMassOverride[] = [{ ...a, overrideMass: 24, overrideCGX: 1.6 },
      { ...b, overrideMass: 32, overrideCGX: 1.8 }, {}];
    expect(await snapshots()).toEqual(scaled);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })); });
    expect(await snapshots()).toEqual([a, b, { ...pending, statedStageFigures: {
      motor: 'Z999TEST', includesMotor: true, launchKg: 4, massKg: 4, launchCgM: 0.9, cgM: 0.9,
    } }]);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true })); });
    expect(await snapshots()).toEqual(scaled);
    await openTab(host, 'Motors & Configuration');
    await openConfigOverview(host);
    for (const [name, expected] of [['B', scaled[1]], ['C', scaled[2]]] as const) {
      const apply = host.querySelector<HTMLButtonElement>(`button[aria-label^="Apply ${name} — configuration "]`)!;
      await act(async () => { apply.click(); });
      window.dispatchEvent(new Event('pagehide'));
      const current = storedSession()!.tree.components[0]!;
      expect(current['overrideMass']).toBe(expected!.overrideMass);
      expect(current['overrideCGX']).toBe(expected!.overrideCGX);
      expect(current['overrideIncludesMotor']).toBeUndefined();
    }
  });
  it('keeps configuration stage mass/CG through Save, share, and crash recovery', async () => {
    const tree = defaultTree();
    const stage = tree.components[0]!;
    const first = { overrideMass: 0.12, overrideCGX: 0.2, overrideSubcomponentsMass: true, overrideSubcomponentsCG: true };
    const second = { ...first, overrideMass: 0.15, overrideCGX: 0.22 };
    Object.assign(stage, second);
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: {}, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      activeConfigId: 'B', savedConfigs: [
        { id: 'A', name: 'A', isDefault: false, motors: {}, stageMassOverrides: { [stage.id!]: first } },
        { id: 'B', name: 'B', isDefault: true, motors: {}, stageMassOverrides: { [stage.id!]: second } },
      ],
    }));
    const host = await mountApp();
    await settle(50);
    const check = (xml: string) => {
      const result = importOrk(xml);
      const id = result.tree.components[0]!.id!;
      expect(result.configs.map(c => c.stageMassOverrides?.[id])).toEqual([first, second]);
    };
    await saveAs(host, 'Save .ork');
    check(lastSaveXml());
    expect(host.textContent).toContain('OpenRocket desktop uses the active configuration');
    window.dispatchEvent(new Event('pagehide'));
    check(autosavedDesignFile()!.data);
    const writeText = vi.fn(async (_url: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      await saveAs(host, 'Copy share link');
      await waitFor(() => writeText.mock.calls.length === 1, 'stage overrides share copy');
      check(await decodeShareFragment(new URL(writeText.mock.calls.at(-1)![0]).hash));
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it.each([false, true])('share shows the EX snapshot save note, including clipboard fallback %s', async fallback => {
    const ex: ExMotor = { motorId: 'ex:share', designation: 'C6', realManufacturer: 'Share Test',
      diameter: 18, length: 70, totalWeightG: 24, propWeightG: 10, delays: '5',
      samples: [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 12 }, { time: 0.5, thrust: 6 }, { time: 1.2, thrust: 0 }],
      source: 'eng', addedAt: 1 };
    const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
    const loaded = mountMotorFromDb(exToDbEntry(ex), exToMotorSpec(ex, 5), 5,
      { event: 'automatic', delay: 0 }, { exMotorId: ex.motorId });
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: loaded },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await settle(50);
    const writeText = vi.fn(async (_url: string) => { if (fallback) throw new Error('clipboard denied'); });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const prompt = vi.fn(() => null);
    const originalPrompt = Object.getOwnPropertyDescriptor(window, 'prompt');
    Object.defineProperty(window, 'prompt', { configurable: true, value: prompt });
    try {
      await saveAs(host, 'Copy share link');
      await waitFor(() => writeText.mock.calls.length === 1, 'EX share copy');
      await settle();
      expect(host.textContent).toContain('EX motor C6: its library definition is missing or invalid; saved its captured source definition.');
      const xml = await decodeShareFragment(new URL(writeText.mock.calls[0]![0]).hash);
      expect(importOrk(xml).embeddedExMotors).toEqual([ex]);
      expect(prompt).toHaveBeenCalledTimes(fallback ? 1 : 0);
    } finally {
      if (originalPrompt) Object.defineProperty(window, 'prompt', originalPrompt);
      else Reflect.deleteProperty(window, 'prompt');
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it.each(['clean', 'edited', 'missing', 'flown'] as const)(
    'round 8: v0.159 dry autosave restores %s and stays so after another reload', async status => {
      const state = { tree: defaultTree(), mountMotors: {}, launch: DEFAULT_CONDITIONS,
        measured: { massKg: null, cgM: null },
        savedConfigs: [{ id: 'dry', name: null, isDefault: true, motors: {} }], activeConfigId: 'dry' };
      const savedMark = status === 'missing' ? undefined
        : status === 'edited' ? 'older-unsaved-mark' : designFingerprint(state);
      localStorage.setItem(SESSION_KEY, JSON.stringify({ ...state, savedMark,
        flownSinceSave: status === 'flown', appVersion: '0.159', savedAt: Date.now() }));
      let host = await mountApp();
      for (let round = 0; round < 2; round++) {
        await settle(500);
        const stored = storedSession()!;
        expect(stored.savedConfigs).toEqual([]);
        expect(stored.activeConfigId).toBeNull();
        expect(stored.mountMotors).toEqual({});
        expect(stored.flownSinceSave).toBe(status === 'flown');
        expect(stored.savedMark).toBe(status === 'clean' || status === 'flown'
          ? designFingerprint({ ...state, tree: stored.tree, savedConfigs: [], activeConfigId: null }) : savedMark);
        await openTab(host, 'Motors & Configuration');
        expect(host.querySelector('[aria-label="Flight configurations"]')).toBeNull();
        await openTab(host, 'Design');
        if (round === 0) {
          await unmountAll();
          host = await mountApp();
        }
      }
      expect(await guarded(host)).toBe(status !== 'clean');
    }, 30000);

  it('K2 keeps inactive stages through open, save, share, session reload and crash recovery', async () => {
    const xml = exportOrk({ name: 'Inactive stage', tree: defaultTree() }).replace('active="true"', 'active="false"');
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor');
    await pick(host, new File([xml], 'inactive.ork'));
    await waitFor(() => shownName(host) === 'Inactive stage', 'inactive-stage import');
    const writeText = vi.fn(async (_url: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const expectInactive = (saved: string) => {
      const reopened = importOrk(saved);
      expect(reopened.configs[0]!.stageActiveness?.[reopened.tree.components[0]!.id!]).toBe(false);
    };
    try {
      for (let round = 0; round < 2; round++) {
        await saveAs(host, 'Save .ork');
        expectInactive(lastSaveXml());
        expect(host.textContent).toContain('Inactive stages are preserved in this .ork file.');
        await saveAs(host, 'Copy share link');
        await waitFor(() => writeText.mock.calls.length === round + 1, 'share copy');
        expectInactive(await decodeShareFragment(new URL(writeText.mock.calls.at(-1)![0]).hash));
        window.dispatchEvent(new Event('pagehide'));
        expectInactive(autosavedDesignFile()!.data);
        if (round === 0) {
          await unmountAll();
          host = await mountApp();
          await waitFor(() => shownName(host) === 'Inactive stage', 'restored design');
        }
      }
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  }, 30000);

  it('keeps an ambiguous imported loadout refused through save, share and session reload', async () => {
    const xml = readFileSync(join(here, 'services/__fixtures__/ambiguous-motor-mounts.rkt'), 'utf8');
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor');
    await pick(host, new File([xml], 'ambiguous.rkt'));
    await waitFor(() => shownName(host) === 'Ambiguous motor mounts', 'ambiguous import');
    expect(host.textContent).toContain('The app will not guess which tube each motor belongs in.');
    const writeText = vi.fn(async (_url: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const expectRefused = (saved: string) => {
      const reopened = importOrk(saved);
      expect(reopened.configs[0]!.motorLoadoutRefusal).toContain('Launch refused');
      expect(reopened.motors).toEqual({});
    };
    try {
      for (let round = 0; round < 2; round++) {
        const launch = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
        expect(launch.disabled).toBe(true);
        expect(launch.title).toContain('Launch refused');
        await saveAs(host, 'Save .ork');
        expectRefused(lastSaveXml());
        await saveAs(host, 'Copy share link');
        await waitFor(() => writeText.mock.calls.length === round + 1, 'share copy');
        expectRefused(await decodeShareFragment(new URL(writeText.mock.calls.at(-1)![0]).hash));
        window.dispatchEvent(new Event('pagehide'));
        expectRefused(autosavedDesignFile()!.data);
        if (round === 0) {
          await unmountAll();
          host = await mountApp();
          await waitFor(() => shownName(host) === 'Ambiguous motor mounts', 'restored design');
        }
      }
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  }, 30000);

  it.each(['rkt', 'ork'] as const)('repairing an ambiguous %s loadout reopens a warning and preserves other import notes', async format => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor');
    const rkt = readFileSync(join(here, 'services/__fixtures__/ambiguous-motor-mounts.rkt'), 'utf8');
    const imported = importRkt(rkt);
    const xml = format === 'rkt' ? rkt : exportOrk({
      name: 'Ambiguous motor mounts', tree: imported.tree, configs: imported.configs,
      launch: DEFAULT_CONDITIONS,
    }).replace(/<geodeticmethod>.*?<\/geodeticmethod>/g, '<geodeticmethod>unknown-model</geodeticmethod>');
    await pick(host, new File([xml], `ambiguous.${format}`));
    await waitFor(() => shownName(host) === 'Ambiguous motor mounts', 'ambiguous import');
    await openTab(host, 'Motors & Configuration');
    const importItem = [...host.querySelectorAll('.notice-item')].find(item => item.textContent?.includes('Launch refused'))!;
    expect(importItem).toBeDefined();
    // NOTES-2: the open's note is a group — a heading and one element per line.
    const retainedLines = [importItem.querySelector('.notice-group-heading')?.textContent ?? '',
      ...[...importItem.querySelectorAll('.notice-line')].map(li => li.textContent ?? '')]
      .filter(line => line !== '' && !line.includes('Launch refused'));
    expect(retainedLines.length).toBeGreaterThan(0);
    if (format === 'ork') expect(importItem.textContent).toContain('unknown-model');
    await act(async () => { host.querySelector<HTMLButtonElement>('.notice-toggle')!.click(); });
    expect(host.querySelector('.notice-toggle')!.getAttribute('aria-expanded')).toBe('false');
    await act(async () => { button(host, 'Browse motors').click(); });
    await type(input(host, 'Search motor designation'), 'B4');
    const row = () => [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')].find(tr =>
      tr.cells[1]?.textContent === 'Estes' && tr.cells[0]?.textContent?.trim() === 'B4');
    await waitFor(() => !!row(), 'catalogue row');
    await act(async () => { row()!.click(); });
    await act(async () => { button(host, 'Load motor').click(); });
    await waitFor(() => !host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled, 'repaired Launch');
    expect.soft(host.querySelector('.notice-toggle')!.getAttribute('aria-expanded')).toBe('true');
    // Expand manually on a regression so preservation assertions still inspect every notice.
    if (host.querySelector('.notice-toggle')!.getAttribute('aria-expanded') === 'false') {
      await act(async () => { host.querySelector<HTMLButtonElement>('.notice-toggle')!.click(); });
    }
    const bar = host.querySelector('.notice-bar')!;
    const repair = [...bar.querySelectorAll('.notice-item')].find(item =>
      item.textContent?.includes('Check all motor assignments before launching.'))!;
    expect.soft(repair?.classList.contains('notice-warn')).toBe(true);
    for (const line of retainedLines) expect.soft(bar.textContent).toContain(line);
    expect(bar.textContent).not.toContain('Launch refused');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.savedConfigs![0]!.motorLoadoutRefusal).toBeUndefined();
    await act(async () => { repair.querySelector<HTMLButtonElement>('.notice-dismiss')!.click(); });
    expect(bar.textContent).not.toContain('Check all motor assignments before launching.');
    for (const line of retainedLines) expect.soft(bar.textContent).toContain(line);
  }, 30000);

  it('a Launch refusal preserves the import warning in its own dismissible notice', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const refusal = 'Launch refused: check “motor”\n\u200b\u202e ambiguous imported loadout.';
    const displayedRefusal = 'Launch refused: check “motor”[U+200B][U+202E] ambiguous imported loadout.';
    // A saved refused configuration can still carry a motor; exercise the real enabled Launch.
    const xml = exportOrk({ name: 'Refused with import warning', tree, launch: DEFAULT_CONDITIONS,
      configs: [{ id: 'refused', name: null, isDefault: true, motorLoadoutRefusal: refusal, motors: {
        [mount]: { designation: 'C6', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 5 },
      } }],
    }).replace(/<geodeticmethod>.*?<\/geodeticmethod>/g, '<geodeticmethod>unknown-model</geodeticmethod>');
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor');
    await pick(host, new File([xml], 'refused.ork'));
    await waitFor(() => shownName(host) === 'Refused with import warning', 'refused import');
    const launch = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
    await waitFor(() => !launch.disabled, 'loaded motor');
    expect(launch.title).toMatch(/^Flight configuration “.+”\. Launch refused: /);
    expect(launch.title).toContain(displayedRefusal);
    const importText = [...host.querySelectorAll('.notice-item')]
      .find(item => item.textContent?.includes('unknown-model'))!.textContent!;
    await act(async () => { host.querySelector<HTMLButtonElement>('.notice-toggle')!.click(); });
    await act(async () => { launch.click(); });
    expect.soft(host.querySelector('.notice-toggle')!.getAttribute('aria-expanded')).toBe('true');
    // The refusal shows itself; the import warning, collapsed before, waits behind the count.
    const opened = [...host.querySelectorAll('.notice-list > .notice-item')].map(item => item.textContent);
    expect.soft(opened).toHaveLength(1);
    expect.soft(opened[0]).toContain(displayedRefusal);
    expect(host.querySelector('.notice-more')?.textContent).toBe('1 more notice — Show');
    await act(async () => { host.querySelector<HTMLButtonElement>('.notice-more')!.click(); });
    expect.soft([...host.querySelectorAll('.notice-item')].some(item => item.textContent === importText)).toBe(true);
    const refusalItem = [...host.querySelectorAll('.notice-item')].find(item =>
      item.textContent?.includes(displayedRefusal) && !item.textContent.includes('unknown-model'))!;
    expect(refusalItem).toBeDefined();
    expect(localStorage.getItem(RUNS_KEY) ?? '[]').toBe('[]');
    await act(async () => { refusalItem.querySelector<HTMLButtonElement>('.notice-dismiss')!.click(); });
    expect.soft([...host.querySelectorAll('.notice-item')].some(item => item.textContent === importText)).toBe(true);
  }, 30000);

  it.each([
    ['Save .ork', 'too many stored'], ['Copy share link', 'too many stored'],
    ['Save .ork', 'extra custom set'], ['Copy share link', 'extra custom set'],
  ])('K4 refuses %s for %s configurations', async (action, scenario) => {
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor');
    await unmountAll();
    const stored = storedSession()!;
    const count = MAX_ORK_CONFIGURATIONS + (scenario === 'too many stored' ? 1 : 0);
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      ...stored,
      activeConfigId: scenario === 'too many stored' ? 'c0' : null,
      savedConfigs: Array.from({ length: count }, (_, i) => ({
        id: `c${i}`, name: null, isDefault: i === 0, motors: {},
      })),
    }));
    host = await mountApp();
    const writeText = vi.fn(async (_url: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    vi.mocked(saveFile).mockClear();
    try {
      await saveAs(host, action!);
      expect(saveFile).not.toHaveBeenCalled();
      expect(writeText).not.toHaveBeenCalled();
      expect(host.textContent).toContain(action === 'Save .ork' ? 'Save .ork failed' : 'Share link failed');
      expect(host.textContent).toContain('257 flight configurations, past the 256');
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  }, 30000);
});

/**
 * ONLY A FULL-FIDELITY SAVE CLEARS THE GUARD. The .rkt and .CDX1 exports are
 * LOSSY (RockSim drops launch conditions, flight configurations and the
 * measured mass/CG; RASAero keeps launch but drops configurations, measured and
 * flight data), the 3D and table exports are not designs at all, and a share
 * link puts nothing on disk — marking any of them would let the next Open
 * discard exactly what the file does not hold. savedMarkSites.test.ts counted
 * `markSaved` in App.tsx's text (three) and searched two handlers and the share
 * link for it; here every entry of the Save As / Export menu is pressed, read
 * off the menu itself so an entry added later is swept too, and so are the
 * actions that fly. The count is the lint gate's now (eslint.config.mjs
 * refuses any `markSaved` in App.tsx beyond the three reasoned sites): a mark
 * added to an action no test here drives passes every behavioural test, as
 * one on Launch did before the flight case below (AUDIT row 477, review).
 */
describe('only a full-fidelity save clears the unsaved-work guard', () => {
  it.each(['.rkt', '.CDX1'])('reports %s input analysis errors without opening the picker', async ext => {
    const host = await mountApp(); await waitFor(starterStored, 'starter motor');
    vi.spyOn(orkExportMotors, 'orkMotorSet').mockImplementationOnce(() => { throw new Error('loss input failed'); });
    await saveAs(host, `Save ${ext}`, false);
    expect(saveFile).not.toHaveBeenCalled();
    expect(host.textContent).toContain(`${ext === '.rkt' ? 'RockSim' : 'RASAero'} export failed: loss input failed`);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  }, 30_000);

  it('says a failed preview did not finish, without an uncaught timer error', async () => {
    const host = await mountApp(); await waitFor(starterStored, 'starter motor');
    await saveAs(host, 'Save .rkt');
    expect(host.textContent).toContain("The RockSim file format (.rkt) can't store");
    vi.useFakeTimers();
    const motorSet = vi.spyOn(orkExportMotors, 'orkMotorSet').mockImplementation(() => { throw new Error('preview input failed'); });
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Preview changed');
    await act(async () => { await vi.advanceTimersByTimeAsync(501); });
    // Neither the stale count nor silence: the header says the check stopped.
    expect(host.textContent).not.toContain("The RockSim file format (.rkt) can't store");
    expect(host.querySelector('.design-loss-warning')?.textContent).toBe("⚠ Couldn't fully check what the RockSim file format (.rkt) can store");
    motorSet.mockRestore();
    vi.useRealTimers();
  }, 30_000);

  it('a save after an unfinished check reads “not fully checked”, not a count', async () => {
    const host = await mountApp(); await waitFor(starterStored, 'starter motor');
    // A detector inside the check, after the writer's dry run; the writer itself does not use it.
    vi.spyOn(windProfile, 'windProfileSaveNotes').mockImplementation(() => { throw new Error('detector failed'); });
    await saveAs(host, 'Save .rkt', false);
    const dialog = host.ownerDocument.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('could not finish checking what this .rkt file does not keep (detector failed)');
    const anyway = [...dialog!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes(' anyway'))!;
    await act(async () => { anyway.click(); });
    await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'the .rkt to be written');
    await waitFor(() => host.querySelector('.design-save-status')?.textContent === 'Saved as .rkt — not fully checked', 'the save status');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.lossySaved).toMatchObject({ format: 'rkt', incomplete: true });
  }, 30_000);

  it('the ✕ New confirm says the check did not finish rather than dropping the paragraph', async () => {
    const host = await mountApp(); await waitFor(starterStored, 'starter motor');
    await pick(host, new File([fixture(RKT)], 'opened.rkt'));
    await waitFor(() => shownName(host) === RKT_NAME, 'the file to open');
    // An edit, so ✕ New asks before discarding.
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited after open');
    vi.spyOn(orkExportMotors, 'orkMotorSet').mockImplementation(() => { throw new Error('confirm input failed'); });
    await openTab(host, 'Design');
    await act(async () => { button(host, '✕ New').click(); });
    const note = host.querySelector('.replacement-loss')?.textContent;
    expect(note).toContain('You opened “opened.rkt”. The app could not finish checking what this .rkt file does not keep (confirm input failed)');
  }, 30_000);

  it('keeps the lossy mark and autosave through a catalogue relabel after an .ork edit', async () => {
    const host = await mountApp(); await waitFor(starterStored, 'starter motor');
    await saveAs(host, 'Save .ork');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited past ork');
    await saveAs(host, 'Save .rkt');
    const status = host.querySelector('.design-save-status')!.textContent;
    expect(status).toMatch(/^Saved as \.rkt — \d+ items? not stored$/);
    window.dispatchEvent(new Event('pagehide'));
    const previous = storedSession()!.lossySaved!;
    const before = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Estes' && m.designation === 'C6')!;
    await act(async () => { setCatalogueOverlay({ baseGenerated: '', fetchedAt: '', liveCount: 1, added: [],
      changed: [{ motorId: before.motorId, before, after: { ...before, designation: 'C6-UPDATED' }, fields: ['designation'] }],
      removed: [], rejected: [] }); });
    expect(host.querySelector('.design-save-status')!.textContent).toBe(status);
    window.dispatchEvent(new Event('pagehide'));
    const stored = storedSession()!;
    expect(Object.values(stored.mountMotors!).some(m => m.label.includes('C6-UPDATED'))).toBe(true);
    expect(stored.lossySaved).toEqual({ ...previous, mark: designFingerprint({ tree: stored.tree, launch: stored.launch,
      mountMotors: stored.mountMotors ?? {}, savedConfigs: stored.savedConfigs ?? [], activeConfigId: stored.activeConfigId ?? null,
      measured: stored.measured ?? { massKg: null, cgM: null } }) });
    expect(stored.lossySaved!.mark).not.toBe(previous.mark);
    expect(stored.savedMark).not.toBe(stored.lossySaved!.mark);
  }, 30_000);

  // The header's preview is debounced 500 ms; the Open / ✕ New / share confirm
  // must not wait for it. Fake timers hold that preview: with `preview` it has
  // run once, over the design as opened (no Rod angle loss), so a confirm
  // reading it would be stale; without, it has never run for this file.
  it.each([
    ['✕ New', false], ['✕ New', true], ['Open', false], ['Open', true],
  ] as const)('%s names what the opened .rkt does not keep at once (preview ran first: %s)', async (action, preview) => {
    const host = await mountApp(); await waitFor(starterStored, 'starter motor');
    vi.useFakeTimers();
    await pick(host, new File([fixture(RKT)], 'opened.rkt'));
    expect(shownName(host)).toBe(RKT_NAME);
    if (preview) await act(async () => { await vi.advanceTimersByTimeAsync(501); });
    await openTab(host, 'Motors & Configuration');
    await type(input(host, 'Rod angle'), '10');
    if (action === '✕ New') {
      await openTab(host, 'Design');
      await act(async () => { button(host, '✕ New').click(); });
    } else await pick(host, new File([fixture(RKT)], 'next.rkt'));
    const note = host.querySelector('.replacement-loss')?.textContent;
    expect(note).toContain('You opened “opened.rkt”, but it does not keep:');
    expect(note).toContain('Rod angle');
  }, 30_000);

  it('a share link offered on load names what the opened .rkt does not keep, before any preview', async () => {
    let host = await mountApp(); await waitFor(starterStored, 'starter motor');
    await pick(host, new File([fixture(RKT)], 'opened.rkt'));
    await waitFor(() => shownName(host) === RKT_NAME, 'the file to open');
    await openTab(host, 'Motors & Configuration');
    await type(input(host, 'Rod angle'), '10');
    await unmountAll();
    window.location.hash = (await encodeShareFragment(exportOrk({ name: 'Linked', tree: defaultTree() }))).replace(/^#/, '');
    // setTimeout only: the link's decode must still finish, the preview must not run.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    host = await mountApp();
    // Bounded by real time, not a turn count: only setTimeout is faked, and on a loaded CI shard the link's decode
    // needed more than 100 setImmediate turns (v0.239 branch CI). Date.now is not faked here.
    for (const t0 = Date.now(); Date.now() - t0 < 15_000
      && !document.querySelector('[role="dialog"][aria-label="Open design from link"]');) {
      await act(async () => { await new Promise(r => setImmediate(r)); });
    }
    expect(document.querySelector('[role="dialog"][aria-label="Open design from link"]')).not.toBeNull();
    const note = host.querySelector('.replacement-loss')?.textContent;
    expect(note).toContain('You opened “opened.rkt”, but it does not keep:');
    expect(note).toContain('Rod angle');
  }, 30_000);

  it('reuses flight export scans for the preview and lossy save', async () => {
    const host = await mountApp(); await waitFor(starterStored, 'starter motor');
    await saveAs(host, 'Save .rkt');
    vi.useFakeTimers();
    const flightData = vi.spyOn(orkFlightData, 'flightDataForExport');
    const delays = vi.spyOn(orkFlightData, 'flownAutoDelays');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Memoized scans');
    flightData.mockClear(); delays.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(501); });
    await saveAs(host, 'Save .rkt');
    expect(flightData).not.toHaveBeenCalled();
    expect(delays).not.toHaveBeenCalled();
    vi.useRealTimers();
  }, 30_000);
  it.each(['.rkt', '.CDX1'])('V7/V8 keeps the %s snapshot status through undo, redo and reload', async ext => {
    let host = await mountApp(); await waitFor(starterStored, 'starter motor');
    await saveAs(host, 'Save .ork');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Lossy snapshot');
    await saveAs(host, `Save ${ext}`);
    const status = () => host.querySelector('.design-save-status')?.textContent;
    const saved = status();
    expect(saved?.startsWith(`Saved as ${ext}`)).toBe(true);
    await act(async () => { button(host, 'Undo').click(); });
    expect(status()).toBe('Unsaved changes');
    await act(async () => { button(host, 'Redo').click(); });
    expect(status()).toBe(saved);
    await unmountAll(); host = await mountApp();
    expect(status()).toBe(saved);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Changed after reload');
    await unmountAll(); host = await mountApp();
    expect(status()).toBe('Unsaved changes');
  }, 30000);
  it.each(['.rkt', '.CDX1'])('can cancel %s, cancel its picker, and choose .ork instead', async ext => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Cancel test');
    await saveAs(host, `Save ${ext}`, false);
    expect(saveFile).not.toHaveBeenCalled();
    let dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-label')).toBe(`Save in ${ext === '.rkt' ? 'RockSim' : 'RASAero II'} format (${ext})?`);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.textContent).toBe('Save .ork instead');
    await act(async () => { button(dialog, 'Cancel').click(); });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await saveAs(host, `Save ${ext}`, false);
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'cancelled' });
    dialog = host.querySelector('[role="dialog"]')!;
    await act(async () => { button(dialog, `Save ${ext} anyway`).click(); });
    expect(host.querySelector('.design-file-name')?.textContent).toBe('Not saved to a file');
    expect(host.querySelector('.design-save-status')?.textContent).toBe('Unsaved changes');
    await saveAs(host, `Save ${ext}`, false);
    dialog = host.querySelector('[role="dialog"]')!;
    await act(async () => { button(dialog, 'Save .ork instead').click(); });
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe('Cancel_test.ork');
    expect(host.querySelector('.design-save-status')?.textContent).toBe('No unsaved changes');
  }, 30000);

  it.each(['.rkt', '.CDX1'])('shows the real %s refusal before any write', async ext => {
    await mountApp(); await waitFor(starterStored, 'starter motor'); await unmountAll();
    const tree: RocketTree = { name: 'Four stages', components: Array.from({ length: 4 }, (_, i) =>
      ({ type: 'stage', id: `s${i}`, children: [{ type: 'bodytube', id: `b${i}`, length: 0.2, outerRadius: 0.02 }] })) };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...storedSession(), tree, mountMotors: {}, savedConfigs: [] }));
    const host = await mountApp();
    await saveAs(host, `Save ${ext}`, false);
    expect(saveFile).not.toHaveBeenCalled();
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-label')).toBe(`Can't save in ${ext === '.rkt' ? 'RockSim' : 'RASAero II'} format (${ext})`);
    expect(dialog.textContent).toContain('at most 3 stages');
    expect(dialog.textContent).not.toContain('anyway');
    await act(async () => { button(dialog, 'Close').click(); });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  }, 30000);

  it('keeps the snapshot taken before the lossy picker, and adds the loss reminder to New and Open', async () => {
    const host = await mountApp(); await waitFor(starterStored, 'starter motor');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Before picker');
    let release!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await saveAs(host, 'Save .rkt');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'During picker');
    await act(async () => { release({ kind: 'saved', name: 'Before.rkt' }); });
    expect(host.querySelector('.design-save-status')?.textContent).toBe('Unsaved changes');
    await act(async () => { button(host, '✕ New').click(); });
    expect(host.querySelector('.replacement-loss')?.textContent).toContain('You saved “Before.rkt”, but it does not keep:');
    await act(async () => { button(host.querySelector('[role="dialog"]')!, 'Cancel').click(); });
    await pick(host, new File([fixture(RKT)], 'next.rkt'));
    expect(host.querySelector('.replacement-loss')?.textContent).toContain('You saved “Before.rkt”');
    await act(async () => { button(host.querySelector('[role="dialog"]')!, 'Cancel').click(); });
  }, 30000);

  it('gates a lossy save, keeps the .ork guard, and reports the saved format until an edit', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Lossy test');
    await saveAs(host, 'Save .rkt', false);
    expect(saveFile).not.toHaveBeenCalled();
    const dialog = host.querySelector('[role="dialog"][aria-label="Save in RockSim format (.rkt)?"]')!;
    expect(dialog).not.toBeNull();
    const listed = [...dialog.querySelectorAll('li')].map(li => li.textContent!);
    expect(listed.length).toBeGreaterThan(0);
    await act(async () => {
      button(dialog, 'Save .rkt anyway').click();
      // The picker must start in the click itself, before even a microtask.
      expect(saveFile).toHaveBeenCalledOnce();
    });
    expect(saveFile).toHaveBeenCalledOnce();
    expect(host.querySelector('.design-file-name')?.textContent).toBe('Save .rkt offers Lossy_test.rkt — RockSim file');
    expect(host.querySelector('.design-save-status')?.textContent).toBe(`Saved as .rkt — ${listed.length} ${listed.length === 1 ? 'item' : 'items'} not stored`);
    expect(document.title).toMatch(/^\*/);
    for (const loss of listed) expect(host.textContent).toContain(loss);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited');
    expect(host.querySelector('.design-save-status')?.textContent).toBe('Unsaved changes');
    await settle(650);
    await act(async () => { button(host, "The RockSim file format (.rkt) can't store").click(); });
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain('Save .ork');
    await act(async () => { button(host.querySelector('[role="dialog"]')!, 'Close').click(); });
    await saveAs(host, 'Save .ork');
    expect(host.querySelector('.design-save-status')?.textContent).toBe('No unsaved changes');
  }, 30000);
  it.each([1020, 390])('keeps the design save status readable by CSS at %i px, including Fly', async width => {
    const dom = (window as unknown as HappyWindow).happyDOM;
    const originalWidth = window.innerWidth;
    const style = document.createElement('style');
    style.textContent = readFileSync(join(here, 'styles.css'), 'utf8');
    document.head.appendChild(style);
    await act(async () => { dom.setWindowSize({ width }); });
    try {
      const host = await mountApp();
      await waitFor(starterStored, 'the starter motor to be autosaved');
      await pick(host, new File([fixture(RKT)], `${'LongFileName'.repeat(20)}.rkt`));
      await waitFor(() => shownName(host) === RKT_NAME, 'the file to open');
      const name = host.querySelector<HTMLInputElement>('#rocket-name')!;
      await type(name, 'LongRocketName'.repeat(20));
      const row = host.querySelector<HTMLElement>('.design-file')!;
      const label = host.querySelector<HTMLElement>('.design-file-name')!;
      const status = host.querySelector<HTMLElement>('.design-save-status')!;
      expect(row).not.toBeNull();
      expect(row.closest('.app-header-row')).toBeNull();
      expect(getComputedStyle(row).display).toBe('flex');
      expect(getComputedStyle(label).minWidth).toBe('0');
      expect(getComputedStyle(label).textOverflow).toBe('ellipsis');
      expect(getComputedStyle(label).overflow).toBe('hidden');
      expect(getComputedStyle(status).flexShrink).toBe('0');
      expect(status.textContent).toBe('Unsaved changes');
      const fly = [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')]
        .find(b => b.textContent?.trim() === 'Fly')!;
      await act(async () => { fly.click(); });
      // Applied CSS, not browser geometry: real clipping still needs browser QA.
      for (let el: HTMLElement | null = status; el; el = el.parentElement) {
        expect(getComputedStyle(el).display).not.toBe('none');
      }
    } finally {
      await act(async () => { dom.setWindowSize({ width: originalWidth }); });
      style.remove();
    }
  }, 30000);

  it('shows the design save status across tabs, edits, undo, autosave and reload', async () => {
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    const status = () => host.querySelector('.app-header [role="status"][aria-label="Design save status"]');
    expect(status()?.textContent).toBe('No unsaved changes');
    expect(status()?.getAttribute('aria-live')).toBe('polite');
    const name = host.querySelector<HTMLInputElement>('#rocket-name')!;
    const originalName = name.value;
    await type(name, 'A very long rocket name for the persistent header');
    expect(status()?.textContent).toBe('Unsaved changes');
    expect(host.querySelector('.app-header .design-file-name')?.textContent)
      .toBe('Not saved to a file');
    expect(document.title).toBe('*A very long rocket name for the persistent header — MMRocket Sim');
    await act(async () => { button(host, 'Undo').click(); });
    expect(name.value).toBe(originalName);
    expect(status()?.textContent).toBe('No unsaved changes');
    await act(async () => { button(host, 'Redo').click(); });
    for (const tab of ['Motors & Configuration', 'Results', 'Fly'] as const) {
      const tabButton = [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')]
        .find(b => b.textContent?.trim() === tab)!;
      await act(async () => { tabButton.click(); });
      expect(status()?.textContent).toBe('Unsaved changes');
    }
    await unmountAll(); // flush autosave, which must not clear the indicator
    host = await mountApp();
    expect(status()?.textContent).toBe('Unsaved changes');
    await openTab(host, 'Design');
    await saveAs(host, 'Save .ork');
    await settle();
    expect(status()?.textContent).toBe('No unsaved changes');
    await unmountAll();
    host = await mountApp();
    expect(status()?.textContent).toBe('No unsaved changes');
  }, 30000);

  it('keeps the design save status unsaved after a failed file write', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(input(host, 'Measured mass'), '31');
    vi.mocked(saveFile).mockRejectedValueOnce(new Error('disk unavailable'));
    await saveAs(host, 'Save .ork');
    await settle();
    expect(host.textContent).toContain('Save .ork failed');
    expect(await guarded(host)).toBe(true);
  }, 30000);

  it('shows a failed hero image export in the fixed notice strip, not only to a screen reader (review of NOTES-1b, finding 1)', async () => {
    await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    const host = document.body;
    // The hero's ⬇ SVG sits on the canvas, far below the non-sticky header:
    // its failure must be drawn where a sighted user scrolled there can see it.
    vi.mocked(downloadImage).mockImplementationOnce(() => { throw new Error('blob refused'); });
    await act(async () => { button(host, '⬇ SVG').click(); });
    await settle();
    const bar = host.querySelector('.notice-bar')!;
    expect(bar.textContent).toContain('SVG export failed: blob refused');
    expect(bar.querySelector('.message-danger')?.textContent).toContain('Danger: ');
    // Drawn once: the strip, not also the header block for header Save / Export.
    expect(host.querySelector('.file-operation-note')).toBeNull();
    expect(host.querySelector('.notice-announce[role="alert"]')!.textContent).toContain('SVG export failed');
  }, 30000);

  it('shows a failed save once, beside Save / Export, and still announces it (review of NOTES-1, finding 7)', async () => {
    await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    const host = document.body;
    vi.mocked(saveFile).mockRejectedValueOnce(new Error('disk unavailable'));
    await saveAs(host, 'Save .ork');
    await settle();
    // Every visible element whose own text says it: the header's Danger note alone.
    const shown = [...host.querySelectorAll('*')].filter((el) => !el.closest('.sr-only')
      && [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent!.includes('Save .ork failed')));
    expect(shown.map((el) => el.className)).toEqual(['file-operation-note message-tier message-danger']);
    expect(host.querySelector('.notice-bar')?.textContent ?? '').not.toContain('Save .ork failed');
    expect(host.querySelector('.notice-announce[role="alert"]')!.textContent).toContain('Save .ork failed');
    // Its × is the one dismissal.
    const dismiss = host.querySelector<HTMLButtonElement>('[aria-label="Dismiss failed save or export"]')!;
    dismiss.focus();
    await act(async () => {
      dismiss.click();
    });
    expect(host.querySelector('.file-operation-note')).toBeNull();
    expect(host.querySelector('.notice-bar')?.textContent ?? '').not.toContain('Save .ork failed');
    expect(document.activeElement === button(host, 'Save As / Export')).toBe(true);
  }, 30000);

  it('every Save As / Export entry but Save .ork — the share link among them — leaves the design unsaved', async () => {
    const writeText = vi.fn(async (_url: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      const host = await mountApp();
      await waitFor(starterStored, 'the starter motor to be autosaved');
      await type(input(host, 'Measured mass'), '31'); // work worth asking about
      await act(async () => { button(host, 'Save As / Export').click(); });
      const entries = [...host.querySelectorAll('.file-menu button')].map((b) => b.textContent!.trim());
      await act(async () => { button(host, 'Save As / Export').click(); }); // shut it again
      const others = entries.filter((e) => !e.startsWith('Save .ork'));
      // Swept from the menu, so an entry added later is swept too; these are
      // the eight there today, lossy or not a design at all.
      expect(entries.length - others.length).toBe(1);
      expect(others).toEqual(expect.arrayContaining([
        '🔗 Copy share link', 'Save .rkt — RockSim', 'Save .CDX1 — RASAero II', 'Export .obj — 3D geometry',
        'Export .glb — 3D model with colors', 'Export .stl — 3D shell (reference)', 'Export .csv — component data',
        'Export .xlsx — component data',
      ]));
      let didLossySave = false;
      for (const entry of others) {
        const wrote = () => vi.mocked(saveFile).mock.calls.length + writeText.mock.calls.length
          + vi.mocked(openPrintDocument).mock.calls.length;
        const before = wrote();
        await saveAs(host, entry);
        // Each one really wrote (or copied) — a throw would pass vacuously.
        await waitFor(() => wrote() > before, `“${entry}” to write`);
        await settle(0);
        didLossySave ||= entry.startsWith('Save .rkt') || entry.startsWith('Save .CDX1');
        expect(await guarded(host, { allowLossySaved: didLossySave }), `“${entry}” must not clear the unsaved-work guard`).toBe(true);
      }
      // The control: the one full-fidelity save does clear it.
      await saveAs(host, 'Save .ork');
      await settle(0);
      expect(await guarded(host)).toBe(false);
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  }, 30000);

  it('a Save .ork cancelled at the picker leaves the design unsaved; one that writes clears it', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(input(host, 'Measured mass'), '31');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'cancelled' });
    await saveAs(host, 'Save .ork');
    await settle(0);
    expect(vi.mocked(saveFile)).toHaveBeenCalledTimes(1);
    expect(await guarded(host)).toBe(true);
    await saveAs(host, 'Save .ork');
    await settle(0);
    expect(await guarded(host)).toBe(false);
  }, 30000);

  /**
   * The Save-As picker can sit open indefinitely with the user editing behind
   * it. The mark is the design the file holds — taken when Save was pressed —
   * so an edit made while the picker is open is still unsaved work once it
   * writes. (savedMarkSites.test.ts held this as a regex: no `await` between
   * planOrkSave and the download.)
   */
  it('an edit made while the Save-As picker is open is still unsaved once the file is written', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(input(host, 'Measured mass'), '31');
    let written!: (o: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise<SaveOutcome>((r) => { written = r; }));
    await saveAs(host, 'Save .ork');
    await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'the picker to open');
    await type(input(host, 'Measured mass'), '32'); // behind the open picker
    await act(async () => { written({ kind: 'saved', name: 'My Rocket.ork' }); });
    await settle(0);
    // The file holds 31 g; the screen says 32.
    expect(vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0].measured?.massKg).toBeCloseTo(0.031, 9);
    expect(await guarded(host)).toBe(true);
    // Saved again, with nothing moving behind it, the 32 g design is saved.
    await saveAs(host, 'Save .ork');
    await settle(0);
    expect(await guarded(host)).toBe(false);
  }, 30000);

  /**
   * Nor does flying it. A Launch records a run, and the flight-data export and
   * a history row's "📈 Charts" re-fly one; none writes a design file. A mark
   * after Launch's markFlown passed the whole suite until this case (AUDIT
   * row 477, review): the typed 31 g and the flight were then discarded by
   * the next Open without a question.
   */
  it('a Launch, its flight-data export and a Show-charts re-fly leave the design unsaved', async () => {
    const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const host = await mountApp();
    const runs = () => (JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as unknown[]).length;
    const launch = async (n: number) => {
      await act(async () => {
        [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
      });
      await waitFor(() => runs() === n, `flight ${n} to be saved`);
      await settle(0);
    };
    /** ✕ New lives in the Design workspace's header; a flight lands on Results. */
    const guardedOnDesign = async () => { await openTab(host, 'Design'); return guarded(host); };
    try {
      await waitFor(starterStored, 'the starter motor to be autosaved');
      await type(input(host, 'Measured mass'), '31');
      await launch(1);
      expect(await guardedOnDesign(), 'after Launch').toBe(true);
      // A second flight, so the first is a stored run with no plots in memory.
      await launch(2);
      await act(async () => { button(host, '⬇ Flight data (.csv)').click(); });
      await waitFor(() => created.mock.calls.length > 0, 'the flight data to download');
      await settle(0);
      expect(await guardedOnDesign(), 'after the flight-data export').toBe(true);
      await openTab(host, 'Results');
      const history = [...host.querySelectorAll('h2')]
        .find((h) => h.textContent?.startsWith('Saved simulations'))!.parentElement!;
      await act(async () => { button(history, 'Show').click(); });
      await act(async () => { button(host, '📈 Charts').click(); });
      await waitFor(() => ![...host.querySelectorAll('button')].some((b) => b.textContent?.includes('📈 Charts')),
        'the re-fly to draw its charts');
      await settle(0);
      expect(await guardedOnDesign(), 'after the Show-charts re-fly').toBe(true);
    } finally {
      created.mockRestore();
      revoked.mockRestore();
    }
  }, 30000);
});

/**
 * AN OPEN AND ✕ NEW LEAVE A SAVED DESIGN: the design on screen IS the file on
 * disk, or is an empty design nobody would mind losing. Both marks are taken
 * in services/importApply.ts from the plan App writes (tested there by what
 * they do); these are App handing the plan its mark and the launch conditions
 * the plan merges.
 */
describe('an open and ✕ New leave a design that reads saved', () => {
  const spellingCases = ['A simple model rocket.ork', '火箭.ork', 'Skittles.ORK'].flatMap(file =>
    ['Save .ork', 'Save .rkt', 'Save .CDX1'].map(entry => [file, entry] as const));
  it.each(spellingCases)('r3 keeps %s spelling through repeated %s saves and subsequent renames', async (file, entry) => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    const name = file.replace(/\.ork$/i, '');
    await pick(host, new File([exportOrk({ name, tree: { ...defaultTree(), name } })], file));
    await waitFor(() => shownName(host) === name, 'the named file to open');
    const label = () => host.querySelector<HTMLElement>('.design-file-name')!;
    expect(label().textContent).toBe(file);
    expect(label().title).toBe(`Opened from ${file}. Save .ork offers this name.`);
    expect(document.title).toBe(`${name} (${file}) — MMRocket Sim`);
    await type(input(host, 'Measured mass'), '31');
    const ext = entry.slice(6);
    const offer = entry === 'Save .ork' ? file : `${name}.${ext}`;
    const suffix = ext === 'rkt' ? ' — RockSim file' : ext === 'CDX1' ? ' — RASAero II file' : '';
    for (const kind of ['saved', 'downloaded'] as const) {
      vi.mocked(saveFile).mockResolvedValueOnce({ kind, name: offer });
      await saveAs(host, entry);
      expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe(offer);
      expect(label().textContent).toBe(`Save .${ext} offers ${offer}${suffix}`);
      expect(label().title).toContain(`Save .ork offers ${entry === 'Save .ork' ? file : `${name}.ork`}, following the rocket name.`);
      expect(label().title).toContain(`${kind === 'saved' ? 'Saved' : 'Downloaded'} as ${offer}.`);
      expect(document.title).toBe(`${entry === 'Save .ork' ? '' : '*'}${name} (${offer}) — MMRocket Sim`);
    }
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Plastic II');
    expect(label().textContent).toBe(`Save .${ext} offers Plastic_II.${ext}${suffix}`);
    expect(label().title).toContain('Save .ork offers Plastic_II.ork, following the rocket name.');
    expect(document.title).toBe(`*Plastic II (Plastic_II.${ext}) — MMRocket Sim`);
    await saveAs(host, entry);
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe(`Plastic_II.${ext}`);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, name);
    const back = `${safeName(name)}.${ext}`;
    expect(label().textContent).toBe(`Save .${ext} offers ${back}${suffix}`);
    expect(label().title).toContain(`Save .ork offers ${safeName(name)}.ork, following the rocket name.`);
    expect(document.title).toBe(`*${name} (${back}) — MMRocket Sim`);
  }, 60_000);

  it.each(['Save .ork', 'Save .rkt', 'Save .CDX1'])('r2 offers the unchanged opened spaced stem in %s', async entry => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    const name = 'A simple model rocket';
    await pick(host, new File([exportOrk({ name, tree: { ...defaultTree(), name } })], `${name}.ork`));
    await waitFor(() => shownName(host) === name, 'the spaced-name file to open');
    await saveAs(host, entry);
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe(`${name}.${entry.slice(6)}`);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Plastic II');
    await saveAs(host, 'Save .ork');
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe('Plastic_II.ork');
  }, 60_000);

  it.each(['ork', 'rkt', 'CDX1'] as const)('r2 keeps an unnamed opened %s file after a rename', async extension => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    const xml = extension === 'ork'
      ? exportOrk({ name: 'Unnamed', tree: defaultTree() }).replace('<name>Unnamed</name>', '')
      : extension === 'rkt' ? fixture(RKT).replace('<Name>FooBar Test</Name>', '')
        : '<RASAeroDocument><FileVersion>2</FileVersion><RocketDesign>'
          + '<NoseCone><Length>4</Length><Diameter>2</Diameter><Shape>Conical</Shape></NoseCone>'
          + '<BodyTube><Length>12</Length><Diameter>2</Diameter></BodyTube></RocketDesign></RASAeroDocument>';
    await pick(host, new File([xml], `Different.${extension}`));
    await waitFor(() => shownName(host) === 'Different', 'the unnamed file to take its disk name');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()?.designFile).toMatchObject({ via: 'opened', followsRocket: false });
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Plastic');
    await saveAs(host, 'Save .ork');
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe('Different.ork');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()?.designFile?.followsRocket).toBe(false);
  }, 60_000);

  it.each(['ork', 'rkt', 'CDX1'] as const)('r3 compares the original generic name through the real %s open path', async extension => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    const xml = extension === 'ork'
      ? exportOrk({ name: 'Rocket', tree: { ...defaultTree(), name: 'Rocket' } })
      : extension === 'rkt' ? fixture(RKT).replace('<Name>FooBar Test</Name>', '<Name>Rocket</Name>')
        : '<RASAeroDocument><RocketDesign><Comments>Rocket</Comments>'
          + '<NoseCone><Length>4</Length><Diameter>2</Diameter><Shape>Conical</Shape></NoseCone>'
          + '<BodyTube><Length>12</Length><Diameter>2</Diameter></BodyTube></RocketDesign></RASAeroDocument>';
    for (const stem of ['Different', 'Rocket']) {
      await pick(host, new File([xml], `${stem}.${extension}`));
      const discard = [...host.querySelectorAll('button')].find(b => b.textContent === 'Open without saving');
      if (discard) await act(async () => discard.click());
      await waitFor(() => shownName(host) === stem, 'the generic-name file to open');
      window.dispatchEvent(new Event('pagehide'));
      expect(storedSession()?.designFile).toMatchObject({ via: 'opened', followsRocket: stem === 'Rocket' });
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Plastic');
      await saveAs(host, 'Save .ork');
      expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe(stem === 'Rocket' ? 'Plastic.ork' : 'Different.ork');
    }
  }, 60_000);

  it.each(['ork', 'rkt', 'CDX1'] as const)('162 follows a matching opened %s filename through rename, reload and saves', async extension => {
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    const xml = extension === 'ork'
      ? exportOrk({ name: 'Skittles', tree: { ...defaultTree(), name: 'Skittles' } })
      : extension === 'rkt' ? fixture(RKT).replace('<Name>FooBar Test</Name>', '<Name>Skittles</Name>')
        : '<RASAeroDocument><FileVersion>2</FileVersion><RocketDesign><Comments>Skittles</Comments>'
          + '<NoseCone><Length>4</Length><Diameter>2</Diameter><Shape>Conical</Shape></NoseCone>'
          + '<BodyTube><Length>12</Length><Diameter>2</Diameter></BodyTube></RocketDesign></RASAeroDocument>';
    await pick(host, new File([xml], `Skittles.${extension}`));
    await waitFor(() => shownName(host) === 'Skittles', 'Skittles to open');
    expect(host.querySelector('.design-file-name')?.textContent).toMatch(/^Skittles\./);
    expect(host.querySelector('.design-file-name')?.textContent).not.toContain('offers');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Plastic');
    expect(host.querySelector('.design-file-name')?.textContent).toContain(`Opened from Skittles.${extension}; Save`);
    expect(host.querySelector<HTMLElement>('.design-file-name')?.title)
      .toContain('Save .ork offers Plastic.ork, following the rocket name.');
    expect(document.title).toContain(`(Plastic.${extension})`);
    window.dispatchEvent(new Event('pagehide'));
    await unmountAll();
    host = await mountApp();
    expect(host.querySelector('.design-file-name')?.textContent).toContain(`Opened from Skittles.${extension}; Save`);
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: 'Plastic.ork' });
    await saveAs(host, 'Save .ork');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()?.designFile).toEqual({ name: 'Plastic.ork', via: 'saved', format: 'ork', followsRocket: true });
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Plastic II');
    await saveAs(host, 'Save .ork');
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe('Plastic_II.ork');
  }, 60_000);

  it.each(['Save .ork', 'Save .rkt', 'Save .CDX1'])('follows a rocket rename after accepting the suggestion for %s, including autosave', async entry => {
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'New Rocket');
    await saveAs(host, entry);
    await waitFor(() => storedSession()?.designFile !== undefined, 'the saved filename to be autosaved');
    expect(storedSession()?.designFile).toMatchObject({ followsRocket: true });
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed Rocket');
    expect(host.querySelector('.design-file-name')?.textContent).toContain('offers Renamed_Rocket.');
    expect(document.title).toContain('(Renamed_Rocket.');
    await unmountAll();
    host = await mountApp();
    expect(host.querySelector('.design-file-name')?.textContent).toContain('offers Renamed_Rocket.');
    await saveAs(host, 'Save .ork');
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe('Renamed_Rocket.ork');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: 'Typed choice.ork' });
    await saveAs(host, 'Save .ork');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Third rocket');
    await saveAs(host, 'Save .ork');
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe('Typed choice.ork');
  }, 30_000);

  it('uses the rocket name at the save snapshot when a rename happens behind the picker', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Before picker');
    let written!: (out: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { written = resolve; }));
    await saveAs(host, 'Save .ork');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'After picker');
    await act(async () => { written({ kind: 'saved', name: 'Before_picker.ork' }); });
    expect(host.querySelector('.design-file-name')?.textContent).toBe('Save .ork offers After_picker.ork');
    await saveAs(host, 'Save .ork');
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe('After_picker.ork');
  }, 30_000);

  it.each(['Save .ork', 'Save .rkt', 'Save .CDX1'])('keeps an opened disk stem after accepting its own name in %s and renaming', async entry => {
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await pick(host, new File([exportOrk({ name: 'Goblin', tree: { ...defaultTree(), name: 'Goblin' } })], 'Different disk.ork'));
    await waitFor(() => shownName(host) === 'Goblin', 'Goblin to open');
    await type(input(host, 'Measured mass'), '31');
    await saveAs(host, entry);
    await settle();
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toMatch(/^Different disk\.(ork|rkt|CDX1)$/);
    expect(host.querySelector('.design-file-name')?.textContent).not.toContain('offers');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Goblin Mk2');
    expect(document.title).toMatch(/\(Different disk\.(ork|rkt|CDX1)\)/);
    await unmountAll();
    host = await mountApp();
    expect(storedSession()?.designFile).toMatchObject({ followsRocket: false });
    await saveAs(host, 'Save .ork');
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe('Different disk.ork');
  }, 30_000);

  it('keeps the opened file name separate from the rocket name, and remembers a real Save As', async () => {
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    const fileName = 'Mon fusée (test).RKT';
    await pick(host, new File([fixture(RKT)], fileName));
    await waitFor(() => shownName(host) === RKT_NAME, 'the file to open');
    const label = () => host.querySelector<HTMLElement>('.design-file-name')!;
    expect(label().textContent).toBe(`${fileName} \u2014 RockSim file`);
    expect(label().title).toContain(`Opened from ${fileName}. Save .ork offers Mon fusée (test).ork.`);
    expect(document.title).toBe(`FooBar Test (${fileName}) — MMRocket Sim`);
    await unmountAll();
    host = await mountApp();
    expect(label().textContent).toBe(`${fileName} \u2014 RockSim file`);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Different rocket');
    expect(document.title).toBe(`*Different rocket (${fileName}) — MMRocket Sim`);
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: 'Chosen name.ork' });
    await saveAs(host, 'Save .ork');
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe('Mon fusée (test).ork');
    expect(label().textContent).toBe('Chosen name.ork');
    expect(label().title).toBe('Saved as Chosen name.ork. Save .ork offers this name.\nSave keeps the original base name when you rename the rocket.');
    expect(document.title).toBe('Different rocket (Chosen name.ork) — MMRocket Sim');
    await unmountAll();
    host = await mountApp();
    expect(label().textContent).toBe('Chosen name.ork');
    expect(storedSession()?.designFile).toEqual({ name: 'Chosen name.ork', via: 'saved', format: 'ork', followsRocket: false });
    await act(async () => { button(host, '✕ New').click(); });
    expect(label().textContent).toBe('Not saved to a file');
    expect(document.title).toBe('New Rocket — MMRocket Sim');
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()).not.toHaveProperty('designFile');
  }, 30000);

  it('successful design saves change the file name; cancelled saves and other exports keep it', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await pick(host, new File([fixture(RKT)], 'Original file.rkt'));
    await waitFor(() => shownName(host) === RKT_NAME, 'the file to open');
    const label = () => host.querySelector<HTMLElement>('.design-file-name')!;
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'cancelled' });
    await saveAs(host, 'Save .ork');
    expect(label().textContent).toBe('Original file.rkt \u2014 RockSim file');
    vi.mocked(saveFile).mockRejectedValueOnce(new Error('disk unavailable'));
    await saveAs(host, 'Save .ork');
    expect(label().textContent).toBe('Original file.rkt \u2014 RockSim file');
    for (const [entry, expected] of [
      ['Save .rkt', 'Original file.rkt'], ['Save .CDX1', 'Original file.CDX1'],
      ['Export .csv', 'FooBar_Test-components.csv'], ['Export .obj', 'FooBar_Test.obj'],
    ]) {
      const before = vi.mocked(saveFile).mock.calls.length;
      await saveAs(host, entry!);
      await waitFor(() => vi.mocked(saveFile).mock.calls.length > before, `${entry} to write`);
      expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe(expected);
      expect(label().textContent).toBe(entry === 'Save .rkt' ? 'Original file.rkt \u2014 RockSim file' : 'Original file.CDX1 \u2014 RASAero II file');
    }
    await saveAs(host, 'Save .ork');
    expect(label().textContent).toBe('Original file.ork');
    expect(label().title).toContain('Downloaded as Original file.ork.');
    expect(label().title).toContain('browser may have saved it under another name');
  }, 30000);

  it.each(['', '   '])('Dec21:BX-14 shares and exports a blank design as Rocket (%j)', async name => {
    const host = await mountApp();
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, name);
    expect(shownName(host)).toBe('Rocket');
    expect(document.title).toBe('*Rocket — MMRocket Sim');
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      await saveAs(host, 'Copy share link');
      await waitFor(() => writeText.mock.calls.length === 1, 'share clipboard');
      const xml = await decodeShareFragment(new URL(writeText.mock.calls[0]![0]).hash);
      expect(importOrk(xml).tree.name).toBe('Rocket');
      expect(host.textContent).toContain('Share link copied for “Rocket”');
      await saveAs(host, 'Export .csv');
      expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe('Rocket-components.csv');
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('Dec21:BX-14 opens an older share payload with an empty name as Rocket', async () => {
    window.location.hash = (await encodeShareFragment(exportOrk({ name: '', tree: defaultTree() }))).replace(/^#/, '');
    const host = await mountApp();
    await waitFor(() => shownName(host) === 'Rocket', 'the nameless share link to open');
    await saveAs(host, 'Save .ork');
    expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe('Rocket.ork');
  });

  it.each(['CDX1', 'rkt'])('BX26-8 writes the displayed name in .%s without editing the source design', async ext => {
    const comment = 'Old & note\nSecond line';
    const tree = { ...defaultTree(), name: '', provenance: { comment } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, mountMotors: {},
      appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    const check = vi.spyOn(formatLoss, 'checkFormatLossSafely');
    await saveAs(host, `Save .${ext}`);
    await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, `the .${ext} save`);
    const [blob, options] = vi.mocked(saveFile).mock.calls[0]!;
    expect(options.suggestedName).toBe(`Rocket.${ext}`);
    expect(check.mock.lastCall?.[1].tree.name).toBe('');
    const xml = parseXml(await (blob as Blob).text(), 'Malformed export');
    if (ext === 'CDX1') expect(xml.querySelector('RocketDesign > Comments')?.textContent).toBe(`Rocket\n${comment}`);
    else expect(xml.querySelector('RocketDesign > Name')?.textContent).toBe('Rocket');
  });

  it('an opened file reads saved, and so does the empty design ✕ New leaves', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(input(host, 'Measured mass'), '31');
    await pick(host, new File([fixture(RKT)], RKT));
    await act(async () => { button(document.body, 'Open without saving').click(); });
    await waitFor(() => shownName(host) === RKT_NAME, 'the file to open');
    // ✕ New goes straight through — nothing to lose — and leaves an empty design…
    expect(await guarded(host)).toBe(false);
    expect(shownName(host)).not.toBe(RKT_NAME);
    // …which reads saved too: a second ✕ New does not ask about it.
    expect(await guarded(host)).toBe(false);
  }, 30000);

  /**
   * A WIND TYPED WHILE A FILE OPENS (audit 2026-09-22, row 304). Opening is
   * asynchronous; the open's own closure holds the launch conditions of the
   * render that started it. App hands the plan the launch as it stands after
   * the open's last await, so the typed wind is kept AND is in the mark. (The
   * render's copy loses the wind — savedMarkSites.test.ts held the hand-off as
   * a string match.) The app reads only a .rkt's launch site, never its wind,
   * so nothing in the file competes with the wind.
   */
  it('keeps a wind typed while a file is opening, and the opened design reads saved', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await openTab(host, 'Motors & Configuration');
    const held = heldFile(fixture(RKT), RKT);
    await pick(host, held.file); // clean first visit: opens with no question
    await type(input(host, 'Wind avg'), '8');
    await act(async () => { held.release(); });
    await answerLateOpen(host, 'Continue opening');
    await waitFor(() => shownName(host) === RKT_NAME, 'the file to open');
    expect(input(host, 'Wind avg').value).toBe('8');
    await openTab(host, 'Design');
    expect(await guarded(host)).toBe(false);
  }, 30000);
});

/**
 * THE AUTOSAVE KEEPS A FILE'S UNRESOLVED MOTOR REFERENCES (audit 2026-09-22,
 * row 299). A file naming a motor the catalogue lacks keeps the reference so
 * Save .ork writes it back instead of an empty mount. With no flight
 * configuration to hold it — here a .ork with no declaration or motor ID —
 * the working set is its only copy, and a reload used to lose it. Also cover
 * a motor ID that infers a configuration. App writes it with the autosave and reads it back at
 * restore (services/configSync.ts restoreUnmatchedRefs, tested there);
 * savedMarkSites.test.ts held both hand-offs as regexes. The autosave effect's
 * dependency list, which it also matched, is the lint gate's: removing
 * `unmatchedRefs` from it is a react-hooks/exhaustive-deps warning, and the
 * deploy runs lint with --max-warnings 0.
 */
describe('a reload keeps the motor a file names but the catalogue lacks', () => {
  it('asks before replacing a design after clearing its only unresolved motor', async () => {
    const tree = { ...defaultTree(), name: 'Unresolved' };
    const mount = motorMounts(tree)[0]!.id!;
    const xml = exportOrk({ name: 'Unresolved', tree,
      motors: { [mount]: { designation: 'ZQ9999X', manufacturer: 'AeroTech', diameter: 0.018, length: 0.07, delay: 5 } },
    }).replace(/<motorconfiguration\b[\s\S]*?<\/motorconfiguration>/g, '').replace(/(<motor) configid="[^"]*"/g, '$1');
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await pick(host, new File([xml], 'Unresolved.ork'));
    await waitFor(() => shownName(host) === 'Unresolved', 'the file to open');
    expect(host.querySelector('[aria-label="Design save status"]')?.textContent).toBe('No unsaved changes');
    await openTab(host, 'Motors & Configuration');
    await chooseConfiguration(host, '');
    expect(host.querySelector('[aria-label="Design save status"]')?.textContent).toBe('Unsaved changes');
    await settle(600);
    await unmountAll();
    expect(storedSession()?.workingRefsMarkVersion).toBe(1);
    host = await mountApp();
    expect(host.querySelector('[aria-label="Design save status"]')?.textContent).toBe('Unsaved changes');
    await openTab(host, 'Design');
    expect(await guarded(host)).toBe(true);
  }, 30_000);

  it.each([
    [false, false], [false, true], [true, false], [true, true],
  ])('survives a reload, and Save .ork writes it back (inferred ID %s, unknown dimensions %s)', async (inferred, unknownDimensions) => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!;
    let xml = exportOrk({
      name: 'Unresolved', tree: { ...tree, name: 'Unresolved' },
      motors: { [mount.id!]: { designation: 'ZQ9999X', manufacturer: 'AeroTech', diameter: 0.018, length: 0.07, delay: 5 } },
    }).replace(/<motorconfiguration\b[\s\S]*?<\/motorconfiguration>/g, '');
    // A motor ID now infers a configuration even without a declaration.
    // Remove it as well to exercise the original session-only path.
    if (!inferred) xml = xml.replace(/(<motor) configid="[^"]*"/g, '$1');
    if (unknownDimensions) xml = xml.replace(/(<motor\b[^>]*>)[\s\S]*?<\/motor>/g,
      block => block.replace(/<(diameter|length)>[^<]*<\/\1>/g, ''));
    vi.mocked(exportOrk).mockClear();
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await pick(host, new File([xml], 'Unresolved.ork'));
    await waitFor(() => shownName(host) === 'Unresolved', 'the file to open');
    await settle(600);
    await unmountAll();
    if (!inferred) expect(storedSession()?.savedConfigs ?? []).toEqual([]);
    else expect(storedSession()?.savedConfigs).toHaveLength(1);

    host = await mountApp();
    await settle(50);
    await saveAs(host, 'Save .ork');
    await settle(0);
    const written = vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0].motors!;
    expect(Object.values(written).map((m) => m.designation)).toEqual(['ZQ9999X']);
    expect(Object.values(written)[0]).toMatchObject({
      manufacturer: 'AeroTech', delay: 5,
      diameter: unknownDimensions ? 0 : 0.018, length: unknownDimensions ? 0 : 0.07,
    });
    const saved = await (vi.mocked(saveFile).mock.calls.at(-1)![0] as Blob).text();
    expect(saved).toContain('<designation>ZQ9999X</designation>');
    const savedMotor = saved.match(/<motor\b[^>]*>[\s\S]*?<\/motor>/)![0];
    if (unknownDimensions) expect(savedMotor).not.toMatch(/<(diameter|length)>/);
    else {
      expect(savedMotor).toContain('<diameter>0.018</diameter>');
      expect(savedMotor).toContain('<length>0.07</length>');
    }
  }, 30000);
});

/** The starter rocket with a two-pod set on its body tube, the pods' mount `pod-mmt`. */
const podTree = (t: RocketTree): RocketTree => {
  const body = t.components[0]!.children!.find((n) => n.type === 'bodytube')!;
  return addChild(t, body.id!, {
    type: 'podset', id: 'pods', name: 'Side pods', instanceCount: 2, children: [{
      type: 'bodytube', id: 'pod-bt', name: 'Pod tube', length: 0.1, outerRadius: 0.01, thickness: 0.0005,
      children: [{
        type: 'innertube', id: 'pod-mmt', name: 'Pod MMT', motorMount: true,
        length: 0.07, outerRadius: 0.0095, thickness: 0.0003,
      } as ComponentNode],
    } as ComponentNode],
  } as ComponentNode);
};

it('J4 r3 image exports disclose an unresolved imported motor beside a loaded motor', async () => {
  const tree = podTree(defaultTree());
  const core = motorMounts(tree).find(m => m.id !== 'pod-mmt')!.id!;
  const [fixture] = parseEng('Fixture-C 18 70 5 0.01 0.024 Test\n0 0\n0.1 12\n1 0');
  const row = { ...exToDbEntry(fixture!), motorId: 'fixture-core', manufacturerAbbrev: 'Test' };
  const motor = mountMotorFromDb(row, exToMotorSpec(fixture!, 5), 5, { event: 'automatic', delay: 0 });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [core]: motor },
    unmatchedRefs: { 'pod-mmt': { designation: 'ZQ9999X', manufacturer: 'Home', diameter: 0.018, length: 0.07, delay: 5 } },
    launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1 }));
  const host = await mountApp();
  await openTab(host, 'Motors & Configuration');
  expect([...host.querySelectorAll('.motor-db-meta')].some(el => el.textContent === motor.label)).toBe(true);
  await openTab(host, 'Design');
  const vitalsRecovery = [...host.querySelectorAll('.vitals-item')].find(el => el.querySelector('.vitals-label')?.textContent === 'Recovery')!;
  expect.soft(vitalsRecovery.getAttribute('title')).toContain('Pod MMT');
  expect.soft(host.querySelector('.vitals-item-mass .vitals-value')?.textContent).toContain('Pod MMT');
  expect(host.textContent).toContain('Live CG and stability use only the installed motors (motor not loaded at Pod MMT).');
  const chip = host.querySelector('.stats-chip')!;
  const fold = chip.querySelector<HTMLButtonElement>('.stats-chip-fold')!;
  if (chip.classList.contains('stats-chip-folded')) await act(async () => { fold.click(); });
  const chipMass = [...chip.querySelectorAll('.stats-chip-row')].find(row => row.textContent?.startsWith('Mass loaded'));
  expect.soft(chipMass?.querySelector('.stats-chip-value')?.textContent).toBe('Unavailable');
  expect.soft(chipMass?.querySelector('[title]')?.getAttribute('title') ?? '').toContain('Pod MMT');
  expect([...host.querySelectorAll('.tree-schematic svg text')].some(el => el.textContent === 'CG')).toBe(true);
  await act(async () => { button(host, '⬇ SVG').click(); });
  const svg = vi.mocked(downloadImage).mock.calls.at(-1)![0];
  expect(svg).toContain('Complete-loadout mass, CG and stability unavailable');
  expect(svg).toContain('Unresolved motor mount: Pod MMT');
  expect(svg).not.toContain('data-loadout-figures');
  expect(svg).not.toContain('Launch mass');
  expect(svg).not.toContain('some motors could not be installed');
  expect(host.querySelector('.recovery-sizing')?.textContent).toContain('Pod MMT');
  await act(async () => button(host, 'Show CD vs Mach').click());
  await act(async () => button(host, 'Show CP vs roll-plane angle').click());
  const rollPlane = host.querySelector('.roll-plane-panel')!;
  expect(rollPlane.textContent).toContain('Complete-loadout mass, CG and stability unavailable (motor not loaded at Pod MMT).');
  expect(rollPlane.textContent).toContain('Launch CG: unavailable; launch mass: unavailable.');
}, 30_000);

const overBudgetExMotor = () => ({
  ...parseEng('ArchiveTest 18 70 5 0.010 0.024 Test\n0 0\n0.1 12\n1.2 0\n')[0]!,
  delays: '5' + ' '.repeat(MAX_EX_ARCHIVE_BYTES),
});

it('S1d-1 keeps New guarded after a real .ork archive-budget omission on download', async () => {
  const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
  const ex = overBudgetExMotor();
  addExMotors([ex]);
  const loaded = mountMotorFromDb(exToDbEntry({ ...ex, delays: '5' }), exToMotorSpec(ex, 5), 5,
    { event: 'automatic', delay: 0 }, { exMotorId: ex.motorId });
  const state = { tree, mountMotors: { [mount]: loaded }, launch: DEFAULT_CONDITIONS,
    measured: { massKg: null, cgM: null }, savedConfigs: [], activeConfigId: null };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...state,
    savedMark: designFingerprint(state), configLayers: 1, appVersion: APP_VERSION, savedAt: Date.now() }));
  const host = await mountApp();
  expect(host.querySelector('.design-save-status')?.textContent).toBe('No unsaved changes');
  await saveAs(host, 'Save .ork');
  const blob = vi.mocked(saveFile).mock.calls.at(-1)![0] as Blob;
  expect(importOrk(await blob.text()).motors).toEqual({});
  expect(host.textContent).toContain('saved the design without this motor');
  expect(await guarded(host)).toBe(true);
}, 30_000);

it('S1d-1 guards New when the first native Save overwrites a clean opened .ork with an omission', async () => {
  const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
  const ex = overBudgetExMotor();
  addExMotors([ex]);
  const name = 'External EX';
  const xml = exportOrk({ name, tree, motors: { [mount]: {
    designation: ex.designation, manufacturer: ex.realManufacturer, diameter: 0.018, length: 0.07, delay: 5,
  } } });
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await pick(host, new File([xml], `${name}.ork`));
  await waitFor(() => shownName(host) === name, 'the external .ork to open');
  expect(host.querySelector('.design-save-status')?.textContent).toBe('No unsaved changes');
  expect(host.querySelector('.vitals-item-flight')?.textContent).toContain(ex.designation);
  vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'saved', name: `${name}.ork`, destination: {} });
  await saveAs(host, 'Save .ork');
  expect(vi.mocked(saveFile).mock.lastCall?.[1].suggestedName).toBe(`${name}.ork`);
  const blob = vi.mocked(saveFile).mock.lastCall![0] as Blob;
  expect(importOrk(await blob.text()).motors).toEqual({});
  expect(host.textContent).toContain('saved the design without this motor');
  expect(await guarded(host)).toBe(true);
}, 30_000);

it('S1d-5 and Dec21:S1d-b9 disclose the omitted Mach-Alt table in the filename and both receipts', async () => {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: defaultTree(), mountMotors: {},
    launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(), fileMachAlt: [[0.5, 1000], [1, 1500]],
    designFile: { name: 'Table.CDX1', format: 'cdx1', via: 'opened' } }));
  const host = await mountApp();
  expect(host.querySelector('.design-file-name')?.getAttribute('title')).toContain('leaves out the RASAero Mach-Alt table');
  await waitFor(() => Boolean(host.querySelector('.design-loss-warning')), 'design format loss check');
  expect(host.querySelector('.design-loss-warning')?.textContent).toContain('Save .ork leaves out the RASAero Mach-Alt table. Save .CDX1 keeps it.');
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    await saveAs(host, 'Save .ork');
    const loss = 'leaves out the RASAero Mach-Alt table';
    expect.soft(host.querySelector('.notice-bar')?.textContent ?? host.textContent).toContain(loss);
    await saveAs(host, 'Copy share link');
    await waitFor(() => writeText.mock.calls.length > 0, 'share clipboard');
    const receipt = [...host.querySelectorAll('.notice-item')].find(item => item.textContent?.includes('Share link copied'));
    expect(receipt?.textContent ?? host.textContent).toMatch(/Share link copied[^]*leaves out the RASAero Mach-Alt table/);
  } finally { delete (navigator as { clipboard?: unknown }).clipboard; }
});

it('shows the desktop OR cord note when saving .ork and keeps it out of the share receipt', async () => {
  const tree: RocketTree = { name: 'Equal cord lengths', components: [{ type: 'stage', id: 'stage', children: [
    { type: 'bodytube', id: 'tube', length: 0.4, outerRadius: 0.025, thickness: 0.001, children: [
      { type: 'shockcord', id: 'cord', cordLength: 0.3, packedLength: 0.3 },
      { type: 'parachute', id: 'chute', diameter: 0.3, spillHoleDiameter: 0.06 },
    ] },
  ] }] };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, mountMotors: {},
    appVersion: APP_VERSION, savedAt: Date.now() }));
  const host = await mountApp();
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    await saveAs(host, 'Copy share link');
    await waitFor(() => writeText.mock.calls.length > 0, 'share clipboard');
    expect(host.textContent).toContain('Share link copied');
    expect(host.textContent).not.toContain('desktop OR opens this shock cord at 400 mm');
    await saveAs(host, 'Save .ork');
    expect(host.textContent).toContain('desktop OR opens this shock cord at 400 mm');
    expect(host.textContent).not.toMatch(/desktop OR ignores parachute spill holes/);
  } finally { delete (navigator as { clipboard?: unknown }).clipboard; }
});

it.each([false, true])('shows desktop OR compatibility apart from RockSim losses (rail button: %s)', async hasLoss => {
  const tree: RocketTree = { name: 'RockSim cant', components: [{ type: 'stage', id: 'stage', children: [
    { type: 'bodytube', id: 'tube', length: 0.3, outerRadius: 0.025, thickness: 0.001, children: [
      { type: 'trapezoidfinset', id: 'fins', rootChord: 0.05, tipChord: 0.025, height: 0.03, cant: 0.05 },
      ...(hasLoss ? [{ type: 'railbutton' as const, id: 'button' }] : []),
    ] },
  ] }] };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, mountMotors: {},
    appVersion: APP_VERSION, savedAt: Date.now() }));
  const host = await mountApp();
  const compatibility = /desktop OR drops fin cant/;
  await saveAs(host, 'Save .rkt', false);
  let lossCount = 0;
  if (hasLoss) {
    expect(saveFile).not.toHaveBeenCalled();
    const dialog = host.querySelector('[role="dialog"]')!;
    const lost = dialog.querySelector('[aria-label="Items lost on save"]')!;
    expect(lost.textContent).toContain('Rail buttons');
    expect(lost.textContent).not.toMatch(compatibility);
    expect(dialog.querySelector('[aria-label="Desktop OR compatibility"]')?.textContent).toMatch(compatibility);
    lossCount = lost.querySelectorAll('li').length;
    await act(async () => { button(dialog, 'Save .rkt anyway').click(); });
  }
  expect(saveFile).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelector('.notice-bar')?.textContent ?? host.textContent).toMatch(compatibility);
  if (hasLoss) {
    const header = host.querySelector<HTMLButtonElement>('.design-loss-warning')!;
    expect(header.textContent).toContain(`can't store ${lossCount} items`);
    expect(host.querySelector('.design-save-status')?.textContent).toBe(`Saved as .rkt — ${lossCount} items not stored`);
  } else {
    const header = button(host, 'Desktop OR compatibility for .rkt');
    expect(header.textContent).toBe('Desktop OR compatibility for .rkt');
    expect(host.querySelector('.design-save-status')?.textContent).toBe('Saved as .rkt, not .ork');
    expect(host.querySelector('.design-save-status-lossy')).toBeNull();
    await act(async () => { header.click(); });
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toMatch(compatibility);
    expect(dialog.textContent).not.toMatch(/will be lost|can't store/);
  }
});

it('v0.298 r3 restores an imported mass length through Undo after Scale', async () => {
  const host = await mountApp();
  await pick(host, new File([`<RockSimDocument><DesignInformation><RocketDesign><Name>Imported mass length</Name>
    <StageCount>1</StageCount><Stage3Parts><BodyTube><Len>300</Len><OD>40</OD><ID>38</ID>
      <AttachedParts><MassObject><Name>Sled</Name><TypeCode>0</TypeCode><Len>1524</Len>
        <KnownMass>100</KnownMass></MassObject></AttachedParts>
    </BodyTube></Stage3Parts></RocketDesign></DesignInformation></RockSimDocument>`], 'mass.rkt'));
  await waitFor(() => shownName(host) === 'Imported mass length', 'the imported mass object');
  await act(async () => button(host, 'Scale').click());
  await type(document.getElementById('scale-factor') as HTMLInputElement, '2');
  await act(async () => button(document, 'Scale to 200').click());
  const savedLength = async () => {
    const count = vi.mocked(saveFile).mock.calls.length;
    await saveAs(host, 'Save .rkt');
    await waitFor(() => vi.mocked(saveFile).mock.calls.length > count, 'the RockSim save');
    const xml = await (vi.mocked(saveFile).mock.lastCall![0] as Blob).text();
    return xml.match(/<MassObject>[\s\S]*?<\/MassObject>/)?.[0];
  };
  expect(await savedLength()).toContain('<Len>600</Len>');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-history-button="undo"]')!.click());
  expect(await savedLength()).toContain('<Len>1524</Len>');
}, 30000);

it('S1d-5 lists the omitted Mach-Alt table in the .rkt confirmation and save receipt', async () => {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: defaultTree(), mountMotors: {},
    launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(), fileMachAlt: [[0.5, 1000], [1, 1500]] }));
  const host = await mountApp();
  await saveAs(host, 'Save .rkt', false);
  const dialog = host.querySelector('[role="dialog"]');
  const loss = 'leaves out the RASAero Mach-Alt table';
  expect.soft(dialog?.textContent).toContain(loss);
  expect(saveFile).not.toHaveBeenCalled();
  await act(async () => { button(dialog!, 'Save .rkt anyway').click(); });
  await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'the confirmed .rkt save');
  expect(host.querySelector('.notice-bar')?.textContent ?? host.textContent).toContain(loss);
});

it('S7c-12 a superseded browser Open stops before matching the remaining configurations', async () => {
  const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
  const motors = (designation: string) => ({ [mount]: { designation, manufacturer: 'Test', diameter: 0.018, length: 0.07, delay: 5 } });
  const oldXml = exportOrk({ name: 'Superseded', tree, configs: [
    { id: 'old-first', name: 'First', isDefault: true, motors: motors('FirstCurve') },
    { id: 'old-second', name: 'Second', isDefault: false, motors: motors('SecondCurve') },
  ] });
  const freshXml = exportOrk({ name: 'Newest', tree });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const match = vi.spyOn(motorMatch, 'matchImportedMotor').mockImplementation(async ref => {
    if (ref.designation === 'FirstCurve') await gate;
    return { note: '' };
  });
  const host = await mountApp();
  await pick(host, new File([oldXml], 'Superseded.ork'));
  await waitFor(() => match.mock.calls.length > 0, 'first match');
  await pick(host, new File([freshXml], 'Newest.ork'));
  await waitFor(() => shownName(host) === 'Newest', 'newer open');
  await act(async () => { release(); await gate; });
  expect(match.mock.calls.map(([ref]) => ref.designation)).toEqual(['FirstCurve']);
});

/**
 * WHAT A Save .ork HANDS THE WRITER FOR EACH MOTOR (audit 2026-09-30, item 23).
 * Turning a mount's motor record into the writer's <motor> — an EX motor's
 * real maker, an Auto delay, the weighed pad mass on the primary alone, a
 * stored configuration's own motors and the references it could not load —
 * was App's own closures, which nothing but a mounted App could reach. One
 * design that takes every branch, and what App hands exportOrk for it.
 */
describe('what a Save .ork hands the writer for each motor', () => {
  /** An imported X99 in the EX library, as one vendor's file named it. */
  const exEntry = (motorId: string, realManufacturer: string) => ({
    motorId, designation: 'X99', realManufacturer, diameter: 18, length: 70, totalWeightG: 24, propWeightG: 12,
    delays: '4', samples: [{ time: 0, thrust: 0 }, { time: 0.5, thrust: 10 }, { time: 1, thrust: 0 }],
  });

  it('the EX motor’s maker, the provisional Auto delay, one pad mass per configuration, a stored configuration’s references', async () => {
    const tree = podTree(defaultTree());
    const core = motorMounts(tree).find((m) => m.id !== 'pod-mmt')!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    // Two vendors' X99, Acme's first: a find by designation alone takes Acme's.
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([
      exEntry('ex:acme-x99', 'Acme'), exEntry('ex:loki-x99', 'Loki'),
    ]));
    const auto: MountMotor = { ...c6, label: 'C6 (auto delay)', meta: { ...c6.meta, autoDelay: true } };
    const ex: MountMotor = {
      ...c6, label: 'X99-4', spec: { ...c6.spec, designation: 'X99', ejectionDelay: 4 },
      meta: { label: 'X99-4', manufacturer: 'EX', exMotorId: 'ex:loki-x99', type: 'reload', orkDigest: 'not-an-ex-digest' },
      // Weighed on a record that is not the primary's: never written.
      padMassKg: 0.3, padMassWeighedWith: 'stale',
    };
    const fixed: MountMotor = {
      ...c6, label: 'C6-3', spec: { ...c6.spec, ejectionDelay: 3 },
      meta: { ...c6.meta, orkManufacturer: 'Estes Industries', orkMotorId: c6.meta.motorId, orkType: 'single', orkDigest: 'abc123' },
      padMassKg: 0.25, padMassWeighedWith: 'weighed',
    };
    const working = { [core]: auto, 'pod-mmt': ex };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: working, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      activeConfigId: 'A',
      savedConfigs: [
        { id: 'A', name: null, isDefault: true, motors: working },
        {
          id: 'B', name: 'Backup', isDefault: false, motors: { [core]: fixed },
          // On the pod, which B has nothing loaded on; its pad mass is not the primary's.
          unmatchedRefs: { 'pod-mmt': { designation: 'ZQ9999X', manufacturer: 'AeroTech', diameter: 0.018, length: 0.07, delay: 6, padMassKg: 0.5 } },
          deployments: { chute: { deployEvent: 'altitude', deployAltitude: 150 } },
        },
      ],
    }));
    const host = await mountApp();
    await settle(50);
    await saveAs(host, 'Save .ork');
    await settle(0);

    const written = vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0];
    const size = { diameter: c6.spec.diameter, length: c6.spec.length };
    const ignition = { ignitionEvent: c6.ignition.event, ignitionDelay: c6.ignition.delay };
    // No flight yet, so the Auto mount goes out at its provisional delay, and says so.
    const autoOut = {
      designation: 'C6', manufacturer: 'Estes', type: 'single', ...size, delay: 5,
      autoDelay: true, autoDelayFrom: 'provisional', ...ignition, nozzleMotorId: c6.meta.motorId,
    };
    // Loki's, by the pinned library id; no digest, which is over desktop's own file.
    const exOut = { designation: 'X99', manufacturer: 'Loki', ...size, delay: 4, exDelays: '4', ...ignition,
      exMotorId: 'ex:loki-x99', nozzleMotorId: 'ex:loki-x99', exMotorSpec: ex.spec };
    expect(written.motors).toEqual({ [core]: autoOut, 'pod-mmt': exOut });
    expect(written.configs).toEqual([
      { id: 'A', name: null, isDefault: true, motors: { [core]: autoOut, 'pod-mmt': exOut },
        deployments: {}, separations: {}, ignitions: {} },
      {
        id: 'B', name: 'Backup', isDefault: false,
        motors: {
          [core]: {
            designation: 'C6', manufacturer: 'Estes Industries', type: 'single', digest: 'abc123', ...size, delay: 3,
            ...ignition, padMassKg: 0.25, nozzleMotorId: c6.meta.motorId,
          },
          'pod-mmt': { designation: 'ZQ9999X', manufacturer: 'AeroTech', diameter: 0.018, length: 0.07, delay: 6,
            unresolvedReference: true },
        },
        deployments: { chute: { deployEvent: 'altitude', deployAltitude: 150, deployDelay: 0 } },
        separations: {}, ignitions: {},
      },
    ]);
    // And the file says what the Auto mount was saved at.
    expect(document.body.textContent).toContain('it is saved at its provisional 5 s');
    // The crash download must retain the same legacy identity without loading
    // its rejected library curve (audit 2026-10-11, S1c-5 integration).
    const recovered = importOrk(autosavedDesignFile()!.data);
    expect(Object.values(recovered.motors).find(m => m.exMotorId)?.manufacturer).toBe('Loki');
  }, 30000);
});

/**
 * A PAD MASS ON ONE OF TWO MOUNTS IN THE SAME STAGE (verifier's review of audit
 * 2026-09-30, item 23). A cluster built as separate mounts, one holding a motor
 * no catalogue has: primaryMountOf ranks the two by the order it is handed
 * them, so the order a set is built in decides which keeps the weighed pad
 * mass. The working set has always gone loaded motors first, and a stored
 * configuration references first. The shared mapping's first copy wrote both
 * loaded-first, and a stored configuration's pad mass, which the file had put
 * on the motor it could not load, was dropped from the saved file.
 */
describe('a pad mass on one of two mounts in the same stage', () => {
  it('is saved for every configuration, and the crash file keeps the same', async () => {
    const base = defaultTree();
    const body = base.components[0]!.children!.find((n) => n.type === 'bodytube')!;
    const tree = addChild(base, body.id!, {
      type: 'innertube', id: 'mmt-b', name: 'Second MMT', motorMount: true,
      length: 0.07, outerRadius: 0.0095, thickness: 0.0003,
    } as ComponentNode);
    const starter = motorMounts(tree).find((m) => m.id !== 'mmt-b')!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const zq = { designation: 'ZQ9999X', manufacturer: 'AeroTech', diameter: 0.018, length: 0.07, delay: 6 };
    // Weighed under the second mount's card: in the working set the loaded
    // motor ranks ahead of the reference, so that is where the field is.
    const working = { 'mmt-b': { ...c6, padMassKg: 0.42, padMassWeighedWith: 'weighed' } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: working, unmatchedRefs: { [starter]: zq },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(), activeConfigId: 'W',
      savedConfigs: [
        { id: 'W', name: null, isDefault: true, motors: working, unmatchedRefs: { [starter]: zq } },
        // As importApply attaches a file's <measuredpadmass configid="X">: to the
        // first of the file's motors for X, here the one no catalogue has.
        {
          id: 'X', name: 'Other', isDefault: false, motors: { 'mmt-b': c6 },
          unmatchedRefs: { [starter]: { ...zq, padMassKg: 0.5 } },
        },
      ],
    }));
    const host = await mountApp();
    await settle(50);
    await saveAs(host, 'Save .ork');
    await settle(0);

    const padMasses = (xml: string) => Object.fromEntries(importOrk(xml).configs.map((c) => [c.id, c.padMassKg]));
    expect(padMasses(lastSaveXml())).toEqual({ W: 0.42, X: 0.5 });
    // The crash-recovery file, from the session App stored, keeps the same.
    expect(padMasses(autosavedDesignFile()!.data)).toEqual({ W: 0.42, X: 0.5 });
  }, 30000);
});

/**
 * THE FILE'S PAD MASS ON THE FIRST OF TWO TIED MOUNTS, WHOSE MOTOR CANNOT LOAD
 * (board Tier 2, v0.147). importApply attaches a file's weighed pad mass to the
 * first of the configuration's mounts in the file, here the one naming a motor
 * no catalogue has, and says it "is kept so the file saves unchanged". The
 * working set puts the loaded motor beside it first, and the primary gate used
 * to drop the value from Save .ork, the share link and the crash file alike.
 */
describe('a file’s pad mass on a tied mount whose motor cannot load', () => {
  it('survives Save .ork, the share link and the crash file', async () => {
    const base = defaultTree();
    const body = base.components[0]!.children!.find((n) => n.type === 'bodytube')!;
    const tree = addChild(base, body.id!, {
      type: 'innertube', id: 'mmt-b', name: 'Second MMT', motorMount: true,
      length: 0.07, outerRadius: 0.0095, thickness: 0.0003,
    } as ComponentNode);
    const starter = motorMounts(tree).find((m) => m.id !== 'mmt-b')!.id!;
    const zq = { designation: 'ZQ9999X', manufacturer: 'AeroTech', diameter: 0.018, length: 0.07, delay: 6 };
    const c6 = { designation: 'C6', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 5 };
    const xml = exportOrk({
      name: 'Tied pad mass', tree, launch: DEFAULT_CONDITIONS,
      configs: [{ id: 'W', name: null, isDefault: true, motors: { [starter]: { ...zq, padMassKg: 0.5 }, 'mmt-b': c6 } }],
    });
    expect(importOrk(xml).configs.map((c) => c.padMassKg)).toEqual([0.5]);
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await pick(host, new File([xml], 'tied.ork'));
    await waitFor(() => shownName(host) === 'Tied pad mass', 'the tied file');
    expect(host.textContent).toContain('It is kept so the file saves unchanged');

    const padMasses = (doc: string) => importOrk(doc).configs.map((c) => c.padMassKg);
    await saveAs(host, 'Save .ork');
    await settle(0);
    expect(padMasses(lastSaveXml())).toEqual([0.5]);
    const writeText = vi.fn(async (_url: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      await saveAs(host, 'Copy share link');
      await waitFor(() => writeText.mock.calls.length === 1, 'share link');
      // The fragment alone: what location an earlier test left behind is no URL base.
      const url = writeText.mock.calls[0]![0];
      expect(padMasses(await decodeShareFragment(url.slice(url.indexOf('#'))))).toEqual([0.5]);
    } finally { delete (navigator as { clipboard?: unknown }).clipboard; }
    window.dispatchEvent(new Event('pagehide'));
    expect(padMasses(autosavedDesignFile()!.data)).toEqual([0.5]);
  }, 30000);
});

/**
 * AN AUTO MOUNT FLOWN IN THE ACTIVE FLIGHT CONFIGURATION, SAVED (verifier's
 * review of audit 2026-09-30, item 23). A flight is filed under the
 * configuration it flew (SimRun.flightConfigId), and the working set — which
 * the writer puts in the file as the active configuration — takes its Auto
 * delays from the active configuration's flights. Every other Auto-flight Save
 * test flies a design with no configuration, where the key is '' either way: a
 * working set read under '' would pass them all, and save this one at its
 * provisional delay.
 */
describe('M2 export notices', () => {
  it('r3 saves CDX1 staging with the Launch-resolved lower Auto delay', async () => {
    const tree = defaultTree();
    const upper = motorMounts(tree)[0]!.id!;
    tree.components.push({ type: 'stage', id: 'booster-r3', children: [{
      type: 'bodytube', id: 'lower-r3', length: 0.3, outerRadius: 0.02, motorMount: true,
    }] });
    await loadRasaeroMotorNames();
    const db = MOTOR_DB.find(m => m.diameter === 18 && m.delays?.split(',').some(d => /^\d+$/.test(d))
      && cdx1MotorName({ designation: m.designation, manufacturer: m.manufacturerAbbrev,
        diameter: m.diameter / 1000, length: m.length / 1000 }).kind === 'exact')!;
    const loaded = (await loadCatalogueMotor(db.manufacturerAbbrev, db.designation, 0))!;
    const upperMotor = { ...loaded,
      ignition: { event: 'ejectioncharge', delay: 1.5 } };
    const lowerMotor = { ...loaded, meta: { ...loaded.meta, autoDelay: true },
      spec: { ...loaded.spec, ejectionDelay: 7 } };
    vi.spyOn(orkFlightData, 'flownAutoDelays').mockReturnValue({ '': { 'lower-r3': 3 } });
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [upper]: upperMotor, 'lower-r3': lowerMotor },
      savedConfigs: [], activeConfigId: null, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1 }));
    const host = await mountApp();
    await saveAs(host, 'Save .CDX1');
    await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'r3 CDX1 save');
    const xml = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
    // The Launch-resolved 3 s charge separates the stages; RASAero counts the other 1.5 s from there.
    expect(xml).toContain('<Booster1SeparationDelay>3</Booster1SeparationDelay>');
    expect(xml).toContain('<SustainerIgnitionDelay>1.5</SustainerIgnitionDelay>');
  }, 30_000);
  it.each((['clipboard', 'prompt', 'autosave'] as const).flatMap(route =>
    [true, false].map(liveAuto => ({ route, liveAuto }))))('shows written delays for $route (live Auto: $liveAuto)', async ({ route, liveAuto }) => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const db = MOTOR_DB.find(m => m.diameter === 18 && m.delays?.split(',').some(d => /^\d+$/.test(d)))!;
    const motor = (await loadCatalogueMotor(db.manufacturerAbbrev, db.designation, 0))!;
    const auto = { ...motor, meta: { ...motor.meta, autoDelay: true } };
    const live = liveAuto ? auto : { ...motor, spec: { ...motor.spec, ejectionDelay: 3 } };
    const stale = { ...auto, spec: { ...auto.spec, ejectionDelay: 11 } };
    const session: SessionState = { tree, mountMotors: { [mount]: live }, launch: DEFAULT_CONDITIONS,
      appVersion: APP_VERSION, savedAt: Date.now(), activeConfigId: 'A', configLayers: 1,
      savedConfigs: [
        { id: 'A', name: 'Active', isDefault: true, motors: { [mount]: stale } },
        { id: 'B', name: 'Other', isDefault: false, motors: { [mount]: { ...auto, spec: { ...auto.spec, ejectionDelay: 3 } } } },
      ],
    };
    if (route === 'autosave') {
      // A refused restore offers Download autosave without replacing its logical tree.
      let body = tree.components[0]!.children!.find(n => n.type === 'bodytube')!;
      for (let i = 0; i < 4; i++) body = { type: 'podset', instanceCount: 32, children: [body] };
      session.tree = { components: [{ type: 'stage', children: [body] }] };
    } else {
      vi.spyOn(orkFlightData, 'flownAutoDelays').mockReturnValue({ A: { [mount]: 7 } });
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    const host = await mountApp();
    const writeText = vi.fn(async () => { if (route === 'prompt') throw new Error('clipboard denied'); });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const oldPrompt = Object.getOwnPropertyDescriptor(window, 'prompt');
    const prompt = vi.fn(() => null);
    Object.defineProperty(window, 'prompt', { configurable: true, value: prompt });
    try {
      if (route === 'autosave') {
        await act(async () => { button(host, 'Download the autosaved design').click(); });
      } else {
        await saveAs(host, 'Copy share link');
        await waitFor(() => writeText.mock.calls.length === 1, 'share copy');
      }
      const xml = lastSaveXml();
      // Recovery must preserve a tree that the app refuses to expand on import.
      const written = parseXml(xml.replace(/^\uFEFF?\s*<\?xml[^?]*\?>/, ''), 'Invalid export');
      const delay = written.querySelector('motormount > motor[configid="A"] > delay');
      expect(delay).not.toBeNull();
      expect(Number(delay!.textContent))
        .toBe(liveAuto ? (route === 'autosave' ? auto.spec.ejectionDelay : 7) : 3);
      const notes = host.querySelector('[aria-label="Notices"]')!.textContent!;
      expect(notes).toContain('Auto (optimal) delay');
      expect(notes).toContain('provisional 3 s');
      expect(notes).toContain('reopens fixed');
      expect(notes).toContain('Caution');
      expect(notes.match(/provisional 3 s/g)).toHaveLength(1);
      expect(notes).not.toContain('provisional 11 s');
      if (route !== 'autosave' && liveAuto) {
        expect(notes).toContain('saved at 7 s, the delay it flies on Auto');
        expect(notes.match(/saved at 7 s/g)).toHaveLength(1);
      }
      if (!liveAuto) expect(notes).not.toContain('saved at 7 s');
      expect(notes).toContain(route === 'autosave'
        ? 'After reopening this backup in the app, select Auto, launch, then save'
        : 'Launch, then copy the share link again');
      if (route === 'prompt') expect(prompt).toHaveBeenCalled();
    } finally {
      if (oldPrompt) Object.defineProperty(window, 'prompt', oldPrompt);
      else delete (window as unknown as { prompt?: unknown }).prompt;
      delete (navigator as unknown as { clipboard?: unknown }).clipboard;
    }
  }, 30000);
});

describe('an Auto mount flown in the active flight configuration', () => {
  it('is saved at the delay it flew there', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const provisional = 0;
    const auto: MountMotor = {
      ...c6, label: 'C6 (auto delay)', spec: { ...c6.spec, ejectionDelay: provisional },
      meta: { ...c6.meta, autoDelay: true },
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: { [mount]: auto }, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      activeConfigId: 'A', savedConfigs: [{ id: 'A', name: 'Calm', isDefault: true, motors: { [mount]: auto } }],
    }));
    const host = await mountApp();
    await settle(50);
    await act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
    });
    const stored = () => JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as SimRun[];
    await waitFor(() => stored().length === 1, 'the flight to be saved');
    const [run] = stored();
    expect(run!.flightConfigId).toBe('A');
    const flownS = run!.delayResolution!.mounts[0]!.flownDelay as number;
    // Else the file at its provisional delay would pass.
    expect(flownS).not.toBe(provisional);
    await saveAs(host, 'Save .ork');
    await settle(0);

    const back = importOrk(lastSaveXml());
    const backMount = motorMounts(back.tree)[0]!.id!;
    expect(back.configs.find((c) => c.id === 'A')?.motors[backMount]?.delay).toBe(flownS);
    expect(document.body.textContent).toContain(`it is saved at ${flownS} s, the delay it flies on Auto`);
    expect(document.body.textContent).not.toContain('its provisional');
  }, 30000);
});

/**
 * A RUN FLOWN IN AN UNNAMED CONFIGURATION AFTER A MOTOR CHANGE (review of
 * b9-int, finding 1). An unnamed configuration is labelled by its motors, and
 * the active row's stored motors are written back only on a switch, None or a
 * save — so a run flown after a motor edit was filed under the OLD motor's
 * label, and the chooser kept naming it. Every label now comes from the live list.
 */
describe('an unnamed active configuration whose motor changed', () => {
  it('records and shows the motors that fly, not the ones it was saved with', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const starter = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const row = { ...labelMotor('C6', 'Estes', 'config-test-c6'), delays: '3,5' };
    const c6 = mountMotorFromDb(row, starter.spec, 5, starter.ignition);
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: { [mount]: c6 }, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      activeConfigId: 'A', savedConfigs: [{ id: 'A', name: null, isDefault: true, motors: { [mount]: c6 } },
        { id: 'B', name: 'Other', isDefault: false, motors: { [mount]: c6 } }],
    }));
    const host = await mountApp();
    await settle(50);
    await openTab(host, 'Motors & Configuration');
    const chooser = () => host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    expect(chooser().selectedOptions[0]!.textContent).toContain('[C6-5]');
    // The motor changes on the card: the delay is part of its label.
    const delay = host.querySelector<HTMLSelectElement>(`select[id="ejection-delay-${mount}"]`)!;
    await act(async () => {
      delay.value = '3';
      delay.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(50);
    expect(chooser().selectedOptions[0]!.textContent).toContain('[C6-3]');
    await act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
    });
    const stored = () => JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as SimRun[];
    await waitFor(() => stored().length === 1, 'the flight to be saved');
    const [run] = stored();
    expect(run!.flightConfigId).toBe('A');
    expect(run!.flightConfig).toBe('[C6-3]');
  }, 30000);
});

/**
 * UNDO WAITS WHILE A FLIGHT HOLDS THE ENGINE (audit 2026-09-22, row 278).
 * Launch, "Show charts" and the flight-data export each hold THIS build's
 * engine handle across a paint before their synchronous flight; an undo in
 * that frame rebuilds the engine under them (a handle held across a rebuild
 * throws `stale engine handle`). The history hook refuses to step while
 * App's `blocked` says one is pending (useTreeHistory.test.tsx has the
 * refusal); savedMarkSites.test.ts held App's two sources for it as strings.
 * Here each is caught mid-paint — requestAnimationFrame held — and Undo pressed.
 */
describe('Undo waits while a flight holds the engine', () => {
  it.each(['Flight data (.csv)', 'Flight data + charts (.xlsx)', 'Save .ork', 'Run table (.csv)'])(
    'S2-3 holds takeover through the write of %s', async label => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await act(async () => host.querySelector<HTMLButtonElement>('.vitals-launch')!.click());
    await waitFor(() => host.textContent!.includes('Saved simulations'), 'the completed flight');
    await saveAs(host, 'Save .ork');
    const old = {} as ServiceWorker;
    const container = Object.assign(new EventTarget(), { controller: old });
    const reload = vi.fn();
    let stop!: () => void;
    await act(async () => {
      stop = startSwUpdate(Object.assign(new EventTarget(), { active: old }) as unknown as ServiceWorkerRegistration, {
        container: container as unknown as ServiceWorkerContainer, initialController: old, reload,
        now: () => 0, isUntouched: () => false, otherTabsOpen: async () => false,
      });
    });
    const write = vi.fn(() => gate);
    let finishWrite!: () => void;
    const gate = new Promise<void>(resolve => { finishWrite = resolve; });
    let finishClose!: () => void;
    const closing = new Promise<void>(resolve => { finishClose = resolve; });
    const close = vi.fn(() => closing);
    vi.stubGlobal('isSecureContext', true);
    const picker = vi.fn(async () => ({ createWritable: async () => ({ write, close }) }));
    vi.stubGlobal('showSaveFilePicker', picker);
    try {
      expect(isReloadHeld()).toBe(false);
      if (label === 'Save .ork') {
        const real = await vi.importActual<typeof import('./services/saveFile.js')>('./services/saveFile.js');
        vi.mocked(saveFile).mockImplementationOnce(real.saveFile);
        await saveAs(host, label);
      } else {
        await act(async () => button(host, label).click());
      }
      await waitFor(() => write.mock.calls.length > 0, 'the native file write to start');
      expect(close).not.toHaveBeenCalled();
      await act(async () => container.dispatchEvent(new Event('controllerchange')));
      expect(reload).not.toHaveBeenCalled();
      await act(async () => finishWrite());
      await waitFor(() => close.mock.calls.length === 1, 'the native close to start');
      expect(close).toHaveBeenCalledOnce();
      expect(isReloadHeld()).toBe(true);
      await act(async () => finishClose());
      await waitFor(() => !isReloadHeld(), 'the native save to finish');
      expect(picker).toHaveBeenCalledOnce();
    } finally {
      await act(async () => { stop(); finishWrite(); finishClose(); await closing; });
    }
  }, 30000);

  it.each(['charts', 'CSV', 'Load all plot series'])('S2-3 holds controller takeover during clean-tab %s preparation', async action => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await act(async () => host.querySelector<HTMLButtonElement>('.vitals-launch')!.click());
    await waitFor(() => host.textContent!.includes('Saved simulations'), 'the completed flight');
    await saveAs(host, 'Save .ork');
    let results = host;
    if (action === 'charts') {
      await unmountAll();
      results = await mountApp();
      await openTab(results, 'Results');
      const launchReport = [...results.querySelectorAll('h2')]
        .find(h => h.textContent?.startsWith('Saved simulations'))!.parentElement!;
      await act(async () => button(launchReport, 'Show').click());
    }
    if (action === 'Load all plot series') {
      const comparison = [...results.querySelectorAll<HTMLSelectElement>('.comparison-controls select')]
        .find(select => [...select.options].some(option => option.value === 'custom'))!;
      await act(async () => { comparison.value = 'custom'; comparison.dispatchEvent(new Event('change', { bubbles: true })); });
    }
    const old = {} as ServiceWorker;
    const container = Object.assign(new EventTarget(), { controller: old });
    const reload = vi.fn();
    let stop!: () => void;
    await act(async () => {
      stop = startSwUpdate(Object.assign(new EventTarget(), { active: old }) as unknown as ServiceWorkerRegistration, {
        container: container as unknown as ServiceWorkerContainer, initialController: old, reload,
        now: () => 0, isUntouched: () => false, otherTabsOpen: async () => false,
      });
    });
    const frames: FrameRequestCallback[] = [];
    const raf = window.requestAnimationFrame;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    try {
      expect(isReloadHeld()).toBe(false);
      const actionLabel = action === 'charts' ? '📈 Charts' : action === 'CSV' ? '⬇ Flight data (.csv)' : action;
      await act(async () => button(results, actionLabel).click());
      expect(frames.length).toBeGreaterThan(0);
      await act(async () => container.dispatchEvent(new Event('controllerchange')));
      expect(reload).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal('requestAnimationFrame', raf);
      await act(async () => { stop(); for (const cb of frames) cb(0); });
      await settle();
    }
  }, 30000);

  it('during a Launch, a flight-data export and a Show-charts re-fly — and steps once each is done', async () => {
    const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed'); // one step to undo
    const undo = () => act(async () => { button(host, '↩ Undo').click(); });
    const runs = () => (JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as unknown[]).length;
    /** Everything the next paint would run, held until `release`. */
    const holdPaint = () => {
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
      return async () => {
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
        await act(async () => { for (const cb of frames.splice(0)) cb(0); });
      };
    };
    const launch = () => act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
    });
    try {
      // 1. A Launch, caught between its click and its flight.
      let release = holdPaint();
      await launch();
      await undo();
      expect(shownName(host)).toBe('Renamed');
      await release();
      await waitFor(() => runs() === 1, 'the flight to be saved');
      // A second flight, so the first is a stored run with no plots in memory.
      await launch();
      await waitFor(() => runs() === 2, 'the second flight to be saved');
      await settle(0);

      // 2. The flight-data export re-flying the shown flight.
      release = holdPaint();
      await act(async () => { button(host, '⬇ Flight data (.csv)').click(); });
      await undo();
      expect(shownName(host)).toBe('Renamed');
      await release();
      await waitFor(() => created.mock.calls.length > 0, 'the flight data to download');

      // 3. "Show charts" on the earlier run, re-flying it.
      const history = [...host.querySelectorAll('h2')]
        .find((h) => h.textContent?.startsWith('Saved simulations'))!.parentElement!;
      await act(async () => { button(history, 'Show').click(); });
      release = holdPaint();
      await act(async () => { button(host, '📈 Charts').click(); });
      await undo();
      expect(shownName(host)).toBe('Renamed');
      await release();
      await settle(50);
      expect([...host.querySelectorAll('button')].some((b) => b.textContent?.includes('📈 Charts'))).toBe(false);

      // Nothing held: Undo steps, so the refusals above were the hold's.
      await undo();
      expect(shownName(host)).toBe('My Rocket');
    } finally {
      created.mockRestore();
      revoked.mockRestore();
    }
  }, 30000);
});

/**
 * THE STARTER MOTOR, ✕ NEW AND A SHARE LINK TAKE THEIR TURN IN THE OPEN
 * SEQUENCE (audit 2026-09-22, row 303). Each is an await, and whatever the
 * user does inside one wins: the later action owns the screen, and the earlier
 * one lands on nothing. importApply.test.ts has the sequencer and the
 * starter's rule; savedMarkSites.test.ts held App's three hand-offs to them as
 * strings.
 */
describe('an action taken while another is in flight owns the screen', () => {
  it('✕ New pressed before the starter motor arrives: the motor never lands on the empty design', async () => {
    let arrive!: () => void;
    const gate = new Promise<void>((r) => { arrive = r; });
    const real = vi.mocked(loadCatalogueMotor).getMockImplementation()!;
    vi.mocked(loadCatalogueMotor).mockImplementationOnce(async (...a) => { await gate; return real(...a); });
    const host = await mountApp();
    expect(await guarded(host)).toBe(false); // a first visit is clean: New goes through
    await act(async () => { arrive(); });
    await settle(600);
    window.dispatchEvent(new Event('pagehide'));
    // The C6 was chosen for the starter's mount, which the empty design does not have.
    expect(storedSession()?.tree.name).toBe('New Rocket');
    expect(storedSession()?.mountMotors).toEqual({});
  }, 30000);

  it('✕ New pressed while a file is opening: the file does not land', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    const held = heldFile(fixture(RKT), RKT);
    await pick(host, held.file);
    expect(await guarded(host)).toBe(false);
    await act(async () => { held.release(); });
    await settle(600);
    expect(shownName(host)).toBe('New Rocket');
    expect(host.textContent).not.toContain(RKT_NAME);
    expect(host.querySelector('.design-file-name')?.textContent).toBe('Not saved to a file');
    expect(document.title).toBe('New Rocket — MMRocket Sim');
  }, 30000);

  it('a file opened while a share link decodes: the link does not land over it', async () => {
    const xml = exportOrk({ name: 'Linked', tree: { ...defaultTree(), name: 'Linked' } });
    window.location.hash = (await encodeShareFragment(xml)).replace(/^#/, '');
    let decoded!: () => void;
    const gate = new Promise<void>((r) => { decoded = r; });
    const real = vi.mocked(decodeShareFragment).getMockImplementation()!;
    vi.mocked(decodeShareFragment).mockImplementationOnce(async (h) => { await gate; return real(h); });
    const host = await mountApp();
    await pick(host, new File([fixture(RKT)], RKT));
    await waitFor(() => shownName(host) === RKT_NAME, 'the file to open');
    await act(async () => { decoded(); });
    await settle(600);
    expect(vi.mocked(decodeShareFragment)).toHaveBeenCalled();
    expect(shownName(host)).toBe(RKT_NAME);
    expect(host.textContent).not.toContain('Linked');
  }, 30000);
});

/**
 * WHAT A .rkt COULD NOT CARRY, SAID UNDER THE SAVE LINE (seam review of audit
 * 2026-09-22). RockSim times the stage that leaves the pad from launch, so a
 * motor set never to light cannot be written as one; the writer names each
 * ignition it had to change, and App puts that under "Saved …" as a warning,
 * since the file reopens flying differently. saveOutcomeNote is tested in
 * saveFile.test.ts; saveFile.test.ts held App's three hand-offs as regexes.
 */
describe('a Save .rkt that could not carry an ignition', () => {
  it('says so under the save line, as a warning', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: { [mount]: { ...c6, ignition: { event: 'never', delay: 0 } } },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const host = await mountApp();
    await settle(50);
    await saveAs(host, 'Save .rkt');
    await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'the .rkt save');
    await settle(0);
    const item = [...document.querySelectorAll('.notice-bar .notice-item')]
      .find((li) => li.textContent?.includes('Saved “My_Rocket.rkt”'));
    expect(item?.textContent).toContain('“C6” is set never to light.');
    expect(item?.textContent).toContain('so the .rkt lights it 0 s after launch.');
    expect(item?.className).toContain('notice-warn');
  }, 30000);
});

/**
 * WHAT A Save .rkt HANDS THE WRITER: THE MEASURED MASS & CG BOX (format audit
 * row 21). A one-stage rocket's box goes out as RockSim's known mass —
 * <Stage3Mass> and <Stage3CG> under <UseKnownMass>1, the figures importRkt
 * fills the box from — but exportRkt writes it only when App passes
 * `measured`, and taking that out of onSaveRkt left every test green
 * (rocksimFile.test.ts calls the writer with it directly). Here the box is
 * typed, the file read back as it was written, and opened again.
 */
describe('a Save .rkt carries the Measured mass & CG box', () => {
  it('writes the typed figures as the rocket’s known mass, and they reopen in the box', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(input(host, 'Measured mass'), '31');
    await type(input(host, 'Measured CG'), '250');
    await saveAs(host, 'Save .rkt');
    await waitFor(() => vi.mocked(saveFile).mock.calls.length === 1, 'the .rkt save');
    const xml = await (vi.mocked(saveFile).mock.calls[0]![0] as Blob).text();
    const field = (tag: string) => Number(new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1]);
    expect(field('Stage3Mass'), 'the box never reached the file').toBeCloseTo(31, 9);
    expect(field('Stage3CG')).toBeCloseTo(250, 9);
    expect(field('UseKnownMass')).toBe(1);
    expect(importRkt(xml).measured).toEqual({ massKg: expect.closeTo(0.031, 9), cgM: expect.closeTo(0.25, 9) });
  }, 30000);
});

/**
 * THE USER'S DISTANCE UNIT, HANDED TO THE RockSim READER. A reader holds no
 * unit preference, so App passes prefs.units.distance to importRkt, and the
 * import note's recovery line quotes a deployment altitude in it, as Flight
 * configurations does. Read the way a user meets it: someone who set feet
 * opens a .rkt whose main opens at 121.92 m (400 ft).
 */
describe('a RockSim import note in the user’s distance unit', () => {
  const RKT_MAIN_400FT = '<RockSimDocument><DesignInformation><RocketDesign><Name>Altitude Main</Name>'
    + '<StageCount>1</StageCount><Stage3Parts><BodyTube><Name>Body</Name><SerialNo>1</SerialNo><Len>500</Len>'
    + '<OD>50</OD><ID>48</ID><IsMotorMount>1</IsMotorMount><AttachedParts><Parachute><Name>Main</Name>'
    + '<SerialNo>12</SerialNo><Dia>450</Dia></Parachute></AttachedParts></BodyTube></Stage3Parts></RocketDesign>'
    + '</DesignInformation><SimulationResultsList><SimulationResults><SimulationName>Run</SimulationName>'
    + '<SimulationEvents><SimulationEvent><PartSerialNo>12</PartSerialNo><Type>5</Type>'
    + '<DeployAltitude>121.92</DeployAltitude><DeplyTime>0</DeplyTime></SimulationEvent></SimulationEvents>'
    + '<Stage3Engines><EngineSet><MountSerialNo>1</MountSerialNo><EngineCode>E15</EngineCode>'
    + '<EngineMfg>AeroTech</EngineMfg><EjectionDelay>4</EjectionDelay></EngineSet></Stage3Engines>'
    + '</SimulationResults></SimulationResultsList></RockSimDocument>';

  it('quotes the main’s deployment altitude in feet to a user who set feet', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: { altitude: 'ft', distance: 'km' } }));
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await pick(host, new File([RKT_MAIN_400FT], 'Altitude_Main.rkt'));
    await waitFor(() => shownName(host) === 'Altitude Main', 'the file to open');
    const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
    if (toggle) await act(async () => { toggle.click(); });
    const notes = host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
    expect(notes).toContain('recovery: Main at 400 ft (121.9 m) descending.');
    expect(notes).not.toContain('121.92');
  }, 30000);
});

/**
 * …AND TO THE RockSim WRITER (RKT-ALT-UNIT, board 2026-10-11). Save .rkt
 * refuses an altitude deployment with a delay, and that refusal quoted the
 * stored metres with a hard-coded "m": a feet user's 500 ft main read
 * "152.4 m".
 */
it('Save .rkt quotes a refused altitude deployment in the user’s distance unit', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: { altitude: 'ft', distance: 'km' } }));
  await mountApp();
  await waitFor(starterStored, 'starter session');
  await unmountAll();
  const saved = storedSession()!;
  const tree = structuredClone(saved.tree) as RocketTree;
  const walk = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap((n) => [n, ...walk(n.children ?? [])]);
  const chute = walk(tree.components).find((n) => n.type === 'parachute')!;
  Object.assign(chute, { name: 'Main', deployEvent: 'altitude', deployAltitude: 152.4, deployDelay: 1 });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...saved, tree, savedConfigs: [] }));
  const host = await mountApp();
  await saveAs(host, 'Save .rkt', false);
  const dialog = host.ownerDocument.querySelector('[role="dialog"]')?.textContent ?? '';
  expect(dialog).toContain('Recovery device “Main”: .rkt cannot faithfully save altitude deployment at 500 ft (152.4 m) with 1 s delay.');
  expect(dialog).not.toContain('deployment at 152.4 m');
}, 30000);


describe('maximum motor length export losses', () => {
  it.each(['.rkt', '.CDX1'])('reports a mount limit only when present on %s export', async (format) => {
    await mountApp();
    await waitFor(starterStored, 'starter session');
    await unmountAll();
    const saved = storedSession()!;
    const tree = defaultTree();
    const mounts = motorMounts(tree);
    expect(mounts.length).toBeGreaterThan(0);
    // The ordinary starter is supported by both exporters. Zero is a real limit.
    for (const limit of [undefined, 0]) {
      mounts[0]!.maxMotorLength = limit;
      localStorage.setItem(SESSION_KEY, JSON.stringify({ ...saved, tree, mountMotors: {}, savedConfigs: [] }));
      const host = await mountApp();
      await saveAs(host, 'Save ' + format);
      await settle(50);
      expect(vi.mocked(saveFile).mock.calls.length).toBeGreaterThan(0);
      const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
      if (toggle) await act(async () => { toggle.click(); });
      const notes = host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
      expect(notes.includes('Maximum motor length settings are not saved in ' + format)).toBe(limit !== undefined);
      await unmountAll();
      vi.mocked(saveFile).mockClear();
    }
  }, 30000);
});

describe('Dec21 App shell regressions', () => {
  async function quickPick(host: HTMLElement) {
    const select = [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
    await act(async () => {
      select.value = [...select.options].find(o => o.value && o.value !== select.value)!.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    return select;
  }

  function pendingCurve() {
    let finish!: (motor: MountMotor | null) => void;
    const curve = new Promise<MountMotor | null>(resolve => { finish = resolve; });
    vi.mocked(loadCatalogueMotor).mockReturnValueOnce(curve);
    return { curve, finish };
  }

  async function shippedMotor(excludeDesignation?: string) {
    for (const row of MOTOR_DB) {
      const delay = row.delays?.split(',').find(value => /^\d+$/.test(value));
      if (!delay || row.designation === excludeDesignation || !fitsMount(18, row) || row.length > 70 || !await bundleHasCurve(row.motorId)) continue;
      const motor = await loadCatalogueMotor(row.manufacturerAbbrev, row.designation, Number(delay));
      if (motor) return { row, motor };
    }
    throw new Error('No bundled motor fits the starter mount');
  }

  it.each(['nothing', 'later pick', 'pad mass', 'unload'])('Dec21:V259-3 puts the motor pick and stated weight correction in one history step (then: %s)', async then => {
    const picker = vi.spyOn(motorPicker, 'MotorPicker');
    const tree = defaultTree();
    const mountId = motorMounts(tree)[0]!.id!;
    const { motor } = await shippedMotor();
    const designation = motor.spec.designation;
    Object.assign(tree.components[0]!, { overrideMass: 5, overrideSubcomponentsMass: true, overrideIncludesMotor: designation });
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
      appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    await act(async () => { picker.mock.lastCall![0].onSelect(motor.label, motor.spec, motor.meta); });
    const snapshot = () => { window.dispatchEvent(new Event('pagehide')); return storedSession()!; };
    const picked = snapshot();
    expect(picked.mountMotors?.[mountId]?.spec.designation).toBe(designation);
    expect(picked.tree.components[0]!.overrideIncludesMotor).toBeUndefined();
    expect(picked.tree.components[0]!.overrideMass).toBeLessThan(5);
    if (then === 'later pick') {
      const { motor: later } = await shippedMotor(designation);
      await act(async () => { picker.mock.lastCall![0].onSelect(later.label, later.spec, later.meta); });
      expect(snapshot().mountMotors?.[mountId]?.spec.designation).toBe(later.spec.designation);
    } else if (then === 'pad mass') {
      const box = host.querySelector<HTMLInputElement>('input[aria-label^="Weighed pad mass"]')!;
      await type(box, '5100');
      await act(async () => { box.blur(); });
      expect(snapshot().mountMotors?.[mountId]?.padMassKg).toBeCloseTo(5.1, 9);
    } else if (then === 'unload') await act(async () => { button(host, 'Unload').click(); });
    const before = snapshot();
    await act(async () => { button(host, 'Undo').click(); });
    expect(snapshot().mountMotors?.[mountId]).toBeUndefined();
    expect(snapshot().tree.components[0]!.overrideMass).toBe(5);
    // Undo and Redo are exact opposites: what was set on the motor after the pick comes back with it.
    await act(async () => { button(host, 'Redo').click(); });
    expect(snapshot().mountMotors).toEqual(before.mountMotors);
    expect(snapshot().tree.components[0]!.overrideMass).toBe(before.tree.components[0]!.overrideMass);
    if (then === 'nothing') expect(before.mountMotors?.[mountId]?.spec.designation).toBe(designation);
  });

  it('Dec21:V259-3 leaves every mount empty when Undo crosses the pick after Unload', async () => {
    const picker = vi.spyOn(motorPicker, 'MotorPicker');
    const tree = defaultTree();
    const mountId = motorMounts(tree)[0]!.id!;
    const { motor: first } = await shippedMotor();
    const { motor } = await shippedMotor(first.spec.designation);
    Object.assign(tree.components[0]!, { overrideMass: 5, overrideSubcomponentsMass: true, overrideIncludesMotor: motor.spec.designation });
    // A motor sits in the mount before the pick that corrects the stage: Undo alone would bring it back.
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mountId]: first }, launch: DEFAULT_CONDITIONS,
      appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const snapshot = () => { window.dispatchEvent(new Event('pagehide')); return storedSession()!; };
    await act(async () => { picker.mock.lastCall![0].onSelect(motor.label, motor.spec, motor.meta); });
    expect(snapshot().tree.components[0]!.overrideMass).toBeLessThan(5);
    await act(async () => { button(host, 'Unload').click(); });
    await act(async () => { button(host, 'Undo').click(); });
    expect(snapshot().tree.components[0]!.overrideMass).toBe(5);
    expect(Object.keys(snapshot().mountMotors ?? {})).toEqual([]);
    expect(host.textContent).toContain('Every motor unloaded');
  });

  it.each(['undo', 'redo'])('round r2 restores companion-only recovery edits and clears %s correctly', async history => {
    const tree = defaultTree();
    const mountId = motorMounts(tree)[0]!.id!;
    const { motor } = await shippedMotor();
    const walk = (nodes: ComponentNode[]): ComponentNode[] => nodes.flatMap(node => [node, ...walk(node.children ?? [])]);
    const chute = walk(tree.components).find(node => node.type === 'parachute')!;
    const motors = { [mountId]: motor };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: motors, launch: DEFAULT_CONDITIONS,
      appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1, activeConfigId: 'a',
      savedConfigs: [{ id: 'a', name: 'A', motors, deployments: {
        [chute.id!]: { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 },
      } }] }));
    const host = await mountApp();
    const now = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed rocket');
    if (history === 'redo') await act(async () => { button(host, 'Undo').click(); });
    now.mockReturnValue(2_000);
    await openTab(host, 'Motors & Configuration');
    const row = host.querySelector<HTMLElement>(`[id="cfg-part-${chute.id!}"]`)!;
    await act(async () => { button(row, 'Edit…').click(); });
    const select = row.querySelector<HTMLSelectElement>('.config-part-editor select')!;
    expect(select.value).toBe('ejection');
    await act(async () => { select.value = 'launch'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(select.value).toBe('launch');
    if (history === 'redo') expect(button(host, 'Redo').disabled).toBe(true);
    else {
      await act(async () => { button(host, 'Undo').click(); });
      expect(select.value).toBe('ejection');
      expect(shownName(host)).toBe('Renamed rocket');
    }
  }, 30000);

  it('round r2 times out an unsettled motor pick and ignores an answer that arrives afterwards', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const initial = Object.values(storedSession()!.mountMotors!)[0]!;
    const { motor } = await shippedMotor();
    await openTab(host, 'Motors & Configuration');
    vi.useFakeTimers();
    try {
      const { curve, finish } = pendingCurve();
      const select = await quickPick(host);
      expect(select.disabled).toBe(true);
      expect(isRequestedReloadHeld()).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(19_999); });
      expect(select.disabled).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(select.disabled).toBe(false);
      expect(host.textContent).toContain('Check the connection and try again. If it happens again, reload the page.');
      expect(isRequestedReloadHeld()).toBe(false);
      await act(async () => { finish(motor); await curve; });
      window.dispatchEvent(new Event('pagehide'));
      expect(Object.values(storedSession()!.mountMotors!)[0]!.label).toBe(initial.label);
    } finally { vi.useRealTimers(); }
  }, 30000);

  it.each(['undo', 'delete', 'unload', 'browser'])('round r2 ends a motor pick on %s', async action => {
    const picker = vi.spyOn(motorPicker, 'MotorPicker');
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const tree = storedSession()!.tree;
    const mount = motorMounts(tree)[0]!;
    const motor = Object.values(storedSession()!.mountMotors!)[0]!;
    await openTab(host, 'Motors & Configuration');
    const props = picker.mock.calls.at(-1)![0];
    let select: HTMLSelectElement | undefined;
    if (action === 'undo') {
      await openTab(host, 'Design');
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Rename before Undo');
      await act(async () => { props.beginSelection!('Pending'); });
    }
    else {
      pendingCurve();
      select = await quickPick(host);
    }
    expect(isRequestedReloadHeld()).toBe(true);
    if (action === 'delete') {
      await openTab(host, 'Design');
      await act(async () => { [...host.querySelectorAll<HTMLElement>('.tree-label')].find(el => el.textContent === mount.name)!.click(); });
      await act(async () => { host.querySelector<HTMLButtonElement>(`[aria-label="Delete ${mount.name}"]`)!.click(); });
    } else if (action === 'browser') {
      await act(async () => { props.onSelect(motor.label, motor.spec, motor.meta); });
      expect(select?.disabled).toBe(false);
    } else await act(async () => { button(host, action === 'undo' ? 'Undo' : 'Unload').click(); });
    await act(async () => { button(host, 'Save As / Export').click(); });
    expect(button(host, 'Save .ork').title).not.toContain('Wait for the selected motor');
  }, 30000);

  it('round r2 asks before updating with a pending pick and authorizes only the approved choice', async () => {
    vi.spyOn(swUpdate, 'useSwUpdate').mockReturnValue({ kind: 'ready', applying: false });
    const apply = vi.spyOn(swUpdate, 'applyUpdate').mockResolvedValue(undefined);
    const recheck = vi.spyOn(swUpdate, 'settleReloadHold').mockResolvedValue(undefined);
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await openTab(host, 'Motors & Configuration');
    const update = () => host.querySelector<HTMLButtonElement>('.version-update')!;
    await act(async () => { update().click(); });
    expect(apply.mock.calls[0]![0]!()).toBe(true);
    const first = pendingCurve();
    await quickPick(host);
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect.soft(leave.defaultPrevented).toBe(true);
    expect.soft(apply.mock.calls[0]![0]!()).toBe(false);
    await act(async () => { update().click(); });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.reload-confirmation')?.textContent).toContain('discard this choice');
    await act(async () => { button(host, 'Apply update and reload anyway').click(); });
    expect(apply.mock.calls[1]![0]!()).toBe(true);
    recheck.mockClear();
    await act(async () => { first.finish(null); await first.curve; });
    expect.soft(recheck).toHaveBeenCalledOnce();
    const second = pendingCurve();
    await quickPick(host);
    expect(apply.mock.calls[1]![0]!()).toBe(false);
    // The question goes with its last reason, and the focus does not get lost with its buttons.
    await act(async () => { update().click(); });
    const keep = button(host, 'Keep working');
    keep.focus();
    await act(async () => { second.finish(null); await second.curve; });
    expect(host.querySelector('.reload-confirmation')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('.version-badge'));
  }, 30000);

  it('round r2 holds loading the other tab’s design while a motor pick is pending', async () => {
    const picker = vi.spyOn(motorPicker, 'MotorPicker');
    const stop = sessionStore.watchOtherTabs();
    try {
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      await openTab(host, 'Motors & Configuration');
      const first = pendingCurve();
      await quickPick(host);
      const current = storedSession()!;
      const raw = JSON.stringify({ stamp: 'other-tab', over: current.stamp, tree: current.tree });
      localStorage.setItem(SESSION_KEY, raw);
      await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: SESSION_KEY, newValue: raw, storageArea: localStorage })); });
      const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
      const other = button(host, 'Load the other tab');
      expect(other.disabled).toBe(true);
      await act(async () => { first.finish(null); await first.curve; });
      expect(other.disabled).toBe(false);
      await act(async () => {
        const pending = picker.mock.calls.at(-1)![0].beginSelection!('Pending motor');
        other.click();
        pending.settled?.();
      });
      expect(reload).not.toHaveBeenCalled();
      await act(async () => { other.click(); });
      expect(reload).toHaveBeenCalledOnce();
    } finally { stop(); }
  }, 30000);

  it.each(['Save .ork', 'Copy share link', 'Export flight-data bundle', 'Save .CDX1'])(
    'round r2 rechecks %s when the nozzle wait outlasts a newly started pick', async action => {
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      if (action.includes('bundle')) {
        await act(async () => { host.querySelector<HTMLButtonElement>('.vitals-launch')!.click(); });
        await waitFor(() => !![...host.querySelectorAll('button')].find(b => b.textContent === action), 'bundle available');
      }
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const lookup = vi.spyOn(nozzleDb, 'loadNozzleDb').mockImplementation(async () => { await gate; return 'ready'; });
      if (action === 'Save .CDX1') vi.spyOn(nozzleDb, 'publishedExitSync').mockReturnValue(undefined);
      const check = vi.spyOn(formatLoss, 'checkFormatLossSafely');
      const prepare = vi.spyOn(exportAssembly, 'prepareOrkExport');
      const dialog = vi.spyOn(bundleDialog, 'FlightDataBundleDialog').mockReturnValue(<></>);
      if (action.includes('bundle')) await act(async () => { button(host, action).click(); });
      else await saveAs(host, action, false);
      expect(lookup).toHaveBeenCalled();
      await openTab(host, 'Motors & Configuration');
      const pending = pendingCurve();
      await quickPick(host);
      check.mockClear();
      await act(async () => { release(); await gate; });
      expect(prepare).not.toHaveBeenCalled();
      expect(check).not.toHaveBeenCalled();
      expect(dialog).not.toHaveBeenCalled();
      expect(saveFile).not.toHaveBeenCalled();
      expect(host.textContent).toContain('Wait for the selected motor to load before saving');
      await act(async () => { pending.finish(null); await pending.curve; });
    }, 30000);

  it.each(['Save .ork', 'Copy share link', 'Export flight-data bundle'])(
    'round r2 %s uses the motor that arrived during nozzle readiness', async action => {
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      const { motor } = await shippedMotor();
      const replacement = { ...motor, label: 'Updated loadout', spec: { ...motor.spec, ejectionDelay: 12 } };
      if (action.includes('bundle')) {
        await act(async () => { host.querySelector<HTMLButtonElement>('.vitals-launch')!.click(); });
        await waitFor(() => !![...host.querySelectorAll('button')].find(b => b.textContent === action), 'bundle available');
      }
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      vi.spyOn(nozzleDb, 'loadNozzleDb').mockImplementation(async () => { await gate; return 'ready'; });
      const prepare = vi.spyOn(exportAssembly, 'prepareOrkExport');
      const dialog = vi.spyOn(bundleDialog, 'FlightDataBundleDialog').mockReturnValue(<></>);
      if (action.includes('bundle')) await act(async () => { button(host, action).click(); });
      else await saveAs(host, action, false);
      await openTab(host, 'Motors & Configuration');
      const pending = pendingCurve();
      await quickPick(host);
      await act(async () => { pending.finish(replacement); await pending.curve; });
      await act(async () => { release(); await gate; });
      expect(prepare).toHaveBeenCalledOnce();
      const [{ snapshot, assigned }] = prepare.mock.calls[0]!;
      expect(Object.values(snapshot.mountMotors)[0]!.spec.ejectionDelay).toBe(12);
      expect(assigned[0]![1].label).toBe('Updated loadout');
      if (action.includes('bundle')) expect(dialog.mock.calls.at(-1)?.[0].source.changedSince).toContain('the motor');
    }, 30000);

  it('round r2 holds a lossy confirmation invoked after a pick starts', async () => {
    const confirms = vi.spyOn(designConfirms, 'DesignConfirms');
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await openTab(host, 'Motors & Configuration');
    await saveAs(host, 'Save .rkt', false);
    const props = confirms.mock.calls.at(-1)![0];
    expect(props.lossDialog?.report.format).toBe('rkt');
    await act(async () => { button(host, 'Cancel').click(); });
    // A confirm handler already captured by a dialog can run against the live choice.
    const pending = pendingCurve();
    await quickPick(host);
    await act(async () => { props.saveLossy('rkt', props.lossDialog!.report); pending.finish(null); });
    expect(saveFile).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Wait for the selected motor to load before saving');
  }, 30000);

  it('round r2 refuses a native save before a queued motor edit has rendered', async () => {
    const picker = vi.spyOn(motorPicker, 'MotorPicker');
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const { motor } = await shippedMotor();
    await openTab(host, 'Motors & Configuration');
    const props = picker.mock.calls.at(-1)![0];
    let release!: () => void;
    const gate = new Promise<'ready'>(resolve => { release = () => resolve('ready'); });
    vi.spyOn(nozzleDb, 'loadNozzleDb').mockReturnValue(gate);
    await saveAs(host, 'Save .ork', false);
    await act(async () => {
      props.beginSelection!('Queued motor');
      props.onSelect('Queued motor', { ...motor.spec, ejectionDelay: 12 }, motor.meta);
      release();
      await gate;
    });
    expect(saveFile).not.toHaveBeenCalled();
    expect(host.textContent).toContain('The design changed while preparing the export. Try again.');
    await saveAs(host, 'Save .ork');
    expect(saveFile).toHaveBeenCalledOnce();
    expect(Object.values(importOrk(lastSaveXml()).motors)[0]?.delay).toBe(12);
  }, 30000);

  it('round r3 refuses a native save before a queued tree edit has rendered', async () => {
    const schematic = vi.spyOn(treeSchematic, 'TreeSchematic');
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const props = schematic.mock.calls.findLast(([entry]) => !!entry.onPatchNode)![0];
    const fin = storedSession()!.tree.components[0]!.children!.find(node => node.type === 'bodytube')!
      .children!.find(node => node.type === 'trapezoidfinset')!;
    let release!: () => void;
    const gate = new Promise<'ready'>(resolve => { release = () => resolve('ready'); });
    vi.spyOn(nozzleDb, 'loadNozzleDb').mockReturnValue(gate);
    await saveAs(host, 'Save .ork', false);
    await act(async () => {
      props.onPatchNode!(fin.id!, { position: { method: 'top', offset: 0.02 } });
      release();
      await gate;
    });
    expect(saveFile).not.toHaveBeenCalled();
    expect(host.textContent).toContain('The design changed while preparing the export. Try again.');
  }, 30000);

  it.each([['rkt', false], ['rkt', true], ['cdx1', false], ['cdx1', true]] as const)(
    'round r3 refuses stale .%s export inputs (confirmation %s)', async (format, confirmed) => {
      const picker = vi.spyOn(motorPicker, 'MotorPicker');
      const confirms = vi.spyOn(designConfirms, 'DesignConfirms');
      const { motor } = await shippedMotor();
      const tree = defaultTree();
      localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS,
        mountMotors: { [motorMounts(tree)[0]!.id!]: motor }, appVersion: APP_VERSION, savedAt: Date.now() }));
      vi.spyOn(nozzleDb, 'publishedExitSync').mockReturnValue(undefined);
      const host = await mountApp();
      await openTab(host, 'Motors & Configuration');
      const entry = format === 'rkt' ? 'Save .rkt' : 'Save .CDX1';
      if (confirmed) {
        await saveAs(host, entry, false);
        expect(confirms.mock.lastCall![0].lossDialog?.report.format).toBe(format);
      }
      let release!: () => void;
      const gate = new Promise<'ready'>(resolve => { release = () => resolve('ready'); });
      const lookup = vi.spyOn(nozzleDb, 'loadNozzleDb').mockReturnValue(gate);
      const check = vi.spyOn(formatLoss, 'checkFormatLossSafely');
      if (confirmed) {
        const props = confirms.mock.lastCall![0];
        await act(async () => { props.saveLossy(format, props.lossDialog!.report); });
      } else await saveAs(host, entry, false);
      expect(lookup).toHaveBeenCalled();
      check.mockClear();
      await act(async () => {
        const props = picker.mock.lastCall![0];
        props.beginSelection!('Queued motor');
        props.onSelect(motor.label, { ...motor.spec, ejectionDelay: 12 }, motor.meta);
        release();
        await gate;
      });
      expect(saveFile).not.toHaveBeenCalled();
      expect(check).not.toHaveBeenCalled();
      expect(host.textContent).toContain('The design changed while preparing the export. Try again.');
    }, 30000);

  it.each(['Save .rkt', 'Save .CDX1'])('hand r3 %s rechecks a pick that is still loading after the nozzle data', async entry => {
    const picker = vi.spyOn(motorPicker, 'MotorPicker');
    const { motor } = await shippedMotor();
    const tree = defaultTree();
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS,
      mountMotors: { [motorMounts(tree)[0]!.id!]: motor }, appVersion: APP_VERSION, savedAt: Date.now() }));
    vi.spyOn(nozzleDb, 'publishedExitSync').mockReturnValue(undefined);
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    let release!: () => void;
    const gate = new Promise<'ready'>(resolve => { release = () => resolve('ready'); });
    const lookup = vi.spyOn(nozzleDb, 'loadNozzleDb').mockReturnValue(gate);
    const check = vi.spyOn(formatLoss, 'checkFormatLossSafely');
    await saveAs(host, entry, false);
    expect(lookup).toHaveBeenCalled();
    check.mockClear();
    await act(async () => {
      picker.mock.lastCall![0].beginSelection!('Still loading');
      release();
      await gate;
    });
    expect(check).not.toHaveBeenCalled();
    expect(saveFile).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Wait for the selected motor to load before saving');
  }, 30000);

  it('round r3 ends the pick token and releases its reload hold on App unmount', async () => {
    const picker = vi.spyOn(motorPicker, 'MotorPicker');
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await openTab(host, 'Motors & Configuration');
    const begin = picker.mock.lastCall![0].beginSelection!;
    let token!: ReturnType<typeof begin>;
    await act(async () => { token = begin('Pending'); });
    expect(token()).toBe(true);
    expect(isRequestedReloadHeld()).toBe(true);
    const ended = vi.fn();
    expect(token.ended).toBeDefined();
    void token.ended!.then(ended);
    await unmountAll();
    expect(ended).toHaveBeenCalledWith('cancelled');
    expect(token()).toBe(false);
    expect(isRequestedReloadHeld()).toBe(false);
    vi.spyOn(sessionStore, 'sessionConflicted').mockReturnValue(true);
    expect(isRequestedReloadHeld()).toBe(true);
  }, 30000);

  it('round r3 ends a Motor Browser Load motor at the pick deadline', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const { motor } = await shippedMotor();
    await openTab(host, 'Motors & Configuration');
    await act(async () => { button(host, 'Browse motors').click(); });
    const offered = () => host.querySelector<HTMLTableRowElement>('tbody tr[tabindex]:not([aria-disabled="true"])');
    await waitFor(() => !!offered(), 'browser motor row');
    await act(async () => { offered()!.click(); });
    let finish!: (spec: MountMotor['spec']) => void;
    const pending = new Promise<MountMotor['spec']>(resolve => { finish = resolve; });
    const fetch = vi.spyOn(thrustcurve, 'fetchMotorSpec').mockReturnValue(pending);
    vi.useFakeTimers();
    try {
      await act(async () => { button(host, 'Load motor').click(); });
      expect(fetch).toHaveBeenCalledOnce();
      expect(button(host, 'Loading').disabled).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(19_999); });
      expect(button(host, 'Loading').disabled).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(button(host, 'Load motor').disabled).toBe(false);
      expect(host.textContent).toContain('If it happens again, reload the page.');
      await act(async () => { finish(motor.spec); await pending; });
      expect(button(host, 'Load motor').disabled).toBe(false);
    } finally { vi.useRealTimers(); }
  }, 30000);

  it.each(['Save .ork', 'Export .csv', 'Print design / flight report', 'Export flight-data bundle'])(
    'round r2 %s checks a pick that began before the menu can rerender', async action => {
      const picker = vi.spyOn(motorPicker, 'MotorPicker');
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      await openTab(host, 'Motors & Configuration');
      const props = picker.mock.calls.at(-1)![0];
      if (action.includes('bundle')) {
        await act(async () => { host.querySelector<HTMLButtonElement>('.vitals-launch')!.click(); });
        await waitFor(() => !![...host.querySelectorAll('button')].find(b => b.textContent === action), 'bundle available');
      } else await act(async () => { button(host, 'Save As / Export').click(); });
      const entry = button(host, action);
      const prepare = vi.spyOn(exportAssembly, 'prepareOrkExport');
      const lookup = vi.spyOn(nozzleDb, 'loadNozzleDb');
      const printer = vi.mocked(openPrintDocument);
      printer.mockClear();
      await act(async () => {
        props.beginSelection!('Pending motor');
        expect(entry.disabled).toBe(false);
        entry.click();
      });
      expect(prepare).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
      expect(printer).not.toHaveBeenCalled();
      expect(saveFile).not.toHaveBeenCalled();
      expect(host.textContent).toContain('Wait for the selected motor to load before saving');
    }, 30000);

  it.each(['move', 'duplicate', 'paste', 'add part', 'add stage'])(
    'round r2 makes %s one standalone undo step', async action => {
      const rendered = vi.spyOn(componentTree, 'ComponentTree');
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      const original = storedSession()!.tree;
      const tube = original.components[0]!.children!.find(n => n.type === 'bodytube')!;
      const fin = tube.children!.find(n => n.type === 'trapezoidfinset')!;
      const props = () => rendered.mock.calls.at(-1)![0];
      vi.spyOn(performance, 'now').mockReturnValue(1_000);
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Rename before tree action');
      if (action === 'paste') await act(async () => { props().onCopy(fin.id!); });
      await act(async () => {
        if (action === 'move') props().onMove(fin.id!, tube.children!.at(0) === fin ? 1 : -1);
        if (action === 'duplicate') props().onDuplicate(fin.id!);
        if (action === 'paste') props().onPaste(tube.id!);
        if (action === 'add part') props().onAdd(tube.id!, 'parachute');
        if (action === 'add stage') props().onAddStage();
      });
      expect(props().tree.components).not.toEqual(original.components);
      await act(async () => { button(host, 'Undo').click(); });
      expect(props().tree.components).toEqual(original.components);
      expect(shownName(host)).toBe('Rename before tree action');
    }, 30000);

  it.each([-1, 1] as const)('round r3 skips moving past the sibling boundary (%s)', async direction => {
    const rendered = vi.spyOn(componentTree, 'ComponentTree');
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const tree = storedSession()!.tree;
    const children = tree.components[0]!.children!;
    const part = direction === -1 ? children[0]! : children.at(-1)!;
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Rename before boundary move');
    clock.mockReturnValue(1_801); // past the coalescing window: a timed commit would be a step of its own
    await act(async () => { rendered.mock.lastCall![0].onMove(part.id!, direction); });
    await act(async () => { button(host, 'Undo').click(); });
    expect(shownName(host)).toBe(tree.name);
    expect(button(host, 'Undo').disabled).toBe(true);
  }, 30000);

  it.each(['Estimate', 'Acts as motor mount', 'allowance', 'shroud', 'fin align', 'body tube mount',
    'override scope mass', 'override scope CG', 'override scope Cd'])(
    'round r3 gives %s its own Undo step through App', async action => {
      let tree = defaultTree();
      const body = tree.components[0]!.children!.find(node => node.type === 'bodytube')!;
      const fin = body.children!.find(node => node.type === 'trapezoidfinset')!;
      if (action.startsWith('override scope')) tree = updateNode(tree, body.id!, { overrideMass: 0.1, overrideCGX: 0.1, overrideCD: 0.4 });
      if (action === 'allowance') tree = addChild(tree, body.id!, {
        type: 'masscomponent', id: 'test-allowance', name: 'Build allowance', mass: 0.02, length: 0.001,
      });
      if (action === 'fin align') tree = addChild(tree, body.id!, { ...fin, id: 'test-fins', name: 'Second fin set' });
      const treePanel = vi.spyOn(componentTree, 'ComponentTree');
      const properties = vi.spyOn(propertyPanel, 'PropertyPanel');
      const measured = vi.spyOn(measuredMassBox, 'MeasuredMassBox');
      const confirms = vi.spyOn(designConfirms, 'DesignConfirms');
      if (action !== 'shroud') localStorage.setItem(SESSION_KEY, JSON.stringify({
        tree, mountMotors: {}, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      }));
      const host = await mountApp();
      if (action === 'shroud') {
        await waitFor(starterStored, 'starter motor');
        const shroudTree: RocketTree = { name: 'Shroud fixture', components: [{ type: 'stage', children: [{ type: 'bodytube',
          length: 0.3, outerRadius: 0.02, thickness: 0.001, children: [{ type: 'freeformfinset',
            name: 'Camera Shroud', finCount: 1, thickness: 0.025, crossSection: 'rounded', overrideMass: 0.05,
            points: [[0, 0], [0, 0.02], [0.08, 0.02], [0.08, 0]] }] }] }] };
        await pick(host, new File([exportOrk({ tree: shroudTree, name: shroudTree.name! })], 'Shroud.ork'));
        await waitFor(() => shownName(host) === shroudTree.name, 'opened shroud design');
        await waitFor(() => !!confirms.mock.lastCall?.[0].shroudPrompt?.length, 'shroud conversion question');
      }
      const current = () => treePanel.mock.lastCall![0].tree;
      const original = current().components;
      if (action === 'Estimate' || action === 'Acts as motor mount') {
        const mount = motorMounts(current())[0]!;
        await act(async () => { [...host.querySelectorAll<HTMLElement>('.tree-label')].find(el => el.textContent === mount.name)!.click(); });
      }
      if (action === 'fin align') {
        await act(async () => { [...host.querySelectorAll<HTMLElement>('.tree-label')].find(el => el.textContent === fin.name)!.click(); });
      }
      if (action === 'body tube mount' || action.startsWith('override scope')) {
        await act(async () => { [...host.querySelectorAll<HTMLElement>('.tree-label')].find(el => el.textContent === body.name)!.click(); });
      }
      vi.spyOn(performance, 'now').mockReturnValue(1_000);
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Rename before one-shot action');
      await act(async () => {
        if (action === 'Estimate') host.querySelector<HTMLButtonElement>('[aria-label^="Estimate maximum motor length"]')!.click();
        if (action === 'Acts as motor mount') {
          [...host.querySelectorAll('label')].find(label => label.textContent?.trim() === action)!.control!.click();
        }
        if (action === 'body tube mount') {
          [...host.querySelectorAll('label')].find(label => label.textContent?.trim().startsWith('Motor mount (motor loads'))!.control!.click();
        }
        if (action.startsWith('override scope')) {
          const quantity = action.split(' ').at(-1)!;
          host.querySelector<HTMLInputElement>(`[aria-label^="Use this ${quantity} override instead of everything"]`)!.click();
        }
        if (action === 'allowance') measured.mock.lastCall![0].onRemove();
        if (action === 'shroud') confirms.mock.lastCall![0].onConvertShrouds();
        if (action === 'fin align') properties.mock.lastCall![0].onAutoAlignFins!(body.id!);
      });
      expect(current().components).not.toEqual(original);
      await act(async () => { button(host, 'Undo').click(); });
      expect(current().components).toEqual(original);
      expect(shownName(host)).toBe('Rename before one-shot action');
    }, 30000);

  it('hand r3 gives the nozzle button its own Undo step', async () => {
    const tree = defaultTree();
    tree.components[0]!['nozzleExitDiameter'] = 0.02;
    const { motor } = await shippedMotor();
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now(),
      mountMotors: { [motorMounts(tree)[0]!.id!]: { ...motor, meta: { ...motor.meta, statedNozzleExitM: 0.009 } } } }));
    const fields = vi.spyOn(nozzleField, 'NozzleField');
    const host = await mountApp();
    const exit = () => fields.mock.lastCall![0].exitDiameterM;
    vi.spyOn(performance, 'now').mockReturnValue(1_000);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Rename before the nozzle button');
    await openTab(host, 'Motors & Configuration');
    expect(exit()).toBe(0.02);
    const use = () => [...host.querySelectorAll<HTMLButtonElement>('[data-nozzle="disagrees"] button')].find(b => b.textContent!.startsWith('Use '));
    await waitFor(() => !!use(), 'the offer of the stated exit');
    await act(async () => { use()!.click(); });
    expect(exit()).toBeNull();
    await act(async () => { button(host, 'Undo').click(); });
    expect(exit()).toBe(0.02);
    expect(shownName(host)).toBe('Rename before the nozzle button');
  }, 30000);

  it.each(['Save .ork', 'Recovery sizing', 'Warning acknowledgements'])(
    'round r3 keeps equivalent Auto flight evidence in %s after switching to Classic', async surface => {
      const tree = defaultTree();
      tree.components[0]!['nozzleExitDiameter'] = 0.02;
      const body = tree.components[0]!.children!.find(node => node.type === 'bodytube')!;
      const mount = motorMounts(tree)[0]!;
      const twin = 'test-second-mount';
      const clustered = addChild(tree, body.id!, { ...mount, id: twin, name: 'Second motor mount' });
      const { motor } = await shippedMotor();
      const motors = {
        [mount.id!]: { ...motor, meta: { ...motor.meta, statedNozzleExitM: 0.009, autoDelay: true } },
        [twin]: { ...motor, meta: { ...motor.meta, statedNozzleExitM: 0.013 } },
      };
      const config = { id: 'test-flight', name: 'Test flight', motors };
      localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: clustered, launch: DEFAULT_CONDITIONS,
        mountMotors: motors, activeConfigId: config.id, savedConfigs: [config], configLayers: 1,
        appVersion: APP_VERSION, savedAt: Date.now() }));
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, aeroModel: 'auto', rogersKbf: false }));
      const recovery = vi.spyOn(recoverySizing, 'RecoverySizingPanel');
      const details = vi.spyOn(simResults, 'SimRunDetails');
      const exportInput = vi.spyOn(exportAssembly, 'flightExportInput');
      const host = await mountApp();
      const launch = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
      await waitFor(() => !launch.disabled, 'ready to fly');
      await act(async () => { launch.click(); });
      await waitFor(() => !!details.mock.lastCall, 'Auto flight results');
      const { run, warningAck } = details.mock.lastCall![0];
      expect(run).toMatchObject({ aeroModel: 'classic', rogersKbf: false });
      expect(warningAck).toBeDefined();
      const model = host.querySelector<HTMLSelectElement>('.vitals-aero-select')!;
      await act(async () => {
        model.value = 'eb';
        model.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(exportInput.mock.lastCall![0].provenanceKey.designKey).not.toBe(run.designKey);
      if (surface === 'Save .ork') {
        await saveAs(host, surface);
        const imported = importOrk(lastSaveXml());
        expect(imported.storedSimulations?.[0]?.data.runId).toBe(run.id);
        const flownDelay = run.delayResolution?.mounts.find(entry => entry.mountId === mount.id)?.flownDelay;
        expect(Number.isFinite(flownDelay)).toBe(true);
        expect(Object.values(imported.motors).map(entry => entry.delay)).toContain(flownDelay);
        expect(host.textContent).toContain('the delay it flies on Auto');
      } else if (surface === 'Recovery sizing') {
        await openTab(host, 'Design');
        expect(recovery.mock.lastCall![0].apogeeM).toBe(run.maxAltitude);
      } else {
        expect(details.mock.lastCall![0].warningAck).toBeDefined();
      }
    }, 30000);

  it('Dec21:S2-1 S2-2 S2-b2 holds saves, shares and reloads until a quick pick settles', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await openTab(host, 'Motors & Configuration');
    const motor = Object.values(storedSession()!.mountMotors!)[0]!;
    let finish!: (motor: MountMotor | null) => void;
    const curve = new Promise<MountMotor | null>(resolve => { finish = resolve; });
    vi.mocked(loadCatalogueMotor).mockReturnValueOnce(curve);
    const select = [...host.querySelectorAll('label')].find(l => l.textContent === 'Quick picks')!.control as HTMLSelectElement;
    await act(async () => {
      select.value = [...select.options].find(o => o.value && o.value !== select.value)!.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    try {
      expect.soft(isReloadHeld()).toBe(true);
      expect.soft(isRequestedReloadHeld()).toBe(true);
      await act(async () => { button(host, 'Save As / Export').click(); });
      for (const label of ['Save .ork', 'Copy share link', 'Save .rkt', 'Save .CDX1', 'Export .csv', 'Export .xlsx', 'Print design / flight report']) {
        const action = button(host, label);
        expect.soft(action.disabled, label).toBe(true);
        expect.soft(action.title, label).toBe('Wait for the selected motor to load before saving');
      }
    } finally {
      await act(async () => { finish(motor); await curve; });
    }
    expect(button(host, 'Save .ork').disabled).toBe(false);
  }, 30000);

  it('Dec21:BL-1 resumes a pending starter after pagehide and keeps a subsequently unloaded mount empty', async () => {
    const motor = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    let finish!: (result: MountMotor | null) => void;
    const curve = new Promise<MountMotor | null>(resolve => { finish = resolve; });
    vi.mocked(loadCatalogueMotor).mockReturnValueOnce(curve);
    await mountApp();
    await unmountAll();
    finish(null);
    expect(storedSession()?.mountMotors).toEqual({});
    vi.mocked(loadCatalogueMotor).mockResolvedValueOnce(motor);
    const host = await mountApp();
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(starterStored()).toBe(true);
    await openTab(host, 'Motors & Configuration');
    await act(async () => { button(host, 'Unload').click(); });
    await unmountAll();
    vi.mocked(loadCatalogueMotor).mockClear();
    await mountApp();
    expect(loadCatalogueMotor).not.toHaveBeenCalled();
    expect(storedSession()?.mountMotors).toEqual({});
  }, 30000);

  it.each(['saved before landing', 'failed before reload'])('round r2 handles a starter motor %s', async scenario => {
    const starter = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const pending = pendingCurve();
    let host = await mountApp();
    if (scenario === 'saved before landing') {
      await saveAs(host, 'Save .ork');
      expect(Object.keys(importOrk(lastSaveXml()).motors)).toHaveLength(0);
      await act(async () => { pending.finish(starter); await pending.curve; });
      window.dispatchEvent(new Event('pagehide'));
      expect(storedSession()?.mountMotors).toEqual({});
      expect(storedSession()?.pendingStarterMountId).toBeUndefined();
    } else {
      await act(async () => { pending.finish(null); await pending.curve; });
      await unmountAll();
      expect(storedSession()?.pendingStarterMountId).toBe(motorMounts(storedSession()!.tree)[0]!.id);
      vi.mocked(loadCatalogueMotor).mockResolvedValueOnce(starter);
      host = await mountApp();
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
      expect(starterStored()).toBe(true);
    }
  }, 30000);

  it.each(['delete', 'New'])('round r3 installs the pending starter after %s and Undo', async edit => {
    const starter = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    const pending = pendingCurve();
    const rendered = vi.spyOn(componentTree, 'ComponentTree');
    const host = await mountApp();
    const currentTree = () => rendered.mock.lastCall![0].tree;
    const mount = motorMounts(currentTree())[0]!;
    if (edit === 'delete') await act(async () => { rendered.mock.lastCall![0].onDelete(mount.id!); });
    else await act(async () => { button(host, '✕ New').click(); });
    expect(motorMounts(currentTree())).toHaveLength(0);
    await act(async () => { button(host, 'Undo').click(); });
    expect(motorMounts(currentTree())[0]?.id).toBe(mount.id);
    await act(async () => { pending.finish(starter); await pending.curve; });
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()?.mountMotors?.[mount.id!]?.label).toBe(starter.label);
  }, 30000);

  it.each(['Save .ork', 'Save .rkt', 'Save .CDX1', 'Open'])(
    'round r3 retires a failed starter after %s', async action => {
      vi.mocked(loadCatalogueMotor).mockRejectedValueOnce(new Error('Curve unavailable'));
      const host = await mountApp();
      window.dispatchEvent(new Event('pagehide'));
      expect(storedSession()?.pendingStarterMountId).toEqual(expect.any(String));
      if (action === 'Open') {
        const tree = { ...defaultTree(), name: 'Opened without a motor' };
        await pick(host, new File([exportOrk({ name: tree.name, tree })], 'Replacement.ork'));
        await waitFor(() => shownName(host) === tree.name, 'opened design');
      } else {
        await saveAs(host, action);
        expect(saveFile).toHaveBeenCalledOnce();
      }
      await unmountAll();
      expect(storedSession()?.designFile).toBeTruthy();
      expect(storedSession()?.pendingStarterMountId).toBeUndefined();
      vi.mocked(loadCatalogueMotor).mockClear();
      await mountApp();
      expect(loadCatalogueMotor).not.toHaveBeenCalled();
    }, 30000);

  it('round r3 ignores a stale starter marker on a restored named file', async () => {
    const tree = defaultTree();
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
      pendingStarterMountId: motorMounts(tree)[0]!.id,
      designFile: openedDesignFileRef('Already saved.ork', 'ork', tree.name),
      appVersion: APP_VERSION, savedAt: Date.now() }));
    await mountApp();
    expect(loadCatalogueMotor).not.toHaveBeenCalled();
  });

  it.each(['drag', 'delete'])('Dec21:S7e-3 S7e-b9 undoes a fin %s without undoing the preceding rename', async edit => {
    const schematic = vi.spyOn(treeSchematic, 'TreeSchematic');
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const tree = storedSession()!.tree;
    const fin = tree.components[0]!.children!.find(n => n.type === 'bodytube')!.children!.find(n => n.type === 'trapezoidfinset')!;
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed rocket');
    if (edit === 'drag') {
      const props = schematic.mock.calls.findLast(([props]) => !!props.onPatchNode)?.[0];
      const position = { method: 'top', offset: 0.02 } as const;
      await act(async () => { props!.onPatchNode!(fin.id!, { position }); });
      window.dispatchEvent(new Event('pagehide'));
      expect(treeModel.findNode(storedSession()!.tree, fin.id!)?.position).toEqual(position);
    } else {
      await act(async () => { [...host.querySelectorAll<HTMLElement>('.tree-label')].find(el => el.textContent === fin.name)!.click(); });
      await act(async () => { host.querySelector<HTMLButtonElement>(`[aria-label="Delete ${fin.name}"]`)!.click(); });
    }
    await act(async () => { button(host, 'Undo').click(); });
    expect(shownName(host)).toBe('Renamed rocket');
    window.dispatchEvent(new Event('pagehide'));
    expect(treeModel.findNode(storedSession()!.tree, fin.id!)).toEqual(fin);
  }, 30000);

  it('round r2 skips an unchanged schematic release without swallowing companion edits', async () => {
    const schematic = vi.spyOn(treeSchematic, 'TreeSchematic');
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const tree = storedSession()!.tree;
    const fin = tree.components[0]!.children!.find(n => n.type === 'bodytube')!.children!.find(n => n.type === 'trapezoidfinset')!;
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Rename before unchanged release');
    clock.mockReturnValue(1_801);
    const props = schematic.mock.calls.findLast(([props]) => !!props.onPatchNode)![0];
    await act(async () => { props.onPatchNode!(fin.id!, { position: positionOf(fin) }); });
    await act(async () => { button(host, 'Undo').click(); });
    expect(shownName(host)).toBe(tree.name);
    expect(button(host, 'Undo').disabled).toBe(true);
  }, 30000);

  it('Dec21:S2-6 leaves the newest save receipt visible when the earlier write finishes last', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let finish!: (outcome: SaveOutcome) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await saveAs(host, 'Save .rkt');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'downloaded', name: 'Newest.ork', fellBack: 'Folder write failed' });
    await saveAs(host, 'Save .ork');
    const receipt = () => document.querySelector('[aria-label="Notices"]')?.textContent;
    await act(async () => { document.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]')?.click(); });
    expect(receipt()).toContain('Newest.ork');
    await act(async () => { finish({ kind: 'saved', name: 'Earlier.rkt' }); });
    expect(receipt()).toContain('Newest.ork');
    expect(host.querySelector('.earlier-save-note')?.textContent).toContain('Earlier.rkt');
  }, 30000);

  it('round r2 queues a warning, informational receipts and an older failure in order', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const complete: ((outcome: SaveOutcome) => void)[] = [];
    let fail!: (error: Error) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    await saveAs(host, 'Save .ork');
    for (let i = 0; i < 3; i++) {
      vi.mocked(saveFile).mockImplementationOnce(() => new Promise(resolve => { complete.push(resolve); }));
      await saveAs(host, 'Save .ork');
    }
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'downloaded', name: 'Newest.ork', fellBack: 'folder unavailable' });
    await saveAs(host, 'Save .ork');
    await act(async () => {
      complete[0]!({ kind: 'downloaded', name: 'Warning.ork', fellBack: 'folder unavailable' });
      complete[1]!({ kind: 'downloaded', name: 'First.ork' });
      complete[2]!({ kind: 'downloaded', name: 'Second.ork' });
      fail(new Error('earlier write failed'));
    });
    const queue = host.querySelector<HTMLElement>('.earlier-save-note')!;
    for (const phrase of ['Warning.ork', 'First.ork', 'Second.ork', 'earlier write failed']) {
      expect(queue.textContent).toContain(phrase);
      await act(async () => { queue.querySelector('button')!.click(); });
    }
    expect(host.querySelector('[aria-label="Notices"]')?.textContent).toContain('Newest.ork');
  }, 30000);

  it.each(['Save .rkt', 'Save .CDX1'])('round r3 queues a failure from an older %s', async entry => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let fail!: (error: Error) => void;
    vi.mocked(saveFile).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    await saveAs(host, entry);
    expect(saveFile).toHaveBeenCalledOnce();
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'downloaded', name: 'Newest.ork', fellBack: 'Newest folder failed' });
    await saveAs(host, 'Save .ork');
    await act(async () => { fail(new Error('Earlier format could not write')); });
    expect(host.querySelector('.earlier-save-note')?.textContent).toContain('Earlier format could not write');
    expect(host.querySelector('[aria-label="Notices"]')?.textContent).toContain('Newest folder failed');
  }, 30000);

  it('round r3 queues an older save’s Recent error after a newer save of the same document', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    let finish!: (note: string) => void;
    vi.mocked(recentDesigns.rememberRecentDesign).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'downloaded', name: 'Earlier.ork' });
    await saveAs(host, 'Save .ork');
    await waitFor(() => !!finish, 'older Recent copy in progress');
    vi.mocked(saveFile).mockResolvedValueOnce({ kind: 'downloaded', name: 'Newest.ork' });
    await saveAs(host, 'Save .ork');
    await act(async () => { finish('Earlier file could not be kept in Recent.'); });
    expect(host.querySelector('.earlier-save-note')?.textContent).toContain('Earlier file could not be kept in Recent.');
    expect(host.querySelector('.earlier-save-note')?.textContent).toContain('Earlier.ork');
    expect(host.querySelector('.recent-storage-note')?.textContent).toBe('');
  }, 30000);

  it('Dec21:S2-g2 drops a replay when New lands during its paint yield', async () => {
    let host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await act(async () => host.querySelector<HTMLButtonElement>('.vitals-launch')!.click());
    await waitFor(() => host.textContent!.includes('Saved simulations'), 'completed flight');
    await saveAs(host, 'Save .ork');
    await unmountAll();
    host = await mountApp();
    await openTab(host, 'Results');
    const frame: FrameRequestCallback[] = [];
    const replay = vi.spyOn(flightRunner, 'reflyRun').mockImplementation(() => { throw new Error('Stale replay error'); });
    const requestFrame = window.requestAnimationFrame;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frame.push(callback));
    try {
      const history = [...host.querySelectorAll('h2')].find(h => h.textContent?.startsWith('Saved simulations'))!.parentElement!;
      await act(async () => button(history, 'Show').click());
      await act(async () => button(host, '📈 Charts').click());
      expect(frame.length).toBeGreaterThan(0);
      await openTab(host, 'Design');
      await act(async () => button(host, '✕ New').click());
      expect(shownName(host)).toBe('New Rocket');
    } finally {
      vi.stubGlobal('requestAnimationFrame', requestFrame);
      await act(async () => {
        for (const callback of frame) callback(0);
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    }
    expect(replay).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('Stale replay error');
  }, 30000);

  it('Dec21:S2-g3 / Dec21:S2-g8 refreshes CDX1 loss notes after a pressure-unit-only change', async () => {
    const prefsKey = 'online-openrocket.prefs.v1';
    localStorage.setItem(prefsKey, JSON.stringify({ tourOff: true, units: { pressure: 'mbar' } }));
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: defaultTree(), mountMotors: {},
      launch: { ...DEFAULT_CONDITIONS, launchAltitudeM: 0, pressureHPa: 850 },
      designFile: { format: 'cdx1', name: 'Pressure.CDX1', via: 'opened' }, savedAt: Date.now(), appVersion: APP_VERSION }));
    const host = await mountApp();
    const preview = () => host.querySelector<HTMLButtonElement>('.design-loss-warning')!;
    await waitFor(() => !!preview(), 'CDX1 loss preview');
    await act(async () => { preview().click(); });
    expect(host.querySelector('[role="dialog"]')?.textContent).toMatch(/Reopening in the app sets Station pressure to [\d.]+\s+mbar/);
    await act(async () => { button(host.querySelector('[role="dialog"]')!, 'Close').click(); });
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited pressure design');
    // The name edit starts its own 500 ms refresh of the notes. Let it run first,
    // so that the unit change below has to refresh them by itself (Dec21:S2-g3).
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
    await act(async () => { button(host, '✕ New').click(); });
    const confirmation = () => host.querySelector('[aria-label="Start a new design"]');
    expect(confirmation()?.textContent).toMatch(/Reopening in the app sets Station pressure to [\d.]+\s+mbar/);
    await act(async () => {
      const newValue = JSON.stringify({ tourOff: true, units: { pressure: 'inHg' } });
      localStorage.setItem(prefsKey, newValue);
      window.dispatchEvent(new StorageEvent('storage', { key: prefsKey, newValue, storageArea: localStorage }));
    });
    expect(confirmation()?.textContent).toMatch(/Reopening in the app sets Station pressure to [\d.]+\s+inHg/);
    await act(async () => { button(confirmation()!, 'Cancel').click(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
    await act(async () => { preview().click(); });
    expect(host.querySelector('[role="dialog"]')?.textContent).toMatch(/Reopening in the app sets Station pressure to [\d.]+\s+inHg/);
  }, 30000);

  it('Dec21:S2-5 closes the recovery editor when switching an imported working configuration to None', async () => {
    const tree = { ...defaultTree(), name: 'Scope test' };
    const mount = motorMounts(tree)[0]!.id!;
    const { row, motor } = await shippedMotor();
    const xml = exportOrk({ name: tree.name, tree, activeConfigId: 'working', configs: [{
      id: 'working', name: 'Working flight', isDefault: true,
      motors: { [mount]: { manufacturer: row.manufacturerAbbrev, designation: row.designation,
        delay: motor.spec.ejectionDelay, diameter: row.diameter / 1000, length: row.length / 1000 } },
      ignitions: { [mount]: { event: 'launch', delay: 0 } },
    }] });
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await pick(host, new File([xml], 'scope.ork'));
    await waitFor(() => shownName(host) === tree.name, 'imported scope test design');
    await openTab(host, 'Motors & Configuration');
    await act(async () => { button(host, 'Edit…').click(); });
    const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    await act(async () => { chooser.value = ''; chooser.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(host.querySelector('.flight-scope')).toBeNull();
    expect([...host.querySelectorAll('button')].some(b => b.textContent === 'Edit…' && b.getAttribute('aria-expanded') === 'true')).toBe(false);
  }, 30000);

  it('Dec21:S2-b8 selects the transferred ignition override after deleting the working configuration', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const { motor } = await shippedMotor();
    const motors = { [mount]: motor };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: motors, launch: DEFAULT_CONDITIONS,
      appVersion: APP_VERSION, savedAt: Date.now(), configLayers: 1, activeConfigId: 'working',
      savedConfigs: [{ id: 'working', name: 'Working flight', motors, ignitions: { [mount]: { event: 'launch', delay: 0 } } }] }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const scope = () => [...host.querySelectorAll('fieldset')].find(f => f.querySelector('legend')?.textContent === 'Ignition changes apply to')!;
    await act(async () => { scope().querySelectorAll('input')[0]!.click(); });
    await openConfigOverview(host);
    for (const label of ['Delete', 'Confirm delete']) {
      await act(async () => { host.querySelector<HTMLButtonElement>(`[aria-label^="${label} Working flight"]`)!.click(); });
    }
    expect(scope().querySelectorAll('input')[1]!.checked).toBe(true);
  }, 30000);

  it.each(['ork', 'rkt', 'missing delay', 'unreadable delay'])('Dec21:BL-6 shows %s plugged import advice only while its loaded mount is present', async format => {
    const tree = { ...defaultTree(), name: 'Plugged import' };
    const { row, motor } = await shippedMotor();
    const xml = exportOrk({ name: tree.name, tree, motors: { [motorMounts(tree)[0]!.id!]: {
      manufacturer: row.manufacturerAbbrev, designation: row.designation, delay: Infinity, diameter: row.diameter / 1000, length: row.length / 1000,
    } } });
    const rkt = `<RockSimDocument><DesignInformation><RocketDesign>
      <Name>${tree.name}</Name><StageCount>1</StageCount>
      <Stage3Parts><BodyTube><Name>Mount</Name><OD>24.8</OD><ID>18.1</ID>
        <Len>100</Len><IsMotorMount>1</IsMotorMount><SerialNo>7</SerialNo></BodyTube></Stage3Parts>
      <SimulationResultsList><SimulationResults><Stage3Engines><EngineSet>
        <EngineCode>${row.designation}</EngineCode><EngineMfg>${row.manufacturerAbbrev}</EngineMfg><IgnitionDelay>0</IgnitionDelay>
        <MountSerialNo>7</MountSerialNo><EjectionDelay>-2</EjectionDelay></EngineSet></Stage3Engines>
      </SimulationResults></SimulationResultsList></RocketDesign></DesignInformation></RockSimDocument>`;
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const text = format === 'missing delay' ? xml.replace('<delay>none</delay>', '')
      : format === 'unreadable delay' ? xml.replace('<delay>none</delay>', '<delay>unreadable</delay>')
        : format === 'rkt' ? rkt : xml;
    await pick(host, new File([text], format === 'rkt' ? 'plugged.rkt' : 'plugged.ork'));
    await waitFor(() => shownName(host) === tree.name, 'plugged design opened');
    const advice = format.endsWith('delay') ? 'If the motor has a delay, set it on Motors & Configuration.'
      : 'make sure recovery deploys on apogee/altitude';
    await act(async () => { document.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]')?.click(); });
    expect(host.textContent).toContain(advice);
    window.dispatchEvent(new Event('pagehide'));
    const mount = motorMounts(storedSession()!.tree)[0]!;
    await act(async () => { [...host.querySelectorAll<HTMLElement>('.tree-label')].find(el => el.textContent === mount.name)!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>(`[aria-label="Delete ${mount.name}"]`)!.click(); });
    expect(host.textContent).not.toContain(advice);
    await act(async () => { button(host, 'Undo').click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]')?.click(); });
    expect(host.textContent).toContain(advice);
    const picker = vi.spyOn(motorPicker, 'MotorPicker');
    await openTab(host, 'Motors & Configuration');
    const plugged = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
      .find(box => box.closest('label')?.textContent?.trim() === 'plugged')!;
    await act(async () => { plugged.click(); });
    expect(host.textContent).not.toContain(advice);
    await act(async () => { plugged.click(); });
    expect(host.textContent).toContain(advice);
    const props = picker.mock.calls.at(-1)![0];
    await act(async () => { props.onSelect('Different plugged motor',
      { ...motor.spec, designation: 'Fixture replacement', ejectionDelay: Infinity }, { ...motor.meta, motorId: 'replacement-motor' }); });
    expect(host.textContent).not.toContain(advice);
    await act(async () => { props.onSelect(motor.label, motor.spec, motor.meta); });
    expect(host.textContent).not.toContain(advice);
  }, 30000);

  it('keeps the reminder of a plugged motor that is not loaded', async () => {
    const tree = { ...defaultTree(), name: 'Plugged and unlisted' };
    const { motor } = await shippedMotor();
    const xml = exportOrk({ name: tree.name, tree, motors: { [motorMounts(tree)[0]!.id!]: {
      manufacturer: 'Nobody', designation: 'Z9999-Unlisted', delay: Infinity, diameter: 0.018, length: 0.07,
    } } });
    const advice = 'Motor Z9999-Unlisted: plugged (no ejection charge) — make sure recovery deploys on apogee/altitude';
    const unfold = () => act(async () => { document.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]')?.click(); });
    const picker = vi.spyOn(motorPicker, 'MotorPicker');
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await pick(host, new File([xml], 'plugged.ork'));
    await waitFor(() => shownName(host) === tree.name, 'the design opened');
    await unfold();
    expect(host.textContent).toContain(advice);
    // Another motor with a charge: the file's own motor still has none.
    await openTab(host, 'Motors & Configuration');
    await act(async () => { picker.mock.calls.at(-1)![0].onSelect(motor.label, motor.spec, motor.meta); });
    await unfold();
    expect(host.textContent).toContain(advice);
  }, 30000);

  it.each(['only an inactive configuration', 'two configurations', 'a motor that matched nothing'])(
    'hand r3 keeps the delay caution of %s until it is dismissed', async source => {
      const tree = { ...defaultTree(), name: 'Delay caution' };
      const mount = motorMounts(tree)[0]!.id!;
      const { row, motor } = await shippedMotor();
      const matched = source !== 'a motor that matched nothing';
      const ref = { manufacturer: row.manufacturerAbbrev, designation: matched ? row.designation : 'Z9999-Unlisted',
        diameter: row.diameter / 1000, length: row.length / 1000 };
      const config = (id: string, delay: number, isDefault: boolean) => ({ id, name: id, isDefault,
        motors: { [mount]: { ...ref, delay } }, ignitions: { [mount]: { event: 'launch' as const, delay: 0 } } });
      const configs = matched ? [config('opened', motor.spec.ejectionDelay, true), config('waiting', Infinity, false)]
        : [config('opened', Infinity, true)];
      let xml = exportOrk({ name: tree.name, tree, motors: configs[0]!.motors, activeConfigId: 'opened', configs });
      if (source === 'two configurations') xml = xml.replace(/<delay>[\d.]+<\/delay>/, '<delay>none</delay>');
      const unread = source === 'two configurations' ? 2 : 1;
      expect(xml.match(/<delay>none<\/delay>/g)).toHaveLength(unread);
      xml = xml.replaceAll('<delay>none</delay>', '');
      const advice = 'the file gives no ejection delay, so it is read as plugged';
      const unfold = () => act(async () => { document.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]')?.click(); });
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      await pick(host, new File([xml], 'delay.ork'));
      await waitFor(() => shownName(host) === tree.name, 'the design opened');
      await unfold();
      expect(host.textContent).toContain(advice);
      if (source !== 'two configurations') return;
      // Setting the delay here leaves the other configuration's motor plugged, and nothing would say so again.
      await openTab(host, 'Motors & Configuration');
      const plugged = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
        .find(box => box.closest('label')?.textContent?.trim() === 'plugged')!;
      expect(plugged.checked).toBe(true);
      await act(async () => { plugged.click(); });
      await unfold();
      expect(host.textContent).toContain(advice);
    }, 30000);

  it('keeps the delay caution of a motor that the build refuses', async () => {
    const tree = { ...defaultTree(), name: 'Refused motor' };
    const { row } = await shippedMotor();
    const xml = exportOrk({ name: tree.name, tree, motors: { [motorMounts(tree)[0]!.id!]: {
      manufacturer: row.manufacturerAbbrev, designation: row.designation, delay: Infinity, diameter: row.diameter / 1000, length: row.length / 1000,
    } } }).replace('<delay>none</delay>', '');
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const build = designBuild.buildDesign;
    vi.spyOn(designBuild, 'buildDesign').mockImplementation((input, factory) => {
      const result = build({ ...input, assigned: [] }, factory);
      return 'error' in result ? result
        : { ...result, motorFailures: input.assigned.map(([mountId]) => ({ mountId, text: 'Rejected test motor' })) };
    });
    await pick(host, new File([xml], 'refused.ork'));
    await waitFor(() => shownName(host) === tree.name, 'the design opened');
    await act(async () => { document.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]')?.click(); });
    expect(host.textContent).toContain('the file gives no ejection delay, so it is read as plugged');
  }, 30000);

  it.each(['same curve', 'same ID'])('round r3 keeps plugged EX advice after remapping a motor with the %s', async collision => {
    const ex = parseEng('X99 18 70 P 0.01 0.024 Home\n0 0\n0.5 12\n1 0')[0]!;
    const local = collision === 'same curve' ? { ...ex, motorId: 'ex:already-stored' }
      : { ...ex, samples: ex.samples.map(point => ({ ...point, thrust: point.thrust * 2 })) };
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([local]));
    const tree = { ...defaultTree(), name: 'Plugged EX import' };
    const xml = exportOrk({ name: tree.name, tree, motors: { [motorMounts(tree)[0]!.id!]: {
      designation: ex.designation, manufacturer: ex.realManufacturer, exMotorId: ex.motorId,
      exDefinition: ex, delay: Infinity, diameter: ex.diameter / 1000, length: ex.length / 1000,
    } } });
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await pick(host, new File([xml], 'plugged-ex.ork'));
    await waitFor(() => shownName(host) === tree.name, 'embedded EX motor opened');
    window.dispatchEvent(new Event('pagehide'));
    const installed = Object.values(storedSession()!.mountMotors!)[0]!;
    expect(installed.meta.exMotorId).not.toBe(ex.motorId);
    await act(async () => { host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]')?.click(); });
    expect(host.textContent).toContain('make sure recovery deploys on apogee/altitude');
  }, 30000);
});

describe('pending motor choices across App actions', () => {
  it.each([
    { typed: '7', published: null, expected: null, lookupFails: false },
    { typed: '7', published: 0.004, expected: null, lookupFails: false },
    { typed: '0', published: 0.004, expected: 0, lookupFails: false },
    { typed: '7', published: null, expected: null, lookupFails: true },
  ])('r5 locks configuration changes through the deferred pick and nozzle lookup ($typed mm, published $published m, failure $lookupFails)', async ({ typed, published, expected, lookupFails }) => {
    const replacement = (await loadCatalogueMotor('Estes', 'A8', 3))!;
    let finishNozzle!: () => void;
    const nozzleGate = new Promise<void>(resolve => { finishNozzle = resolve; });
    vi.spyOn(nozzleDb, 'nozzleForMotorId').mockImplementation(async id => {
      if (id === replacement.meta.motorId) {
        await nozzleGate;
        if (lookupFails) throw new Error('nozzle lookup failed');
      }
      return id === replacement.meta.motorId && published !== null ? {
        motorId: id!, designation: replacement.spec.designation, manufacturer: 'Test fixture',
        exitDiameterM: published, confidence: 'high', drawings: [],
      } : null;
    });
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await openTab(host, 'Motors & Configuration');
    await act(async () => { button(host, '+ New from loaded motors').click(); });
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(loadCatalogueMotor).mockImplementationOnce(async () => { await gate; return replacement; });
    const select = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'Estes A8-3'))!;
    await act(async () => { select.value = 'Estes A8-3'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    const nozzle = host.querySelector<HTMLInputElement>('input[id^="cfg-nozzle-"]')!;
    await type(nozzle, typed);
    const assertLocked = (locked: boolean) => {
      const duplicate = button(host, 'Duplicate');
      const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
      expect(duplicate.disabled).toBe(locked);
      expect(chooser.disabled).toBe(locked);
      if (locked) {
        expect(duplicate.title).toBe('Wait for the motor to finish loading');
        expect(chooser.title).toBe('Wait for the motor to finish loading');
      }
    };
    assertLocked(true);
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.tree.components[0]!.nozzleExitDiameter).toBeCloseTo(Number(typed) / 1000, 9);
    await act(async () => { button(host, 'Duplicate').click(); });
    await act(async () => { finish(); await gate; });
    assertLocked(true);
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.savedConfigs).toHaveLength(1);
    await act(async () => { finishNozzle(); await nozzleGate; });
    await waitFor(() => nozzle.value === (expected === null ? '' : String(expected * 1000)), 'replacement nozzle decision');
    assertLocked(false);
    await act(async () => { button(host, 'Duplicate').click(); });
    window.dispatchEvent(new Event('pagehide'));
    const saved = storedSession()!;
    expect(saved.savedConfigs).toHaveLength(2);
    for (const c of saved.savedConfigs!) {
      expect(Object.values(c.motors).map(m => m.spec.designation)).toEqual(['A8']);
      expect(c.nozzles?.[saved.tree.components[0]!.id!]).toBe(expected);
    }
    const followed = nozzle.value;
    await act(async () => {
      const chooser = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
      chooser.value = saved.savedConfigs![0]!.id;
      chooser.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.querySelector<HTMLInputElement>('input[id^="cfg-nozzle-"]')!.value).toBe(followed);
  }, 30000);
  it('r5 preserves weighing when duplicating after a deferred same-motor delay pick', async () => {
    const tree = defaultTree();
    const mount = motorMounts(tree)[0]!.id!;
    const c6 = (await loadCatalogueMotor('Estes', 'C6', 3))!;
    const weighed = { ...c6, padMassKg: 0.1,
      padMassWeighedWith: JSON.stringify([[mount, c6.meta.motorId, 1]]) };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS,
      mountMotors: { [mount]: weighed }, savedConfigs: [{ id: 'A', name: 'A', isDefault: true, motors: { [mount]: weighed } }],
      activeConfigId: 'A', configLayers: 1, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await openTab(host, 'Motors & Configuration');
    const replacement = (await loadCatalogueMotor('Estes', 'C6', 5))!;
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(loadCatalogueMotor).mockImplementationOnce(async () => { await gate; return replacement; });
    const select = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'Estes C6-5'))!;
    await act(async () => { select.value = 'Estes C6-5'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(button(host, 'Duplicate').disabled).toBe(true);
    await act(async () => { button(host, 'Duplicate').click(); });
    await act(async () => { finish(); await gate; });
    await waitFor(() => !button(host, 'Duplicate').disabled, 'motor and nozzle settled');
    await act(async () => { button(host, 'Duplicate').click(); });
    window.dispatchEvent(new Event('pagehide'));
    const configs = storedSession()!.savedConfigs!;
    expect(configs).toHaveLength(2);
    for (const config of configs) {
      expect(config.motors[mount]!.spec.ejectionDelay).toBe(5);
      expect(config.motors[mount]!.padMassKg).toBe(weighed.padMassKg);
      expect(config.motors[mount]!.padMassWeighedWith).toBe(weighed.padMassWeighedWith);
    }
  }, 30000);
  it('r5 unlocks configuration controls after a failed motor pick', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await openTab(host, 'Motors & Configuration');
    await act(async () => { button(host, '+ New from loaded motors').click(); });
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(loadCatalogueMotor).mockImplementationOnce(async () => { await gate; throw new Error('motor unavailable'); });
    const select = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'Estes A8-3'))!;
    await act(async () => { select.value = 'Estes A8-3'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(button(host, 'Duplicate').disabled).toBe(true);
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!.disabled).toBe(true);
    await openTab(host, 'Fly');
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!.disabled).toBe(true);
    await act(async () => { finish(); await gate; });
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!.disabled).toBe(false);
    await openTab(host, 'Motors & Configuration');
    expect(button(host, 'Duplicate').disabled).toBe(false);
    await act(async () => { button(host, 'Duplicate').click(); });
    window.dispatchEvent(new Event('pagehide'));
    const configs = storedSession()!.savedConfigs!;
    expect(configs).toHaveLength(2);
    for (const c of configs) expect(Object.values(c.motors).map(m => m.spec.designation)).toEqual(['C6']);
  }, 30000);
  it('S2-b3 holds all Launch controls until a quick pick settles', async () => {
    const fixtureMotor = (designation: string, delay: number) => {
      const [curve] = parseEng(`${designation} 18 70 ${delay} 0.01 0.024 Fixture\n0 0\n0.1 7\n1 0`);
      return mountMotorFromDb({ ...exToDbEntry(curve!), manufacturerAbbrev: 'Estes', motorId: `fixture-${designation}` },
        exToMotorSpec(curve!, delay), delay, { event: 'automatic', delay: 0 });
    };
    vi.mocked(loadCatalogueMotor).mockResolvedValueOnce(fixtureMotor('C6', 5));
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const b6 = fixtureMotor('B6', 4);
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(loadCatalogueMotor).mockImplementationOnce(async () => { await gate; return b6; });
    const launchPanelRender = vi.spyOn(launchPanel, 'LaunchPanel');
    await openTab(host, 'Motors & Configuration');
    const select = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'Estes B6-4'))!;
    const launchBeforePick = launchPanelRender.mock.lastCall![0].onLaunch;
    expect(host.querySelector<HTMLButtonElement>('.vitals-launch')!.disabled).toBe(false);
    await act(async () => { select.value = 'Estes B6-4'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    const vitals = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
    const panel = host.querySelector<HTMLButtonElement>('.launch-panel .launch-btn, .launch-btn:not(.vitals-launch)')!;
    for (const launch of [vitals, panel]) {
      expect(launch.disabled).toBe(true);
      expect(launch.textContent).toContain('Estes B6-4');
    }
    // An already-captured callback still has the enabled render's props.
    // The handler must check the live choice even if the caller has that callback.
    const flights = vi.mocked(flyBuiltDesign).mock.calls.length;
    await act(async () => { launchBeforePick(); });
    expect(host.querySelector('.mount-card')).not.toBeNull();
    expect(flyBuiltDesign).toHaveBeenCalledTimes(flights);
    await openTab(host, 'Fly');
    const fly = host.querySelector<HTMLButtonElement>('.fly-launch')!;
    expect(fly.disabled).toBe(true);
    expect(fly.textContent).toContain('Estes B6-4');
    await act(async () => { finish(); await gate; });
    await waitFor(() => !fly.disabled, 'Launch to enable after the motor lands');
    window.dispatchEvent(new Event('pagehide'));
    expect(Object.values(storedSession()!.mountMotors!).map(m => m.spec.designation)).toEqual(['B6']);
  }, 30000);

  it.each(['Unload', 'Remove', 'remount', 'tab only', 'New', 'Open'])('retires a quick pick across %s', async (action) => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor');
    const a8 = (await loadCatalogueMotor('Estes', 'A8', 3))!;
    let finish!: () => void;
    const gate = new Promise<void>((r) => { finish = r; });
    let started = false;
    vi.mocked(loadCatalogueMotor).mockImplementationOnce(async () => { started = true; await gate; return a8; });
    await openTab(host, 'Motors & Configuration');
    const chooseQuick = async (value: string) => {
      const select = [...host.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === value))!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };
    await chooseQuick('Estes A8-3');
    expect(started).toBe(true);
    if (action === 'Unload') await act(async () => { button(host, 'Unload').click(); });
    if (action === 'Remove') await act(async () => { host.querySelector<HTMLButtonElement>('button[title="Remove this motor"]')!.click(); });
    if (action === 'tab only') { await openTab(host, 'Design'); await openTab(host, 'Motors & Configuration'); }
    if (action === 'remount') {
      await openTab(host, 'Design');
      await openTab(host, 'Motors & Configuration');
      await chooseQuick('Estes B6-4');
      await waitFor(() => { window.dispatchEvent(new Event('pagehide')); return Object.values(storedSession()?.mountMotors ?? {}).some((m) => m.spec.designation === 'B6'); }, 'the later choice');
    }
    if (action === 'New' || action === 'Open') {
      await openTab(host, 'Design');
      if (action === 'New') {
        await act(async () => { button(host, '✕ New').click(); });
        const dialog = host.querySelector('[aria-label="Start a new design"]');
        expect(dialog).not.toBeNull();
        await act(async () => { button(dialog!, 'Discard & start new').click(); });
        await waitFor(() => shownName(host) === 'New Rocket', 'the new design');
      } else {
        await pick(host, new File([fixture(RKT)], RKT));
        const dialog = host.querySelector('[aria-label="Unsaved changes"]');
        expect(dialog).not.toBeNull();
        await act(async () => { button(dialog!, 'Open without saving').click(); });
        await waitFor(() => shownName(host) === RKT_NAME, 'the opened design');
      }
    }
    await act(async () => { finish(); await gate; });
    window.dispatchEvent(new Event('pagehide'));
    const motors = Object.values(storedSession()?.mountMotors ?? {});
    if (action === 'remount') expect(motors.map((m) => m.spec.designation)).toEqual(['B6']);
    else if (action === 'tab only') expect(motors.map((m) => m.spec.designation)).toEqual(['A8']);
    else if (action === 'Open') expect(motors.map((m) => m.spec.designation)).toEqual(['E6']);
    else expect(motors).toEqual([]);
  }, 30000);
});

it('a flight completed behind the Save-As picker remains unsaved', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'the starter motor');
  let finishFlight!: () => void;
  const gate = new Promise<void>((r) => { finishFlight = r; });
  const real = vi.mocked(flyBuiltDesign).getMockImplementation()!;
  let started = false;
  vi.mocked(flyBuiltDesign).mockImplementationOnce(async (input) => {
    started = true;
    const flown = await real(input);
    await gate;
    return flown;
  });
  await act(async () => { button(host, 'Launch').click(); });
  await waitFor(() => started, 'the flight to start');
  let written!: (o: SaveOutcome) => void;
  vi.mocked(saveFile).mockImplementationOnce(() => new Promise<SaveOutcome>((r) => { written = r; }));
  await saveAs(host, 'Save .ork');
  await waitFor(() => !!written, 'the picker');
  await act(async () => { finishFlight(); await gate; });
  await waitFor(() => (JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]') as unknown[]).length === 1, 'the flight');
  await act(async () => { written({ kind: 'saved', name: 'My Rocket.ork' }); });
  await openTab(host, 'Design');
  expect(await guarded(host)).toBe(true);
}, 30000);

it('N032 new .ork share override notes use Altitude independently of Horizontal distance', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: { altitude: 'km', distance: 'ft' } }));
  const xml = `<openrocket version="1.10" creator="OpenRocket 24.12"><rocket><name>Linked heights</name>
    <motorconfiguration configid="cfg-a" default="true"><name>Height overrides</name>
      <stage number="0" active="true"/><stage number="1" active="true"/></motorconfiguration>
    <subcomponents><stage><name>Sustainer</name><subcomponents><bodytube><length>0.4</length><radius>0.02</radius>
      <subcomponents><parachute><name>Main</name><diameter>0.5</diameter>
        <deployevent>altitude</deployevent><deployaltitude>91.44</deployaltitude><deploydelay>0</deploydelay>
        <deploymentconfiguration configid="cfg-a"><deployevent>altitude</deployevent><deployaltitude>152.4</deployaltitude>
          <deploydelay>0</deploydelay></deploymentconfiguration></parachute></subcomponents></bodytube></subcomponents></stage>
    <stage><name>Booster</name><separationevent>altitudedescending</separationevent><separationaltitude>91.44</separationaltitude>
      <separationconfiguration configid="cfg-a"><separationevent>altitudedescending</separationevent>
        <separationaltitude>152.4</separationaltitude></separationconfiguration>
      <subcomponents><bodytube><length>0.2</length><radius>0.02</radius></bodytube></subcomponents></stage>
    </subcomponents></rocket></openrocket>`;
  window.location.hash = (await encodeShareFragment(xml)).replace(/^#/, '');
  const host = await mountApp();
  await waitFor(() => shownName(host) === 'Linked heights', 'the share link to open');
  const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
  if (toggle) await act(async () => { toggle.click(); });
  const notes = host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
  expect(notes).toContain('Main flies at Altitude (descending), 0.152 km (500 ft), not at its own setting (Altitude (descending), 0.0914 km [300 ft])');
  expect(notes).toContain("it uses Altitude (descending), 0.152 km (500 ft), not the stage's own setting (Altitude (descending), 0.0914 km [300 ft])");
}, 30000);

it.each(['file', 'share'])('R12 selected position-repair units reach the App %s door', async door => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: { length: 'ft' } }));
  const xml = '<openrocket version="1.10"><rocket><name>Absolute units</name><subcomponents><stage><subcomponents>'
    + '<bodytube><length>20</length><radius>0.02</radius></bodytube><bodytube><length>1</length><radius>0.02</radius><subcomponents>'
    + '<masscomponent><name>Offset mass</name><mass>0.01</mass><axialoffset method="absolute">-1000</axialoffset></masscomponent>'
    + '</subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>';
  if (door === 'share') window.location.hash = (await encodeShareFragment(xml)).replace(/^#/, '');
  const host = await mountApp();
  if (door === 'file') {
    await waitFor(starterStored, 'the starter motor');
    await pick(host, new File([xml], 'absolute.ork'));
  }
  await waitFor(() => shownName(host) === 'Absolute units', 'the absolute-position design to open');
  const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
  if (toggle) await act(async () => { toggle.click(); });
  expect(host.querySelector('[aria-label="Notices"]')?.textContent).toContain('-3280.84 ft (-1000000 mm)');
}, 30000);

it.each(['file', 'share'])('N032 site note units reach the App %s door', async door => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: { altitude: 'km', distance: 'mi' } }));
  const xml = fixture('unit-site-notes.ork');
  if (door === 'share') window.location.hash = (await encodeShareFragment(xml)).replace(/^#/, '');
  const host = await mountApp();
  if (door === 'file') {
    await waitFor(starterStored, 'the starter motor');
    await pick(host, new File([xml], 'unit-site-notes.ork'));
  }
  await waitFor(() => shownName(host) === 'Unit site notes', 'the site design to open');
  const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
  if (toggle) await act(async () => { toggle.click(); });
  const notes = host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
  expect.soft(notes).toContain('accepts 0 km (0 ft) to 10 km (32808.4 ft)');
  expect.soft(notes).toContain('imported as 10 km (32808.4 ft)');
  expect.soft(notes).toContain('8,500 mi (13,679 km) away. With the sign flipped it is 100 mi (161 km) from them.');
  await waitFor(() => storedSession()?.launch?.launchAltitudeM === 10000, 'the imported launch conditions to be autosaved');
  expect(storedSession()!.launch).toMatchObject({ launchAltitudeM: 10000, latitudeDeg: 26.380273, longitudeDeg: 80.126879 });
}, 30000);

it('a first-visit share link applies without an offer dialog', async () => {
  expect(localStorage.getItem(SESSION_KEY)).toBeNull();
  const xml = exportOrk({ name: 'First linked design', tree: { ...defaultTree(), name: 'First linked design' } });
  window.location.hash = (await encodeShareFragment(xml)).replace(/^#/, '');
  const host = await mountApp();
  await waitFor(() => shownName(host) === 'First linked design' || host.textContent?.includes('This link opens') === true,
    'the share link to decode');
  expect(host.textContent).not.toContain('This link opens');
  expect(shownName(host)).toBe('First linked design');
  expect(host.querySelector('.design-file-name')?.textContent).toBe('Not saved to a file');
  expect(document.title).toBe('First linked design — MMRocket Sim');
}, 30000);

it('a shared design asks before replacing non-tree work on the starter rocket', async () => {
  const first = await mountApp();
  await waitFor(starterStored, 'the starter motor');
  await openTab(first, 'Motors & Configuration');
  await type(input(first, 'Wind avg'), '8');
  await unmountAll();
  const xml = exportOrk({ name: 'Linked', tree: { ...defaultTree(), name: 'Linked' } });
  window.location.hash = (await encodeShareFragment(xml)).replace(/^#/, '');
  const host = await mountApp();
  await waitFor(() => host.textContent?.includes('This link opens') === true, 'the share offer');
  expect(shownName(host)).toBe('My Rocket');
  expect(input(host, 'Wind avg').value).toBe('8');
}, 30000);

async function chooseConfiguration(host: HTMLElement, id: string) {
  await act(async () => {
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]')!;
    select.value = id; select.dispatchEvent(new Event('change', { bubbles: true })); select.focus();
  });
}

/**
 * STORED-STATE HARDENING (cloud session 10), as a user meets it: an autosave
 * someone edited by hand restores with a notice, and Save and the
 * configuration panel still work.
 */
describe('a hand-edited autosave', () => {
  it('r2 S1d-1 an oversized share receipt cautions without promising to reopen', async () => {
    const tree = { name: 'Large', components: [{ type: 'stage', id: 'stage', children: Array.from({ length: 2000 }, (_, i) => ({ type: 'bodytube', id: `b${i}`, length: 0.001, outerRadius: 0.01 })) }] };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: {}, launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      await saveAs(host, 'Copy share link');
      await waitFor(() => writeText.mock.calls.length === 1, 'oversized share link');
      await settle();
      const notice = [...host.querySelectorAll('.notice-item')].find(n => n.textContent?.includes('Share link copied'))!;
      expect(notice.textContent).toContain('cannot reopen');
      expect(notice.textContent).not.toContain('opening it loads');
      expect(notice.classList.contains('message-caution')).toBe(true);
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  }, 60_000);
  it.each([
    ['Save .ork', true, false], ['Copy share link', true, false], ['Copy share link', true, true],
    ['Save .ork', false, false], ['Copy share link', false, false], ['Copy share link', false, true],
  ] as const)('N7 EX receipt %s missing maker %s clipboard fallback %s', async (door, missing, fallback) => {
    const ex = parseEng('Legacy 18 70 5 0.01 0.024 EX\n0 0\n0.5 12\n1 0')[0]!;
    const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
    const loaded = mountMotorFromDb(exToDbEntry(ex), exToMotorSpec(ex, 5), 5,
      { event: 'automatic', delay: 0 }, { exMotorId: ex.motorId });
    if (missing) delete (loaded.spec as { exDefinition?: unknown }).exDefinition;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: loaded },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify(missing ? [{ ...ex, motorId: 'ex:other', realManufacturer: 'Wrong maker' }] : [ex]));
    const host = await mountApp();
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: fallback ? vi.fn().mockRejectedValue(new Error('blocked')) : vi.fn().mockResolvedValue(undefined) } });
    const previousPrompt = Object.getOwnPropertyDescriptor(window, 'prompt');
    Object.defineProperty(window, 'prompt', { configurable: true, value: vi.fn().mockReturnValue(null) });
    try {
      await saveAs(host, door);
      await settle();
      // Wait for the receipt: on a slow runner the clipboard-fallback path posts it after settle()
      // returns (API deploy run 45519555510 failed here once on a commit that had passed twice).
      const receipt = (): Element | undefined => [...host.querySelectorAll('.notice-item')]
        .find(n => n.textContent?.includes(missing ? 'no maker is available' : 'Used EX motors are embedded'));
      await waitFor(() => receipt() !== undefined, 'the EX receipt notice');
      const notice = receipt();
      expect(notice).toBeTruthy();
      expect(notice!.classList.contains('message-caution')).toBe(missing);
      expect(notice!.textContent).not.toContain('original maker');
      const xml = lastSaveXml();
      expect(xml).not.toContain('Wrong maker');
    } finally {
      if (previousPrompt) Object.defineProperty(window, 'prompt', previousPrompt);
      else Reflect.deleteProperty(window, 'prompt');
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('V257-3 shows the shared-ID caution when Save has no listed delays to tell the twins apart', async () => {
    const first = parseEng('X99 18 70 6 0.01 0.024 Home\n0 0\n0.5 12\n1 0')[0]!;
    const twin = { ...first, delays: '8' };
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([first, twin]));
    const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
    const loaded = mountMotorFromDb(exToDbEntry(twin), exToMotorSpec(twin, 8), 8,
      { event: 'automatic', delay: 0 }, { exMotorId: first.motorId });
    const { exDefinition: _definition, ...spec } = exToMotorSpec(twin, 8);
    delete loaded.meta.availableDelays;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: { ...loaded, spec } },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    const flights = vi.mocked(flyBuiltDesign).mock;
    const before = flights.calls.length;
    const launch = host.querySelector<HTMLButtonElement>('.vitals-launch')!;
    await waitFor(() => !launch.disabled, 'Launch with the legacy motor');
    await act(async () => { launch.click(); });
    await waitFor(() => flights.calls.length > before, 'the legacy motor flight');
    await act(async () => {
      const flown = await flights.results.at(-1)!.value;
      expect(flown.flight.delayResolution.mounts).toContainEqual(expect.objectContaining({ mountId: mount, flownDelay: 8 }));
    });
    await saveAs(host, 'Save .ork');
    const saved = importOrk(lastSaveXml());
    expect(Object.values(saved.motors)[0]?.delay).toBe(8);
    expect(saved.embeddedExMotors?.[0]?.delays).toBe('8');
    await waitFor(() => host.textContent?.includes('the shared library ID did not identify one variant') === true,
      'the shared EX ID receipt');
  });

  it('saves an EX motor whose stored definition names a non-text maker', async () => {
    const ex: ExMotor = { motorId: 'ex:stored', designation: 'C6', realManufacturer: 'Stored Test',
      diameter: 18, length: 70, totalWeightG: 24, propWeightG: 10, delays: '5',
      samples: [{ time: 0, thrust: 0 }, { time: 0.1, thrust: 12 }, { time: 0.5, thrust: 6 }, { time: 1.2, thrust: 0 }],
      source: 'eng', addedAt: 1 };
    localStorage.setItem('online-openrocket.ex-motors.v1', JSON.stringify([ex]));
    const tree = defaultTree(), mount = motorMounts(tree)[0]!.id!;
    const loaded = mountMotorFromDb(exToDbEntry(ex), exToMotorSpec(ex, 5), 5,
      { event: 'automatic', delay: 0 }, { exMotorId: ex.motorId });
    (loaded.spec as { exDefinition?: unknown }).exDefinition = { ...ex, realManufacturer: 7 };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, mountMotors: { [mount]: loaded },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await settle(50);
    expect(host.textContent).toContain('Unreadable EX motor definitions were removed');
    await saveAs(host, 'Save .ork');
    await settle();
    expect(host.textContent).not.toContain('Save .ork failed');
    const xml = lastSaveXml();
    expect(importOrk(xml).embeddedExMotors).toEqual([ex]);
  });

  // The loader repairs an unreadable `launch` with a note (session.ts,
  // repairStoredLaunch); every tab then renders the repaired conditions.
  it.each([5, [], { ...DEFAULT_CONDITIONS, launchRodLengthM: '1' }, { ...DEFAULT_CONDITIONS, latitudeDeg: {} }].map(v => [v]))(
    'renders every tab with unreadable stored launch conditions %j', async launch => {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: defaultTree(), launch, appVersion: APP_VERSION, savedAt: Date.now() }));
      const host = await mountApp();
      expect(host.textContent).toContain('Unreadable launch conditions were reset to their defaults.');
      for (const tab of ['Motors & Configuration', 'Results', 'Design'] as const) await openTab(host, tab);
      expect(host.textContent).not.toMatch(/NaN|undefined/);
    });

  // The writer stamps Date.now(); anything else reads as an unknown save time.
  it.each(['yesterday', null, {}, 1e20, -1].map(v => [v]))('restores with an unreadable stored save time %j', async savedAt => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: defaultTree(), launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt }));
    const host = await mountApp();
    expect(host.textContent).toContain('Restored your previous session (“My Rocket”).');
    expect(host.textContent).not.toMatch(/Invalid Date|1970/);
  });

  it.each(['', '   '])('Dec21:BX-14 names a restored blank design Rocket (%j)', async name => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: { ...defaultTree(), name },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: 'unknown' }));
    const host = await mountApp();
    expect(host.textContent?.match(/Restored your previous session \(“[^”]*”\)\./)?.[0])
      .toBe('Restored your previous session (“Rocket”).');
  });

  // The note reads the sanitised tree's name, not the stored one (Gemini review, 28 Oct).
  it.each([{}, { toString: 0 }].map(v => [v]))('restores with an unreadable stored rocket name %j', async name => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: { ...defaultTree(), name }, launch: DEFAULT_CONDITIONS,
      appVersion: APP_VERSION, savedAt: 'unknown' }));
    const host = await mountApp();
    expect(host.textContent).toMatch(/Restored your previous session \(“[^”]+”\)\./);
    expect(host.textContent).not.toContain('[object Object]');
  });

  it('keeps hostile restored names inside the session note', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: { ...defaultTree(), name: 'Eric\'s 👨‍🚀\n\u200b”' },
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: 'unknown' }));
    const host = await mountApp();
    expect(host.textContent).toContain('Restored your previous session (“Eric\'s 👨‍🚀[U+200B][U+201D]”).');
  });

  it('names the save time of a stored session', async () => {
    const savedAt = Date.UTC(2026, 9, 27, 18, 30);
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: defaultTree(), launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt }));
    const host = await mountApp();
    expect(host.textContent).toContain(`Restored your previous session (“My Rocket”, saved ${new Date(savedAt).toLocaleString()}).`);
  });

  it('renders the configuration panel for an unnamed configuration with an unreadable unmatched list', async () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ tree: defaultTree(), mountMotors: {},
      // Not the active one: the layer migration rebuilds the active configuration's list.
      savedConfigs: [{ id: 'a', name: 'Active', isDefault: true, motors: {} },
        { id: 'cfg', name: null, isDefault: false, motors: {}, unmatched: 5 }], activeConfigId: 'a', emptyConfigVersion: 1,
      launch: DEFAULT_CONDITIONS, appVersion: APP_VERSION, savedAt: Date.now() }));
    const host = await mountApp();
    await settle(50);
    await openTab(host, 'Motors & Configuration');
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Flight configuration"]');
    expect(select).not.toBeNull();
    expect([...select!.options].map(o => o.textContent)).toContain('No motors');
    expect(host.textContent).toContain('Unreadable lists of unmatched motors were rebuilt');
  });
});
