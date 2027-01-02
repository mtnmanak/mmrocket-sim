// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './App.js';
import { AERO_NAME, PrefsProvider, usePrefs } from './prefs/PrefsContext.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OrkRocket, type ComponentNode } from '@online-openrocket/engine';
import { probeFlight } from './services/autoDelay.testSupport.js';
import type { DelayResolution } from './services/autoDelaySolver.js';
import { defaultTree, engineTree, findNode, findParent, motorMounts, removeNode, updateNode } from './tree/treeModel.js';
import type { SessionState } from './services/session.js';
import * as sessionService from './services/session.js';
import * as fileSaving from './services/saveFile.js';
import { exportOrk, importOrk } from './services/orkFile.js';
import { padMassSetKey } from './services/configSync.js';
import { designFingerprint, type DesignSnapshot } from './services/dirtyState.js';
import { DEFAULT_CONDITIONS } from './components/LaunchPanel.js';
import { APP_VERSION } from './version.js';
import { sanitizeTree } from './tree/sanitize.js';
import { motorLengthLimit } from './tree/motorLength.js';
import { MOTOR_DB, filterMotors } from './services/motorDb.js';
import { labelMotor } from './services/motorLabels.testSupport.js';
import { mountMotorFromDb } from './services/motorMatch.js';
import { importedSummaryRuns } from './services/orkFlightData.js';
import * as summaryImports from './services/orkFlightData.js';
import * as warningImports from './services/storedRunIdentity.js';
import { addRuns, loadRuns } from './services/simStore.js';
import * as runStorage from './services/simStore.js';
import { savedConfigLabel } from './model/design.js';
import { IMPERIAL_UNITS, INITIAL_UNITS, METRIC_UNITS, uiToSi } from './prefs/units.js';
import { flightNotes } from './services/flightNotes.js';
import { resolveFlightState } from './services/flightState.js';
import * as flightRunner from './services/flightRunner.js';
import { warningAcksOf, type AckKey } from './services/warningAck.js';
import { warningAckOf } from './services/simWarnings.js';
import * as treeHistory from './hooks/useTreeHistory.js';
import { exportCdx1 } from './services/rasaeroFile.js';
import { exportRkt } from './services/rocksimFile.js';
import { decodeShareFragment, encodeShareFragment } from './services/shareLink.js';
import { applyCatalogueCurveChoice, type RepairedMotorSpec } from './services/thrustcurve.js';
import { CURVE_IMPULSE_POLICY, HELD_TOTALS } from './services/curveImpulsePolicy.mjs';

const curveChoice = (host: HTMLElement) => [...host.querySelectorAll('label')]
  .find(label => label.textContent?.trim() === 'Fly the file as it is')?.querySelector('input');

const curveFixture = (fileNs: number, row = { ...labelMotor('C6', 'Estes', 'curve-choice-fixture'), diameter: 18 }) =>
  mountMotorFromDb(row, { designation: row.designation, diameter: row.diameter / 1000, length: row.length / 1000,
    cgX: row.length / 2000, ejectionDelay: 5, times: [0, 1, 2], thrusts: [0, fileNs, 0],
    masses: [0.025, 0.024, 0.015] }, 5, { event: 'automatic', delay: 0 });

const heldRow = () => MOTOR_DB.find(row => row.designation === 'E6' && HELD_TOTALS[row.motorId])!;
const heldTree = () => {
  const tree = defaultTree();
  return updateNode(tree, motorMounts(tree)[0]!.id!, { outerRadius: 0.015, thickness: 0.001 });
};

it.each(['scaled', 'held', 'inactive', 'unsaved'] as const)('restores the saved status after migrating a %s motor', async variant => {
  const tree = { ...(variant === 'held' ? heldTree() : defaultTree()), name: 'Legacy curve' };
  const id = motorMounts(tree)[0]!.id!;
  const motor = variant === 'held' ? curveFixture(37, heldRow()) : curveFixture(93);
  const spec: RepairedMotorSpec = { ...motor.spec, catalogueImpulseNs: variant === 'held' ? 40 : 100,
    ...(variant === 'held' ? { curveRepairs: ['The thrust curve flown for E6 integrates to 37 N·s, -7.5 % against the 40 N·s it is certified for.'] } : {}) };
  const withMotor = { [id]: { ...motor, spec } };
  const inactive = variant === 'inactive';
  const snapshot: DesignSnapshot = { tree, launch: DEFAULT_CONDITIONS, measured: { massKg: null, cgM: null },
    mountMotors: inactive ? {} : withMotor, activeConfigId: null, detachedOverrides: {},
    savedConfigs: inactive ? [{ id: 'inactive', name: 'Loaded', isDefault: true, motors: withMotor }] : [] };
  const mark = designFingerprint(snapshot);
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...snapshot, configLayers: 1, fileMotorProvenanceVersion: 1,
    appVersion: APP_VERSION, designFile: { name: 'Legacy curve.rkt', via: 'saved', format: 'rkt' },
    savedMark: variant === 'unsaved' ? 'last-save-before-an-edit' : mark,
    lossySaved: { mark: variant === 'unsaved' ? 'stale' : mark, flights: 0, format: 'rkt', lossCount: 1 },
  }, (_key, value: unknown) => value === Infinity ? 'Infinity' : value));
  const host = await mountApp();
  await waitFor(() => storedSession()?.curveImpulsePolicyVersion === CURVE_IMPULSE_POLICY, 'migrated autosave');
  const saved = storedSession()!;
  const migrated = (inactive ? saved.savedConfigs?.[0]?.motors[id]?.spec : saved.mountMotors?.[id]?.spec) as RepairedMotorSpec;
  if (variant === 'held') {
    expect(migrated.thrusts).toEqual(spec.thrusts);
    expect(migrated.curveRepairs?.join(' ')).toContain("The sources disagree on this motor's total impulse");
  } else {
    expect(migrated.curveScale?.listedNs).toBe(100);
  }
  expect(document.title.startsWith('*')).toBe(variant === 'unsaved');
  if (variant === 'unsaved') expect(saved.lossySaved).toBeUndefined();
  else {
    expect(saved.lossySaved).toMatchObject({ mark: saved.savedMark, flights: 0, format: 'rkt', lossCount: 1 });
    expect(host.textContent).toContain('Saved as .rkt');
  }
}, 30_000);

it('shows a small held impulse difference on the motor card without offering a choice', async () => {
  const tree = heldTree();
  const id = motorMounts(tree)[0]!.id!;
  const row = heldRow();
  const motor = curveFixture(38.8, row);
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, mountMotors: { [id]: motor } },
    (_key, value: unknown) => value === Infinity ? 'Infinity' : value));
  const host = await mountApp();
  await act(async () => { button(host, 'Motors & Configuration').click(); });
  expect(host.querySelector('.mount-card')?.textContent).toContain(
    'Thrust curve flown as filed (38.8 N·s): the sources disagree on the listed 40 N·s.',
  );
  expect(curveChoice(host)).toBeUndefined();
  expect(host.querySelector('.notice-bar')?.textContent).not.toContain('expect apogee to read');
}, 30_000);

it.each(['keep', 'unload', 'replace'] as const)('undoes the curve choice after the active configuration is deleted (%s)', async action => {
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const motor = curveFixture(93);
  const spec = applyCatalogueCurveChoice(motor.spec, motor.meta.motorId!, 100);
  const motors = { [id]: { ...motor, spec } };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, configLayers: 1,
    mountMotors: motors, activeConfigId: 'old', savedConfigs: [{ id: 'old', name: 'Test owner', isDefault: true, motors }] }));
  const host = await mountApp();
  await act(async () => { button(host, 'Motors & Configuration').click(); });
  await act(async () => { curveChoice(host)!.click(); });
  const clickLabel = async (start: string) => {
    const control = host.querySelector<HTMLButtonElement>(`button[aria-label^="${start}"]`);
    expect(control).not.toBeNull();
    await act(async () => { control!.click(); });
  };
  await clickLabel('Delete Test owner');
  await clickLabel('Confirm delete Test owner');
  expect(curveChoice(host)?.checked).toBe(true);
  if (action === 'unload') await clickLabel(`Remove ${motor.label} from`);
  if (action === 'replace') {
    await act(async () => { button(host, 'Browse motors').click(); });
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    await type(input(dialog, 'Search motor designation'), 'B6');
    const row = () => [...dialog.querySelectorAll<HTMLTableRowElement>('tbody tr')]
      .find(tr => tr.cells[1]?.textContent === 'Estes' && tr.cells[0]?.textContent?.trim() === 'B6');
    await waitFor(() => !!row(), 'catalogue B6');
    await act(async () => { row()!.click(); });
    await act(async () => { button(dialog, 'Load motor').click(); });
    await waitFor(() => storedSession()?.mountMotors?.[id]?.spec.designation === 'B6', 'replacement motor');
  }
  await act(async () => { button(host, 'Undo').click(); });
  if (action === 'unload') expect(curveChoice(host)).toBeUndefined();
  else if (action === 'replace') {
    expect(host.querySelector('.mount-card')?.textContent).toContain('B6');
    expect(curveChoice(host)?.checked).not.toBe(true);
    // Redo would tick the box on whatever motor stands there now.
    const loaded = storedSession()?.mountMotors?.[id]?.spec as RepairedMotorSpec;
    await act(async () => { button(host, 'Redo').click(); });
    expect(curveChoice(host)?.checked).not.toBe(true);
    await waitFor(() => storedSession()?.mountMotors?.[id]?.spec.designation === 'B6', 'autosave after Redo');
    expect(storedSession()?.mountMotors?.[id]?.spec).toEqual(loaded);
  } else {
    expect(curveChoice(host)?.checked).toBe(false);
    await act(async () => { button(host, 'Redo').click(); });
    expect(curveChoice(host)?.checked).toBe(true);
  }
}, 30_000);

it('undoes, redoes and restores the loaded motor’s choice to fly as filed', async () => {
  const tree = defaultTree();
  const id = motorMounts(tree)[0]!.id!;
  const row = labelMotor('C6', 'Estes', 'curve-choice-fixture');
  const file = { designation: row.designation, diameter: 0.018, length: 0.07, cgX: 0.035, ejectionDelay: 5,
    times: [0, 0.1, 1], thrusts: [0, 18.6, 0], masses: [0.025, 0.024, 0.015] };
  const scaled = applyCatalogueCurveChoice(file, row.motorId, 10);
  const motor = mountMotorFromDb(row, scaled, 5, { event: 'automatic', delay: 0 });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, mountMotors: { [id]: motor } }));
  let host = await mountApp();
  const openMotors = async () => { await act(async () => { button(host, 'Motors & Configuration').click(); }); };
  const choice = () => [...host.querySelectorAll('label')].find(label => label.textContent?.includes('Fly the file as it is'))
    ?.querySelector<HTMLInputElement>('input');
  const spec = () => storedSession()?.mountMotors?.[id]?.spec as RepairedMotorSpec;
  await openMotors();
  expect(choice()?.checked).toBe(false);
  expect(host.querySelector('.mount-card')?.textContent).toContain('Thrust curve scaled to the listed 10 N·s');
  await act(async () => { choice()!.click(); });
  await waitFor(() => spec()?.curveAsFiled === true, 'as-filed autosave');
  expect(host.querySelector('.mount-card')?.textContent).toContain('Thrust curve flown as filed (9.3 N·s). The motor is listed with 10 N·s.');
  expect(spec().thrusts).toEqual(file.thrusts);
  await act(async () => { button(host, 'Undo').click(); });
  expect(choice()?.checked).toBe(false);
  await waitFor(() => !!spec()?.curveScale, 'scaled autosave after Undo');
  expect(spec().thrusts).toEqual(scaled.thrusts);
  await act(async () => { button(host, 'Redo').click(); });
  expect(choice()?.checked).toBe(true);
  await unmountAll();
  host = await mountApp();
  await openMotors();
  expect(choice()?.checked).toBe(true);
  expect(spec().thrusts).toEqual(file.thrusts);
}, 30_000);

it('legacy position notice stays through Save and dismissal survives autosave reload', async () => {
  const tree = { name: 'Position review', components: [{ type: 'stage', id: 's', children: [
    { type: 'bodytube', id: 'body', length: 1, outerRadius: 0.03, children: [
      { type: 'podset', id: 'pod', name: 'Side pod', position: { method: 'top', offset: 0 }, children: [
        { type: 'nosecone', id: 'nose', length: 0.1, aftRadius: 0.01 },
        { type: 'bodytube', id: 'tube', name: 'Pod tube', length: 0.2, outerRadius: 0.01, children: [
          { type: 'masscomponent', id: 'weight', name: 'Pod weight', length: 0.02,
            position: { method: 'top', offset: 0.06 } },
        ] },
      ] },
    ] },
  ] }] };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS,
    appVersion: APP_VERSION, savedAt: Date.now() }));
  const made = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
  const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    let host = await mountApp();
    const candidates = () => [...host.querySelectorAll('.notice-list li')]
      .filter(li => li.textContent?.includes('Possible pre-v0.138'));
    expect(candidates()).toHaveLength(1);
    expect(candidates()[0]!.textContent).toContain('Pod weight');
    expect(candidates()[0]!.textContent).not.toContain('Pod tube');
    await act(async () => { button(host, 'Save As / Export').click(); });
    await act(async () => { button(host, 'Save .ork — OpenRocket design').click(); });
    await settle(50);
    expect(candidates()).toHaveLength(1);
    await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed position review');
    await act(async () => { candidates()[0]!.querySelector<HTMLButtonElement>('button')!.click(); });
    expect(candidates()).toHaveLength(0);
    await act(async () => { button(host, 'Undo').click(); });
    expect(candidates()).toHaveLength(0);
    await unmountAll();
    host = await mountApp();
    expect(host.querySelector('.notice-bar')?.textContent ?? '').not.toContain('Possible pre-v0.138');
  } finally { made.mockRestore(); revoked.mockRestore(); }
}, 30000);

it('keeps a motor-fit acknowledgement per mount through Undo and reload, and opens files clean', async () => {
  await mountApp();
  await waitFor(starterStored, 'starter motor');
  const previous = storedSession()!;
  await unmountAll();
  const mount = motorMounts(previous.tree)[0]!;
  const motor = previous.mountMotors![mount.id!]!;
  const body = findParent(previous.tree, mount.id!);
  if (!body || body === 'stage') throw new Error('Starter mount has no body tube');
  const twin = { ...mount, id: 'second-mount', name: 'Second mount', maxMotorLength: 0.03 };
  const tree = updateNode(previous.tree, body.id!, { children: (body.children ?? []).map(part => part.id === mount.id
    ? { ...part, name: 'First mount', maxMotorLength: 0.03 } : part).concat(twin) });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...previous, tree, savedAt: Date.now(),
    mountMotors: { [mount.id!]: motor, [twin.id]: motor } }));
  let host = await mountApp();
  const fitButtons = () => [...host.querySelectorAll<HTMLButtonElement>('#design-notes button')]
    .filter(b => b.getAttribute('aria-label')?.startsWith('Acknowledge:') && !b.closest('details:not([open])'));
  await waitFor(() => fitButtons().length === 2, 'both motor-fit warnings');
  expect(fitButtons()[1]!.getAttribute('aria-label')).toContain('Second mount');
  const made = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:warning-ack');
  const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  onTestFinished(() => { made.mockRestore(); revoked.mockRestore(); });
  await act(async () => button(host, 'Save As / Export').click());
  await act(async () => button(host, 'Save .ork').click());
  await settle(50);
  await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Renamed design');
  await act(async () => fitButtons().find(b => b.getAttribute('aria-label')?.includes('First mount'))!.click());
  expect(fitButtons()).toHaveLength(1);
  expect(fitButtons()[0]!.getAttribute('aria-label')).toContain('Second mount');
  await act(async () => button(host, 'Undo').click());
  expect(fitButtons()).toHaveLength(1);
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(false);
  await act(async () => host.querySelector<HTMLElement>('#design-notes summary')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('#design-notes [aria-label^="Un-acknowledge:"]')!.click());
  await act(async () => button(host, 'Redo').click());
  expect(fitButtons()).toHaveLength(2);
  await act(async () => fitButtons().find(b => b.getAttribute('aria-label')?.includes('First mount'))!.click());
  await unmountAll();
  host = await mountApp();
  await waitFor(() => fitButtons().length === 1 && !!host.querySelector('#design-notes summary'), 'restored fold');
  const autosavedTree = storedSession()!.tree;
  expect(warningAcksOf(autosavedTree)[0]?.subject).toEqual([['id', mount.id]]);
  const fileInput = { name: 'Warning acknowledgement export', tree: autosavedTree, launch: DEFAULT_CONDITIONS };
  const ork = exportOrk(fileInput);
  const cdxInput = { ...fileInput, launchMassKg: 0.08, launchCgM: 0.2 };
  const cdx = exportCdx1(cdxInput);
  const rkt = exportRkt(fileInput);
  const link = await decodeShareFragment(await encodeShareFragment(ork));
  for (const output of [ork, cdx, rkt, link]) expect(output).not.toMatch(/warningAcks|MOTOR_TOO_LONG/);
  const picker = input(host, 'Open a design file');
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([ork], 'warning-ack.ork')] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  const discard = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Open without saving'));
  if (discard) await act(async () => discard.click());
  await waitFor(() => storedSession()?.tree.name === fileInput.name, 'opened design autosave');
  expect(warningAcksOf(storedSession()!.tree)).toEqual([]);
  expect(storedSession()!.warningAckDesignId).not.toBe(previous.warningAckDesignId);
}, 30_000);

it('keeps saved notes from another design visible despite matching component and launch subjects', async () => {
  let host = await mountLandingDesign();
  const base = await flyAndSave(host);
  await unmountAll();
  const session = storedSession()!;
  const landing: AckKey = { type: 'landing-rate', subject: [['id', 'c7']], value: 7.3 };
  const wind: AckKey = { type: 'ground-wind', subject: [['name', 'Launch']], value: 8 };
  const comments = 'Landing under Main at 24 ft/s. | High ground wind at launch.';
  const warningAckDesignId = session.warningAckDesignId;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...session, tree: { ...session.tree, warningAcks: [landing, wind] } }));
  const sameNotes: typeof base = { ...base, comments, simWarnings: undefined, simWarningAcks: undefined,
    commentLevels: ['warning', 'caution'], commentTypes: ['landing-rate', 'ground-wind'], commentAcks: [landing, wind] };
  addRuns([
    { ...sameNotes, id: 'local', rocket: 'Open design' },
    { ...sameNotes, id: 'foreign', rocket: 'Foreign design', warningAckDesignId: 'design-a' },
    { ...sameNotes, id: 'legacy', rocket: 'Legacy design', warningAckDesignId: undefined },
    // Another tab restored the same document and flew a different canopy at c7.
    { ...sameNotes, id: 'other-tab', rocket: 'Other tab', designKey: 'other-tab-design-key' },
    { ...sameNotes, id: 'batch', rocket: 'Batch run', batch: true },
    { ...sameNotes, id: 'imported', rocket: 'Imported summary', importedSummary: true },
  ]);
  host = await mountApp();
  await act(async () => button(host, 'Results').click());
  await openSavedRuns(host);
  const open = async (name: string) => {
    const row = [...host.querySelectorAll<HTMLTableRowElement>('tr.motor-row')]
      .find(row => row.querySelector(`[aria-label^="Delete run ${name}"]`))!;
    await act(async () => row.click());
  };
  const alert = () => host.querySelector('.sr-only[aria-live="assertive"][role="alert"]')?.textContent;
  const notes = () => [...host.querySelectorAll('.flight-notes')].map(note => note.textContent).join(' ');
  const designAction = async (action: string) => {
    await act(async () => button(host, 'Design').click());
    await act(async () => button(host, action).click());
    if (action === 'New' && host.textContent?.includes('Start a new design?')) {
      await act(async () => button(host, 'Discard').click());
    }
    window.dispatchEvent(new Event('pagehide'));
    await act(async () => button(host, 'Results').click());
    await openSavedRuns(host);
  };
  await open('Open design');
  expect(host.querySelectorAll('.flight-notes summary'), host.querySelector('.simdet-when')?.textContent ?? '').toHaveLength(2);
  expect(alert()).toBe('');
  for (const name of ['Foreign design', 'Legacy design', 'Other tab', 'Batch run', 'Imported summary']) {
    await open(name);
    expect(notes()).toContain('Landing under Main at 24 ft/s.');
    expect(notes()).toContain('High ground wind at launch.');
    expect(host.querySelectorAll('.flight-notes summary, .flight-notes button[data-ack-index]')).toHaveLength(0);
    expect(alert()).toBe('');
  }
  await designAction('New');
  const newId = storedSession()?.warningAckDesignId;
  expect(newId).toEqual(expect.any(String));
  expect(newId).not.toBe(warningAckDesignId);
  await open('Open design');
  expect(host.querySelectorAll('.flight-notes summary, .flight-notes button[data-ack-index]')).toHaveLength(0);
  await designAction('Undo');
  expect(storedSession()?.warningAckDesignId).toBe(warningAckDesignId);
  expect(warningAcksOf(storedSession()!.tree)).toEqual([landing, wind]);
  await open('Open design');
  expect(host.querySelector('.simdet-when')?.textContent).toContain('the motor changed');
  expect(host.querySelectorAll('.flight-notes summary, .flight-notes button[data-ack-index]')).toHaveLength(0);
  await designAction('Redo');
  expect(storedSession()?.warningAckDesignId).toBe(newId);
  await open('Open design');
  expect(host.querySelectorAll('.flight-notes summary, .flight-notes button[data-ack-index]')).toHaveLength(0);
}, 30_000);

async function mountLandingDesign(Page = App) {
  await mountApp();
  await waitFor(starterStored, 'starter motor');
  await unmountAll();
  const session = storedSession()!;
  const chute = session.tree.components[0]!.children!.flatMap(node => [node, ...(node.children ?? [])])
    .find(node => node.type === 'parachute')!;
  const tree = updateNode(session.tree, chute.id!, { id: 'c7', name: 'Canopy A', diameter: 0.13 });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...session, tree }));
  return mountApp(Page);
}

async function flyAndSave(host: HTMLElement) {
  const count = loadRuns().length;
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Launch')!.click());
  await waitFor(() => loadRuns().length === count + 1, 'saved flight');
  return loadRuns()[0]!;
}

it('compares the inspected flight with its own history and shares mutes across Results, Fly and Design', async () => {
  let host = await mountLandingDesign();
  const base = await flyAndSave(host);
  await unmountAll();
  const session = storedSession()!;
  const mount = motorMounts(session.tree)[0]!;
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    ...session, tree: updateNode(session.tree, mount.id!, { maxMotorLength: 0.03 }),
  }));
  const caution = { key: 'MOTOR_TOO_LONG', message: 'Fixture motor fit' };
  const fresh = { key: 'MOTOR_TOO_WIDE', message: 'Fixture motor width' };
  const danger = { key: 'NO_RECOVERY_DEVICE', message: 'Fixture danger' };
  const prior = { ...base, comments: '', commentLevels: [], commentAcks: [], simWarningAcks: undefined, when: 100 };
  const shown = { ...prior, id: 'inspected-notes', rocket: 'Inspected notes', when: 300, simWarnings: [danger, caution, fresh] };
  addRuns([
    { ...prior, id: 'prior-notes', rocket: 'Prior notes', simWarnings: [caution] },
    { ...prior, id: 'foreign-notes', rocket: 'Foreign notes', when: 200, warningAckDesignId: 'foreign-design', simWarnings: [fresh] },
    shown,
    { ...shown, id: 'newer-notes', rocket: 'Newer notes', when: 400 },
    { ...shown, id: 'imported-notes', rocket: 'Imported notes', when: 500, importedSummary: true, simWarnings: [caution],
      comments: 'Imported flight summary', commentLevels: ['info'], commentTypes: ['imported-summary'] },
  ]);
  host = await mountApp();
  const tab = (name: string) => act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>('.workspace-tabs button')].find(b => b.textContent?.trim() === name)!.click();
  });
  const noteButton = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('.notes-controls button')]
    .find(b => b.textContent === name)!;
  const open = async (name: string) => {
    await openSavedRuns(host);
    const row = host.querySelector(`[aria-label^="Delete run ${name}"]`)!.closest('tr')!;
    await act(async () => row.click());
  };
  const fold = (scope: string) => host.querySelector(`${scope} .message-caution summary`)?.textContent;
  await tab('Results');
  await open('Inspected notes');
  await act(async () => noteButton('Compact').click());
  expect(fold('.panel')).toBe('1 unchanged — Show');
  expect(host.querySelector('.flight-notes.message-caution > p')?.textContent).toContain('Fixture motor width');
  await tab('Fly');
  expect(fold('.fly-col')).toBe('1 unchanged — Show');
  expect(host.querySelector('.fly-col .message-caution > p')?.textContent).toContain('Fixture motor width');
  await tab('Results');
  await act(async () => host.querySelector<HTMLElement>('.flight-notes.message-caution summary')!.click());
  await act(async () => noteButton('Mute note types…').click());
  expect(fold('.panel')).toBe('1 unchanged — Hide');
  await open('Foreign notes');
  expect(fold('.panel')).toBe('1 caution — Show');
  expect(host.querySelector('.notes-mute-panel')).toBeNull();
  await open('Imported notes');
  const importedFolds = () => [...host.querySelectorAll('.flight-notes summary')].map(line => line.textContent);
  expect(importedFolds()).toEqual(['1 caution — Show', '1 note — Show']);
  expect(noteButton('Mute note types…')).toBeUndefined();
  expect(host.querySelector('.flight-notes [data-ack-index]')).toBeNull();
  await open('Inspected notes');
  await act(async () => noteButton('Mute note types…').click());
  await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Mute Motor length"]')!.click());
  expect(fold('.panel')).toBe('1 muted — Show');
  await open('Imported notes');
  expect(importedFolds()).toEqual(['1 caution — Show', '1 note — Show']);
  await open('Inspected notes');
  await tab('Fly');
  expect(fold('.fly-col')).toBe('1 muted — Show');
  await act(async () => noteButton('Summary').click());
  expect(fold('.fly-col')).toBe('1 caution, 1 muted — Show');
  await tab('Design');
  expect(host.querySelector('#design-notes button[aria-pressed="true"]')?.textContent).toBe('Summary');
  await waitFor(() => host.querySelector('#design-notes .notes-settled summary')?.textContent === '1 muted caution — Show', 'Design motor fit mute');
  expect(fold('#design-notes')).toBeUndefined();
  await tab('Results');
  const summary = host.querySelector<HTMLElement>('.flight-notes.message-caution summary')!;
  await act(async () => summary.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Unmute this type: Motor length"]')!.click());
  expect(fold('.panel')).toBe('2 cautions — Hide');
  await act(async () => noteButton('Mute note types…').click());
  await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Mute Motor length"]')!.click());
  await act(async () => button(host, 'Preferences').click());
  await waitFor(() => !!document.querySelector('[aria-label="Unmute Motor length"]'), 'Preferences mute');
  expect(document.body.textContent).toContain('Muted note types (1)');
  const unmute = document.querySelector<HTMLButtonElement>('[aria-label="Unmute Motor length"]')!;
  unmute.focus();
  await act(async () => unmute.click());
  expect(document.activeElement?.textContent).toBe('Muted note types (0)');
  expect(fold('.panel')).toBe('2 cautions — Hide');
}, 30_000);

it('acknowledges a flight in one undo-neutral tree write and autosaves the strongest evidence', async () => {
  const recordWrite = vi.fn<treeHistory.TreeHistory['writeTree']>();
  const tracked = new WeakMap<treeHistory.TreeHistory['writeTree'], treeHistory.TreeHistory['writeTree']>();
  const useHistory = treeHistory.useTreeHistory;
  const historySpy = vi.spyOn(treeHistory, 'useTreeHistory').mockImplementation(function useTrackedHistory(initial, options) {
    const history = useHistory(initial, options);
    let write = tracked.get(history.writeTree);
    if (!write) {
      write = next => { recordWrite(next); history.writeTree(next); };
      tracked.set(history.writeTree, write);
    }
    return { ...history, writeTree: write };
  });
  onTestFinished(() => historySpy.mockRestore());
  let host = await mountLandingDesign();
  const base = await flyAndSave(host);
  await unmountAll();
  const motorWarning = { key: 'MOTOR_TOO_LONG', message: 'Motor fit fixture',
    priority: 'NORMAL' as const, sources: [{ name: 'Motor mount' }], motorFit: { actualM: 0.07, limitM: 0.03 } };
  const fit = warningAckOf(motorWarning)!;
  const strongest: AckKey = { type: 'landing-rate', subject: [['id', 'c7']], value: 8, tier: 'danger' };
  const weakerDanger: AckKey = { ...strongest, value: 7 };
  const weakerTier: AckKey = { ...strongest, value: 8.1, tier: 'caution' };
  const wind: AckKey = { type: 'ground-wind', subject: [['name', 'Launch']] };
  addRuns([{ ...base, id: 'bulk-ack', rocket: 'Bulk acknowledgement', when: Date.now() + 10_000,
    simWarnings: [motorWarning], simWarningAcks: [fit],
    comments: 'Strongest landing evidence | Weaker danger | Caution evidence | Ground wind',
    commentLevels: ['warning', 'warning', 'caution', 'caution'],
    commentTypes: ['landing-rate', 'landing-rate', 'landing-rate', 'ground-wind'],
    commentAcks: [strongest, weakerDanger, weakerTier, wind],
  }]);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({
    tourOff: true, noteMode: 'summary', mutedNotes: [{ type: 'ground-wind', tier: 'caution' }],
  }));
  host = await mountApp();
  await act(async () => button(host, 'Results').click());
  await openSavedRuns(host);
  await act(async () => host.querySelector('[aria-label^="Delete run Bulk acknowledgement"]')!.closest('tr')!.click());
  expect(host.querySelector('.notes-header')?.textContent).toContain('Acknowledge all (4)');
  const all = button(host, 'Acknowledge all (4)');
  expect(all).toBeDefined();
  all.focus();
  recordWrite.mockClear();
  await act(async () => all.click());
  expect(recordWrite).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(host.querySelector('.notes-header'));
  expect(host.querySelector('.flight-notes.message-danger')).toBeNull();
  expect(host.querySelector('.flight-notes.notes-settled summary')?.textContent).toBe('2 acknowledged dangers — Show');
  await waitFor(() => warningAcksOf(storedSession()!.tree).length === 2, 'bulk acknowledgement autosave');
  expect(warningAcksOf(storedSession()!.tree)).toEqual([fit, strongest]);
  expect(storedSession()!.warningAckReservedNodeId).toBe('c7');
  await act(async () => button(host, 'Design').click());
  expect(host.querySelector<HTMLButtonElement>('[data-history-button="undo"]')?.disabled).toBe(true);
  await unmountAll();
  host = await mountApp();
  await act(async () => button(host, 'Results').click());
  await openSavedRuns(host);
  await act(async () => host.querySelector('[aria-label^="Delete run Bulk acknowledgement"]')!.closest('tr')!.click());
  expect(host.querySelector('.flight-notes.message-danger')).toBeNull();
  expect(host.querySelector('.flight-notes.notes-settled summary')?.textContent).toBe('2 acknowledged dangers — Show');
}, 30_000);

const flightAckButtons = '.flight-notes button[data-ack-index]';
const flightFolds = '.flight-notes summary';
const landingAckButton = (host: HTMLElement, name: string) => host.querySelector<HTMLButtonElement>(
  `${flightAckButtons}[aria-label^="Acknowledge: Landing under ${name}"]`,
);

async function selectComponent(host: HTMLElement, name: string) {
  const label = [...host.querySelectorAll<HTMLElement>('.tree-label')].find(label => label.textContent === name)!;
  await act(async () => label.closest<HTMLElement>('[role="treeitem"]')!.click());
}

async function scaleSelectedCanopy(host: HTMLElement, scale: number) {
  const field = host.querySelector<HTMLInputElement>('input[id$="-diameter"]')!;
  await act(async () => field.focus());
  await type(field, String(Number(field.value) * scale));
  await act(async () => field.blur());
}

it('keeps the deleted canopy’s saved note in full after reload and addition of a replacement', async () => {
  let host = await mountLandingDesign();
  const original = await flyAndSave(host);
  expect(original.commentAcks ?? [], JSON.stringify({ comments: original.comments, deployments: original.deployments,
    landingRate: original.landingRate, warnings: original.simWarnings })).toContainEqual(
    expect.objectContaining({ type: 'landing-rate', subject: [['id', 'c7']] }),
  );
  expect(landingAckButton(host, 'Canopy A')).toBeTruthy();
  await act(async () => button(host, 'Design').click());
  await selectComponent(host, 'Canopy A');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Delete Canopy A"]')!.click());
  await unmountAll();
  const deleted = storedSession()!;
  expect(findNode(deleted.tree, 'c7')).toBeNull();
  expect(warningAcksOf(deleted.tree)).toEqual([]);
  host = await mountApp();
  const body = deleted.tree.components[0]!.children!.find(node => node.type === 'bodytube')!;
  await selectComponent(host, body.name!);
  await act(async () => button(host, `Add to ${body.name}`).click());
  await act(async () => button(host.querySelector<HTMLElement>('.add-menu')!, 'Parachute').click());
  await type(input(host, 'Component name'), 'Canopy B');
  await scaleSelectedCanopy(host, 0.46);
  await unmountAll();
  const replaced = storedSession()!;
  const canopy = findNode(replaced.tree, body.id!)!.children!.find(node => node.name === 'Canopy B')!;
  // A real page reload resets the allocator, whereas remounting App here does not.
  const treeWithReusedId = updateNode(replaced.tree, canopy.id!, { id: 'c7' });
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...replaced, tree: treeWithReusedId }));
  host = await mountApp();
  await act(async () => button(host, 'Results').click());
  await openSavedRuns(host);
  await act(async () => host.querySelector<HTMLElement>('tr.motor-row')!.click());
  expect(host.querySelector('.flight-notes.message-danger')?.textContent).toContain('Landing under Canopy A');
  expect(host.querySelectorAll(`${flightAckButtons}, ${flightFolds}`)).toHaveLength(0);
  const replacement = await flyAndSave(host);
  const landingA = original.commentAcks?.find(key => key?.type === 'landing-rate');
  const landingB = replacement.commentAcks?.find(key => key?.type === 'landing-rate');
  expect(landingB?.subject).toEqual(landingA?.subject);
  expect(landingB?.value).toBeLessThan(landingA!.value!);
  expect(landingAckButton(host, 'Canopy B')).toBeTruthy();
  expect(host.querySelectorAll(flightFolds)).toHaveLength(0);
}, 30_000);

it('shows an acknowledged landing note in full after a design edit and folds it after flying again', async () => {
  const host = await mountLandingDesign();
  await flyAndSave(host);
  const alert = host.querySelector('.sr-only[aria-live="assertive"][role="alert"]')!;
  const announcement = alert.firstElementChild;
  await act(async () => landingAckButton(host, 'Canopy A')!.click());
  expect(host.querySelector(flightFolds)?.textContent).toContain('1 acknowledged');
  await act(async () => button(host, 'Design').click());
  await selectComponent(host, 'Canopy A');
  await scaleSelectedCanopy(host, 1.1);
  await act(async () => button(host, 'Results').click());
  await openSavedRuns(host);
  await act(async () => host.querySelector<HTMLElement>('tr.motor-row')!.click());
  expect(host.querySelector('.flight-notes.message-danger')?.textContent).toContain('Landing under Canopy A');
  expect(host.querySelectorAll(`${flightAckButtons}, ${flightFolds}`)).toHaveLength(0);
  expect(announcement).not.toBeNull();
  expect(alert.firstElementChild).toBe(announcement);
  await flyAndSave(host);
  expect(host.querySelector(flightFolds)?.textContent).toContain('1 acknowledged');
  await act(async () => host.querySelector<HTMLElement>(flightFolds)!.click());
  const unack = host.querySelector<HTMLButtonElement>(`${flightAckButtons}[aria-label^="Un-acknowledge: Landing under Canopy A"]`)!;
  await act(async () => unack.click());
  expect(landingAckButton(host, 'Canopy A')).toBeTruthy();
}, 30_000);

it('updates the assertive region once per Launch, including identical announcements', async () => {
  let editPrefs!: ReturnType<typeof usePrefs>['editPrefs'];
  function Page() {
    const { editPrefs: edit } = usePrefs();
    useEffect(() => { editPrefs = edit; }, [edit]);
    return <App />;
  }
  const host = await mountLandingDesign(Page);
  const region = host.querySelector('.sr-only[aria-live="assertive"][role="alert"]')!;
  expect(region.textContent).toBe('');
  const firstRun = await flyAndSave(host);
  const first = region.firstElementChild;
  const firstText = region.textContent;
  const landing = flightNotes(firstRun, INITIAL_UNITS).comments.find(note => note.type === 'landing-rate')!;
  expect(firstText).toContain(landing.text);
  const expectFirst = () => {
    expect(region.firstElementChild).toBe(first);
    expect(region.textContent).toBe(firstText);
  };

  await act(async () => landingAckButton(host, 'Canopy A')!.click());
  expectFirst();
  await act(async () => { editPrefs(prefs => ({ ...prefs, mutedNotes: [{ type: 'landing-rate', tier: 'danger' }] })); });
  expectFirst();
  await act(async () => { editPrefs(prefs => ({ ...prefs, noteMode: 'summary' })); });
  expectFirst();
  await act(async () => { editPrefs(prefs => ({ ...prefs, units: METRIC_UNITS })); });
  expectFirst();

  await flyAndSave(host);
  const second = region.firstElementChild;
  const secondText = region.textContent;
  expect(second).not.toBe(first);
  expect(secondText).toContain('1 acknowledged.');
  const imported = { ...firstRun, id: 'inspection', rocket: 'Imported inspection', importedSummary: true };
  addRuns([imported]);
  await flyAndSave(host);
  expect(region.textContent).toBe(secondText);
  expect(region.firstElementChild).not.toBe(second);
  const latest = region.firstElementChild;
  await openSavedRuns(host);
  const rows = [...host.querySelectorAll<HTMLTableRowElement>('tr.motor-row')];
  for (const run of [firstRun, imported]) {
    const row = rows.findLast(row => row.cells[0]?.textContent === run.rocket)!;
    expect(row.classList.contains('motor-row-picked')).toBe(false);
    await act(async () => row.click());
    expect(row.classList.contains('motor-row-picked')).toBe(true);
    expect(region.firstElementChild).toBe(latest);
    expect(region.textContent).toBe(secondText);
  }
}, 30_000);

it('counts a muted Danger in the assertive region as Results does', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ mutedNotes: [{ type: 'landing-rate', tier: 'danger' }] }));
  const host = await mountLandingDesign();
  await flyAndSave(host);
  expect(host.querySelector(flightFolds)?.textContent).toBe('1 muted danger — Show');
  expect(host.querySelector('.flight-notes.message-danger')).toBeNull();
  expect(host.querySelector('.sr-only[aria-live="assertive"][role="alert"]')!.textContent).toBe('No new dangers. 1 muted.');
}, 30_000);

it('does not say that a Danger is acknowledged when Results shows it after an aerodynamics change during the flight', async () => {
  let editPrefs!: ReturnType<typeof usePrefs>['editPrefs'];
  function Page() {
    const { editPrefs: edit } = usePrefs();
    useEffect(() => { editPrefs = edit; }, [edit]);
    return <App />;
  }
  const host = await mountLandingDesign(Page);
  const region = host.querySelector('.sr-only[aria-live="assertive"][role="alert"]')!;
  const landing = 'Landing under Canopy A';
  await flyAndSave(host);
  await act(async () => landingAckButton(host, 'Canopy A')!.click());
  await flyAndSave(host);
  expect(region.textContent).toBe('No new dangers. 1 acknowledged.');
  const count = loadRuns().length;
  await act(async () => {
    button(host, 'Launch').click();
    editPrefs(prefs => ({ ...prefs, rogersKbf: !prefs.rogersKbf }));
  });
  await waitFor(() => loadRuns().length === count + 1, 'flight across an aerodynamics change');
  expect(host.querySelector('.flight-notes.message-danger')?.textContent).toContain(landing);
  expect(host.querySelector(flightFolds)).toBeNull();
  expect(region.textContent).toBe('No new dangers. 1 unchanged danger.');
}, 30_000);

it('counts an acknowledged Danger as Results does when Auto moves to the supersonic model during the flight', async () => {
  const host = await mountLandingDesign();
  const region = host.querySelector('.sr-only[aria-live="assertive"][role="alert"]')!;
  const aero = host.querySelector<HTMLSelectElement>('.vitals-aero-select')!;
  await act(async () => { aero.value = 'auto'; aero.dispatchEvent(new Event('change', { bubbles: true })); });
  await flyAndSave(host);
  await act(async () => landingAckButton(host, 'Canopy A')!.click());
  const real = flightRunner.flyLaunch;
  const spy = vi.spyOn(flightRunner, 'flyLaunch').mockImplementation(async (rocket, input) => {
    const flight = await real(rocket, input);
    input.onSupersonicUpgrade();
    return { ...flight, usedSupersonic: true };
  });
  onTestFinished(() => spy.mockRestore());
  const run = await flyAndSave(host);
  expect(run.aeroModel).toBe('auto-supersonic');
  expect(host.querySelector(flightFolds)?.textContent).toBe('1 acknowledged danger — Show');
  expect(region.textContent).toBe('No new dangers. 1 acknowledged.');
}, 30_000);

it('resaves the reservation for a deleted acknowledged part and keeps it on a second reload', async () => {
  await mountLandingDesign();
  await unmountAll();
  const session = storedSession()!;
  const key: AckKey = { type: 'landing-rate', subject: [['id', 'c7']], value: 7.3 };
  const tree = { ...removeNode(session.tree, 'c7'), warningAcks: [key] };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...session, tree, warningAckReservedNodeId: undefined }));
  for (let reload = 0; reload < 2; reload++) {
    await mountApp();
    await unmountAll();
    expect(warningAcksOf(storedSession()!.tree)).toEqual([]);
  }
  expect(storedSession()!.warningAckReservedNodeId).toBe('c7');
}, 30_000);

const here = dirname(fileURLToPath(import.meta.url));

it('FC-2 opens an override file note as information and respects a later collapse', async () => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  // A simple airframe around the extracted recovery devices permits the app's
  // real build without introducing an unrelated missing-geometry error notice.
  const xml = readFileSync(join(here, 'services/__fixtures__/config-layers/lem-recovery.xml'), 'utf8')
    .replace('<subcomponents><stage><subcomponents>', '<subcomponents><stage><subcomponents><nosecone><length>0.2</length><aftradius>0.05</aftradius><shape>ogive</shape></nosecone><bodytube><length>0.8</length><radius>0.05</radius><thickness>0.002</thickness><subcomponents>')
    .replace('</subcomponents></stage>', '</subcomponents></bodytube></subcomponents></stage>');
  const picker = input(host, 'Open a design file');
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'LEM-recovery.ork')] });
  await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
  const discard = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Open without saving'));
  if (discard) await act(async () => { discard.click(); });
  await waitFor(() => storedSession()?.tree.name === 'LEM recovery excerpt', 'LEM open');
  const bar = host.querySelector('.notice-bar')!;
  expect(bar.classList.contains('expanded')).toBe(true);
  // Information severity — said politely, never as an alert — while the bar's
  // tint and glyph follow its Caution line (review of b9-int, finding 13).
  expect(bar.classList.contains('notice-warn')).toBe(true);
  expect(bar.querySelector('.message-caution')).not.toBeNull();
  expect(host.querySelector('.notice-announce[role="alert"]')?.textContent ?? '').not.toContain('Recovery');
  expect(bar.textContent).toContain('The Recovery section on Motors & Configuration shows both');
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Collapse notices"]')!.click(); });
  await act(async () => { button(host, 'Motors & Configuration').click(); });
  expect(host.querySelector('.notice-bar')?.classList.contains('expanded')).toBe(false);
}, 30_000);

describe('per-mount maximum motor length', () => {
  it('migrates once, estimates only its own mount, and autosaves edits without stage state', async () => {
    // Synthetic SI geometry: 0.60 m core, 0.25 m pod; the old stage limit is 0.4 m.
    const tree = sanitizeTree({ name: 'Mount length fixture', components: [{
      type: 'stage', id: 's', name: 'Stage', children: [{
        type: 'bodytube', id: 'core', name: 'Core', length: 0.60, outerRadius: 0.03,
        thickness: 0.001, motorMount: true, maxMotorLength: 0.5,
        children: [{ type: 'podset', id: 'pods', instanceCount: 2, children: [{
          type: 'bodytube', id: 'pod', name: 'Pod', length: 0.25, outerRadius: 0.015,
          thickness: 0.001, motorMount: true,
        }] }],
      }],
    }] });
    const snapshot: DesignSnapshot = { tree, mountMotors: {}, launch: DEFAULT_CONDITIONS,
      maxMotorLengthByStage: { s: 0.4 }, savedConfigs: [], activeConfigId: null,
      measured: { massKg: null, cgM: null } };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...snapshot, appVersion: APP_VERSION,
      savedAt: Date.now(), savedMark: designFingerprint(snapshot), flownSinceSave: false }));
    const host = await mountApp();
    await settle(600);
    expect(storedSession()!.savedMark).toBe(designFingerprint({ ...snapshot,
      tree: storedSession()!.tree, maxMotorLengthByStage: {} }));
    await act(async () => { button(host, 'Motors & Configuration').click(); });
    expect(motorMounts(storedSession()!.tree).map(motorLengthLimit)).toEqual([0.5, 0.4]);
    expect(host.textContent).not.toContain('Max motor length (override)');
    // CFG-3 (A4): the card shows the limit read-only; it and its Estimate are
    // edited on Design, where "set on Design ▸" lands on that mount's field.
    const toDesign = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="Max motor length for ${name}: set on Design"]`)!;
    expect(toDesign('Core').closest('.mount-card')!.textContent).toContain('Max motor length: 500 mm');
    expect(toDesign('Pod').closest('.mount-card')!.textContent).toContain('Max motor length: 400 mm');
    expect(host.querySelector('.mount-card input[aria-label^="Max motor length for"]')).toBeNull();
    expect(host.querySelector('.mount-card [aria-label^="Estimate maximum motor length"]')).toBeNull();
    const onDesign = async (name: string) => {
      await act(async () => { button(host, 'Motors & Configuration').click(); });
      await act(async () => { toDesign(name).click(); });
      expect(document.activeElement).toBe(input(host, 'Max motor length for ' + name));
    };
    await onDesign('Core');
    const estimate = host.querySelector<HTMLButtonElement>('[aria-label="Estimate maximum motor length for Core"]')!;
    expect(estimate).not.toBeNull();
    await act(async () => { estimate.click(); });
    await settle(600);
    expect(motorLengthLimit(findNode(storedSession()!.tree, 'core'))).toBeCloseTo(0.60, 9);
    expect(motorLengthLimit(findNode(storedSession()!.tree, 'pod'))).toBe(0.4);
    await onDesign('Pod');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Estimate maximum motor length for Pod"]')!.click(); });
    await settle(600);
    await act(async () => { button(host, 'Motors & Configuration').click(); });
    expect(motorLengthLimit(findNode(storedSession()!.tree, 'pod'))).toBeCloseTo(0.25, 9);
    expect(motorLengthLimit(findNode(storedSession()!.tree, 'core'))).toBeCloseTo(0.60, 9);
    expect(storedSession()!.maxMotorLengthByStage).toBeUndefined();
    expect(storedSession()!.motorLengthLimitsMigrated).toBe(true);
    // Both card browsers consume only their own mount's value.
    for (const [name, limitMm] of [['Core', 600], ['Pod', 250]] as const) {
      const card = toDesign(name).closest('.mount-card')!;
      const browse = [...card.querySelectorAll('button')].find((b) => b.textContent?.includes('Browse motors'))!;
      await act(async () => { browse.click(); });
      expect(host.querySelector('[role="dialog"]')?.textContent).toContain('≤ ' + limitMm + ' mm');
      await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Close motor browser"]')!.click(); });
    }
    // App must also pass each mount's own limit into Batch, not the first mount's.
    await onDesign('Pod');
    await type(input(host, 'Max motor length for Pod'), '0');
    await act(async () => { button(host, 'Motors & Configuration').click(); });
    await act(async () => { button(host, 'Batch simulate motors').click(); });
    const target = [...host.querySelectorAll('select')].find((el) => [...el.options].some((o) => o.value === 'pod'))!;
    await act(async () => { target.value = 'pod'; target.dispatchEvent(new Event('change', { bubbles: true })); });
    const pool = filterMotors({ manufacturers: new Set(), classes: new Set(), boreMm: 28, includeOOP: false, text: '' }, MOTOR_DB);
    const fitting = pool.filter((m) => m.length / 1000 <= 0).length;
    expect(host.querySelector('[role="dialog"] .motor-load-row')?.textContent).toContain(fitting + ' candidate motors');
    await act(async () => { button(host.querySelector('[role="dialog"]') as HTMLElement, 'Close').click(); });
    await onDesign('Pod');
    await type(input(host, 'Max motor length for Pod'), '');
    await unmountAll();
    localStorage.setItem('online-openrocket.motor-filters.v1', JSON.stringify({ maxLength: 0.1 }));
    await mountApp();
    await settle(600);
    expect(motorLengthLimit(findNode(storedSession()!.tree, 'pod'))).toBeNull();
  }, 30000);

  /**
   * THE OLDEST FORM: a session from before any rocket-level limit, whose only
   * maximum motor length is the motor browser's pre-v0.005 filter. App reads
   * that filter from localStorage and hands it to the restore
   * (sessionRestore.designStateFromSession's `legacyMaxMotorLengthM`); the
   * restore is pinned on its own (sessionRestore.test.ts), and this pins App's
   * wiring of it (verify-step1 finding 10, 2026-10-01).
   */
  it('a session older than per-stage limits takes the motor browser’s old filter as its mounts’ limit', async () => {
    const tree = sanitizeTree({ name: 'Filter fixture', components: [{
      type: 'stage', id: 's', name: 'Stage', children: [{
        type: 'bodytube', id: 'core', name: 'Core', length: 0.60, outerRadius: 0.03,
        thickness: 0.001, motorMount: true,
      }],
    }] });
    localStorage.setItem('online-openrocket.motor-filters.v1', JSON.stringify({ maxLength: 0.1 }));
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, mountMotors: {}, launch: DEFAULT_CONDITIONS, savedConfigs: [], activeConfigId: null,
      measured: { massKg: null, cgM: null }, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    await mountApp();
    await settle(600);
    expect(motorLengthLimit(findNode(storedSession()!.tree, 'core'))).toBe(0.1);
  }, 30000);
});

// The real writer, passed through; one test makes a single save throw.
vi.mock('./services/orkFile.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/orkFile.js')>();
  return { ...real, exportOrk: vi.fn(real.exportOrk) };
});
// The real report, unless a test sets `reportThrows` (the boundary test).
let reportThrows = false;
vi.mock('./components/SimResults.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./components/SimResults.js')>();
  return {
    ...real,
    SimRunDetails: (props: Parameters<typeof real.SimRunDetails>[0]) => {
      if (reportThrows) throw new Error('a stored run the report cannot read');
      return <real.SimRunDetails {...props} />;
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom has no canvas, and the Results tab a Launch lands on draws uPlot
// charts on a rAF tick. The same no-op 2D context FlightCharts.test.tsx uses:
// nothing here is about pixels.
const ctx2d = new Proxy({}, {
  get: (_t, prop) => (prop === 'measureText' ? () => ({ width: 0 }) : () => undefined),
});
HTMLCanvasElement.prototype.getContext = (() => ctx2d) as unknown as HTMLCanvasElement['getContext'];
class NoPath { moveTo() {} lineTo() {} closePath() {} rect() {} arc() {} addPath() {} }
(globalThis as unknown as { Path2D: unknown }).Path2D ??= NoPath;

/**
 * The whole App, mounted — for the session, saved-mark and autosave behaviour
 * that lives in App's own effects and cannot be reached through a service.
 * About 2.5 s a mount under happy-dom; the kernel is the real TeaVM artifact
 * and the starter motor comes from the bundled curves, so nothing here needs
 * the network (fetch is stubbed to fail, as it would offline).
 */

const SESSION_KEY = 'online-openrocket.session.v1';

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

async function mountApp(Page = App, Preferences = PrefsProvider): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  await act(async () => { root.render(<Preferences><Page /></Preferences>); });
  return host;
}

async function unmountAll(): Promise<void> {
  // pagehide first: it is what flushes the debounced autosave on a real close.
  window.dispatchEvent(new Event('pagehide'));
  for (const { root, host } of mounted) {
    await act(async () => { root.unmount(); });
    host.remove();
  }
  mounted = [];
}

function storedSession(): SessionState | null {
  const raw = localStorage.getItem(SESSION_KEY);
  return raw ? JSON.parse(raw) as SessionState : null;
}

function button(host: HTMLElement, text: string): HTMLButtonElement {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.includes(text));
  if (!b) throw new Error(`no button "${text}"`);
  return b;
}

async function openSavedRuns(host: HTMLElement): Promise<void> {
  const panel = [...host.querySelectorAll('h2')].find((h) => h.textContent?.startsWith('Saved simulations'))!.closest('.panel')!;
  const show = [...panel.querySelectorAll('button')].find((b) => b.textContent === 'Show');
  if (show) await act(async () => { show.click(); });
}

/** Starter motor present in the stored session — the async C6 has landed and been autosaved. */
const starterStored = () => Object.keys(storedSession()?.mountMotors ?? {}).length > 0;

it.each(['blocked read', 'quota failure'])('r5 permits leaving the unchanged starter with %s but guards subsequent edits', async reason => {
  const ownRead = localStorage.getItem;
  const ownWrite = localStorage.setItem;
  Object.defineProperty(localStorage, 'getItem', { configurable: true, value: (key: string) => {
    if (reason === 'blocked read' && key === SESSION_KEY) throw new DOMException('blocked', 'SecurityError');
    return ownRead.call(localStorage, key);
  } });
  Object.defineProperty(localStorage, 'setItem', { configurable: true, value: (key: string, value: string) => {
    if (key === SESSION_KEY) throw new DOMException('full', 'QuotaExceededError');
    return ownWrite.call(localStorage, key, value);
  } });
  onTestFinished(() => {
    Object.defineProperty(localStorage, 'getItem', { configurable: true, value: ownRead });
    Object.defineProperty(localStorage, 'setItem', { configurable: true, value: ownWrite });
  });
  const host = await mountApp();
  await waitFor(() => !!host.querySelector('.autosave-warn'), 'failed starter autosave');
  const leave = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(leave()).toBe(false);
  await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'My actual work');
  expect(leave()).toBe(true);
}, 30_000);

it.each(['autosave recovery', 'explicit file save'])('guards dirty edits after a failed autosave until %s', async recovery => {
  const host = await mountApp();
  await waitFor(starterStored, 'starter autosave');
  const own = localStorage.setItem;
  let fail = true;
  Object.defineProperty(localStorage, 'setItem', { configurable: true, value: (key: string, value: string) => {
    if (fail && key === SESSION_KEY) throw new DOMException('full', 'QuotaExceededError');
    return own.call(localStorage, key, value);
  } });
  onTestFinished(() => { Object.defineProperty(localStorage, 'setItem', { configurable: true, value: own }); });
  await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Unsaved storage failure');
  await waitFor(() => !!host.querySelector('.autosave-warn'), 'failed autosave banner');
  const leave = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(leave()).toBe(true);
  if (recovery === 'autosave recovery') {
    fail = false;
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    await waitFor(() => !host.querySelector('.autosave-warn'), 'autosave recovery');
    expect(storedSession()!.tree.name).toBe('Unsaved storage failure');
  } else {
    const made = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:failed-autosave');
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    onTestFinished(() => { made.mockRestore(); revoked.mockRestore(); });
    await act(async () => { button(host, 'Save As / Export').click(); });
    await act(async () => { button(host, 'Save .ork').click(); });
    expect(host.querySelector('.autosave-warn')).not.toBeNull();
  }
  expect(leave()).toBe(false);
}, 30000);

it.each([JSON.stringify({ tree: null, launch: { ...DEFAULT_CONDITIONS, windAverage: 17 } }), '{broken'])(
'opens the ordinary starter motor while preserving unreadable autosave %s', async raw => {
  localStorage.setItem(SESSION_KEY, raw);
  const host = await mountApp();
  await act(async () => { button(host, 'Motors & Configuration').click(); });
  const starterDelay = () => host.querySelector<HTMLSelectElement>('.mount-card select[id^="ejection-delay-"]');
  await waitFor(() => !!starterDelay(), 'starter motor on screen');
  expect(starterDelay()!.value).toBe('5');
  expect(starterDelay()!.selectedOptions[0]?.textContent).toBe('C6-5');
  expect(starterDelay()!.closest('.mount-card')?.querySelector('button[aria-label^="Remove C6-5 from "]')).not.toBeNull();
  expect(host.querySelector('.autosave-paused-alert')?.textContent).toContain('could not be read');
  expect(button(host, 'Download the autosaved design (JSON)')).toBeDefined();
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
}, 30_000);

it('restores the starter motor for a legacy autosave', async () => {
  const tree = { name: 'Legacy', components: [{ type: 'stage', id: 's', children: [
      { type: 'bodytube', id: 'mount', length: 0.3, outerRadius: 0.0095, thickness: 0.0005, motorMount: true },
    ] }] };
  localStorage.setItem(SESSION_KEY, JSON.stringify({ tree, launch: DEFAULT_CONDITIONS, savedAt: Date.now() }));
  await mountApp();
  await waitFor(starterStored, 'restored starter motor');
  expect(Object.values(storedSession()!.mountMotors!)[0]!.spec.designation).toBe('C6');
}, 30_000);

function input(host: HTMLElement, ariaLabelStart: string): HTMLInputElement {
  const el = [...host.querySelectorAll('input')]
    .find((i) => i.getAttribute('aria-label')?.startsWith(ariaLabelStart));
  if (!el) throw new Error(`no input "${ariaLabelStart}"`);
  return el;
}

/** Native setter + input event — how React sees a real keystroke. */
async function type(el: HTMLInputElement, text: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  localStorage.clear();
  // Start on the Design tab with the tour off, as a returning desktop user would.
  localStorage.setItem('online-openrocket.workspace.v1', 'design');
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true }));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline (test)'); }));
});

afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
});

it('N007 App Launch freezes personal limits in the selected imperial units', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: IMPERIAL_UNITS,
    flightAdvisories: { maxAirspeedMs: uiToSi('velocity', 'ft/s', 10) } }));
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Launch')!.click();
  });
  await waitFor(() => loadRuns().length === 1, 'saved flight');
  expect(loadRuns()[0]!.comments).toContain('10 ft/s (3 m/s)');
  const designId = storedSession()?.warningAckDesignId;
  expect(designId).toEqual(expect.any(String));
  expect(loadRuns()[0]!.warningAckDesignId).toBe(designId);
}, 30_000);

it.each([
  ['D5', 'Quest', '4,6', 6, 'D5 (Custom simulation, plugged)'],
  ['E15W', 'AeroTech', '4,6,7,8,10', 10, 'E15-PW'],
] as const)('shows the plugged mount label for %s and explains a changed default on unplugging', async (designation, maker, delays, initial, label) => {
  await mountApp();
  await waitFor(starterStored, 'starter motor');
  await unmountAll();
  const session = storedSession()!;
  const [mountId, starter] = Object.entries(session.mountMotors!)[0]!;
  const row = { ...labelMotor(designation, maker, 'plugged-label-fixture'), delays };
  session.mountMotors![mountId] = mountMotorFromDb(row, { ...starter.spec, designation, ejectionDelay: initial }, initial, starter.ignition);
  localStorage.setItem(SESSION_KEY, JSON.stringify(session, (_key, value) => value === Infinity ? 'Infinity' : value));
  const host = await mountApp();
  await act(async () => { button(host, 'Motors & Configuration').click(); });
  const card = host.querySelector('.mount-card')!;
  const plugged = [...card.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    .find(el => el.closest('label')?.textContent?.trim() === 'plugged');
  expect(plugged, card.textContent ?? '').toBeDefined();
  await act(async () => { plugged!.click(); });
  const loaded = card.querySelector<HTMLSelectElement>('select[id$="-motor"]');
  expect(loaded?.selectedOptions[0]?.textContent?.trim() ?? card.textContent).toContain(label);
  if (designation === 'D5') expect(loaded?.selectedOptions[0]?.textContent?.trim()).toBe(`${label} (from database)`);
  if (designation === 'E15W') {
    await act(async () => { plugged!.click(); });
    expect(card.querySelector<HTMLSelectElement>('select[aria-label^="Ejection delay"]')!.value).toBe('7');
    expect(card.textContent).toContain('uses 7 s, the longest verified delay sold');
  }
}, 30_000);

it('restores a custom plugged mount card label from saved policy when the catalogue row is unavailable', async () => {
  await mountApp();
  await waitFor(starterStored, 'starter motor');
  await unmountAll();
  const session = storedSession()!;
  const [mountId, starter] = Object.entries(session.mountMotors!)[0]!;
  const row = { ...labelMotor('D5', 'Quest', 'unavailable-quest-d5'), delays: '4,6', delayAdjustable: false };
  const loaded = mountMotorFromDb(row, { ...starter.spec, designation: row.designation, ejectionDelay: Infinity }, Infinity, starter.ignition);
  session.mountMotors![mountId] = { ...loaded, label: 'D5-P', meta: { ...loaded.meta, label: 'D5-P' } };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session, (_key, value) => value === Infinity ? 'Infinity' : value));
  const host = await mountApp();
  await act(async () => { button(host, 'Motors & Configuration').click(); });
  expect(host.querySelector<HTMLSelectElement>('.mount-card select[id$="-motor"]')?.selectedOptions[0]?.textContent?.trim())
    .toBe('D5 (Custom simulation, plugged) (from database)');
}, 30_000);

it('N003 mount-card status stays mounted across fixed zero and Auto delay edits', async () => {
  await mountApp();
  await waitFor(starterStored, 'starter motor');
  await unmountAll();
  const session = storedSession()!;
  const [mountId, starter] = Object.entries(session.mountMotors!)[0]!;
  const row = { ...labelMotor('C6', 'Estes', 'mount-status-test-c6'), delays: '0,3,5' };
  session.mountMotors![mountId] = mountMotorFromDb(row, starter.spec, 5, starter.ignition);
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  const host = await mountApp();
  await act(async () => { button(host, 'Motors & Configuration').click(); });
  const region = host.querySelector('.mount-card .zero-delay-recovery[role="status"]');
  expect(region).not.toBeNull();
  expect(region!.textContent).toBe('');
  const card = region!.closest('.mount-card')!;
  const auto = [...card.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    .find(el => el.closest('label')?.textContent?.includes('auto (optimal)'))!;
  if (auto.checked) await act(async () => { auto.click(); });
  const delay = card.querySelector<HTMLSelectElement>('select[aria-label^="Ejection delay"]')!;
  const selectDelay = (value: string) => act(async () => {
    delay.value = value;
    delay.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await selectDelay('0');
  expect(host.querySelector('.mount-card')).toBe(card);
  expect(host.querySelector('.mount-card .zero-delay-recovery[role="status"]')).toBe(region);
  expect(region!.textContent).toContain('zero-second');
  await act(async () => { auto.click(); });
  expect(host.querySelector('.mount-card')).toBe(card);
  expect(host.querySelector('.mount-card .zero-delay-recovery[role="status"]')).toBe(region);
  expect(region!.textContent).toBe('');
  expect(delay.value).toBe('auto');
  expect(card.querySelector('input[aria-label^="Custom delay (s)"]')).toBeNull();
  await act(async () => { auto.click(); });
  expect(host.querySelector('.mount-card')).toBe(card);
  expect(host.querySelector('.mount-card .zero-delay-recovery[role="status"]')).toBe(region);
  expect(region!.textContent).toContain('zero-second');
  expect(delay.value).toBe('0');

  // Switching to Auto also closes a Custom edit that has no committed input.
  await selectDelay('5');
  await selectDelay('custom');
  expect(card.querySelector('input[aria-label^="Custom delay (s)"]')).not.toBeNull();
  await act(async () => { auto.click(); });
  expect(host.querySelector('.mount-card')).toBe(card);
  expect(delay.value).toBe('auto');
  expect(card.querySelector('input[aria-label^="Custom delay (s)"]')).toBeNull();
}, 30_000);

it.each([
  { delay: '0', layer: 'none', warns: true },
  { delay: 'custom', layer: 'none', warns: true },
  { delay: '0', layer: 'own', warns: false },
  { delay: '0', layer: 'config', warns: false },
  { delay: '0', layer: 'detached', warns: false },
  { delay: '0', layer: 'active-over-own', warns: true },
])('N003 replacement preview from Never: $delay delay with $layer ignition layer', async ({ delay, layer, warns }) => {
  let host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  await unmountAll();
  const session = storedSession()!;
  const [mountId, motor] = Object.entries(session.mountMotors!)[0]!;
  const never = { event: 'never' as const, delay: 0 };
  session.mountMotors = { [mountId]: { ...motor, spec: { ...motor.spec, ejectionDelay: 0 },
    meta: { ...motor.meta, autoDelay: false }, ignition: never } };
  session.configLayers = 1;
  session.savedConfigs = [];
  session.activeConfigId = null;
  session.detachedOverrides = {};
  delete session.tree.ignitionDefaults;
  if (layer === 'own' || layer === 'active-over-own') session.tree.ignitionDefaults = { [mountId]: never };
  if (layer === 'config' || layer === 'active-over-own') {
    session.savedConfigs = [{ id: 'preview', name: 'Preview', isDefault: true, motors: session.mountMotors,
      ignitions: { [mountId]: layer === 'config' ? never : { event: 'automatic', delay: 0 } } }];
    session.activeConfigId = 'preview';
  }
  if (layer === 'detached') session.detachedOverrides = { ignitions: { [mountId]: never } };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  host = await mountApp();
  await act(async () => { button(host, 'Motors & Configuration').click(); });
  const card = host.querySelector('.mount-card')!;
  const installedStatus = card.querySelector('.zero-delay-recovery[role="status"]')!;
  expect(installedStatus.textContent?.includes('burnout')).toBe(layer === 'active-over-own');
  await act(async () => { button(card as HTMLElement, 'Browse motors').click(); });
  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
  await type(input(dialog, 'Search motor designation'), 'C6');
  const c6Row = () => [...dialog.querySelectorAll<HTMLTableRowElement>('tbody tr')]
    .find(row => row.cells[1]?.textContent === 'Estes' && row.cells[0]?.textContent?.trim() === 'C6');
  await waitFor(() => !!c6Row(), 'catalogue C6');
  await act(async () => { c6Row()!.click(); });
  const delaySelect = dialog.querySelector<HTMLSelectElement>('.motor-load-row select')!;
  await act(async () => {
    delaySelect.value = delay;
    delaySelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  if (delay === 'custom') await type(input(dialog, 'Custom delay (s)'), '0');
  const preview = dialog.querySelector('.zero-delay-recovery[role="status"]')!;
  expect(preview.textContent?.includes('burnout')).toBe(warns);
  expect(preview.querySelector('.message-caution') !== null).toBe(warns);
  if (warns) expect(preview.textContent).toContain('Parachute');
  expect(installedStatus.textContent?.includes('burnout')).toBe(layer === 'active-over-own');
  expect(storedSession()!.mountMotors![mountId]!.ignition).toEqual(never);
  const load = button(dialog, 'Load motor');
  expect(load.disabled).toBe(false);
  await act(async () => { load.click(); });
  await waitFor(() => storedSession()?.mountMotors?.[mountId]?.ignition.event === 'automatic', 'replacement ignition');
  const assigned = storedSession()!;
  expect(assigned.mountMotors![mountId]!.spec.ejectionDelay).toBe(0);
  expect(assigned.mountMotors![mountId]!.meta.autoDelay).toBe(false);
  const flown = resolveFlightState(assigned.tree, assigned.savedConfigs ?? [], assigned.activeConfigId ?? null,
    assigned.detachedOverrides ?? {}, assigned.mountMotors!);
  expect(flown.mountMotors[mountId]!.ignition).toEqual({ event: warns ? 'automatic' : 'never', delay: 0 });
  expect(installedStatus.textContent?.includes('burnout')).toBe(warns);
}, 30_000);

describe('a SOLID motor mount on Motors & Configuration', () => {
  it('saves only the opened document historical result through edits and session restore', async () => {
    const made = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      let host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      const open = async (name: string, altitude?: number) => {
        const xml = exportOrk({ name,
          tree: { name, components: [{ type: 'stage', children: [
            { type: 'bodytube', length: 0.3, outerRadius: 0.02, thickness: 0.001 },
          ] }] }, launch: DEFAULT_CONDITIONS,
          configs: [{ id: 'c1', name: 'Main', isDefault: true, motors: {} }], activeConfigId: 'c1',
          flightData: altitude === undefined ? {} : { c1: { runId: 'same-id', maxAltitude: altitude,
            aeroModel: altitude === 123 ? 'classic' : 'hybrid', rogersKbf: true, hybridBand: [0.7, 1.4] } },
        });
        const picker = input(host, 'Open a design file');
        Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], `${name}.ork`)] });
        await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
        const discard = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Open without saving'));
        if (discard) await act(async () => { discard.click(); });
        await waitFor(() => storedSession()?.tree.name === name, `opened ${name}`);
      };
      const save = async () => {
        vi.mocked(exportOrk).mockClear();
        await act(async () => { button(host, 'Save As / Export').click(); });
        await act(async () => { button(host, 'Save .ork — OpenRocket design').click(); });
        await settle(50);
        const { calls, results } = vi.mocked(exportOrk).mock;
        const xml = results[calls.findLastIndex(([input]) => !input.forFingerprint)]!.value as string;
        return importOrk(xml);
      };
      await open('A', 123);
      await open('B', 456);
      expect(loadRuns().map((r) => r.maxAltitude)).toEqual([123, 456]);
      expect((await save()).storedSimulations![0]!.data).toMatchObject({ maxAltitude: 456, aeroModel: 'hybrid' });
      await type(host.querySelector<HTMLInputElement>('#rocket-name')!, 'Edited B');
      await settle(600);
      expect(storedSession()!.importedDocument!.name).toBe('B');
      await unmountAll();
      host = await mountApp();
      await settle(600);
      expect(storedSession()!.tree.name).toBe('Edited B');
      const saved = await save();
      expect(saved.storedSimulations).toHaveLength(1);
      expect(saved.storedSimulations![0]!.data).toMatchObject({ runId: 'same-id', maxAltitude: 456,
        aeroModel: 'hybrid', hybridBand: [0.7, 1.4] });
      // Every open replaces the snapshot, including files without tagged results.
      await open('C');
      expect(storedSession()!.importedDocument).toBeUndefined();
      expect((await save()).storedSimulations).toBeUndefined();
      await open('B', 456);
      await act(async () => { button(host, 'New').click(); });
      await settle(600);
      expect(storedSession()!.importedDocument).toBeUndefined();
    } finally {
      made.mockRestore();
      revoked.mockRestore();
    }
  }, 30000);

  it.each(['delete', 'clear'])('clears an inspected summary when history is removed by %s', async (action) => {
    addRuns(importedSummaryRuns({ name: 'Inspection removal', storedSimulations: [{ name: 'Stored', configId: null,
      data: { runId: 'inspection', maxAltitude: 123, aeroModel: 'classic' } }] }));
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await act(async () => { button(host, 'Results').click(); });
    await openSavedRuns(host);
    const row = host.querySelector<HTMLTableRowElement>('tr.motor-row')!;
    await act(async () => { row.click(); });
    expect(host.textContent).toContain('This is a summary saved in the file.');
    await act(async () => { button(host, 'Show all details').click(); });
    expect(host.textContent).toContain('Classic (Kbf not recorded)');
    if (action === 'delete') {
      await act(async () => { row.querySelector<HTMLButtonElement>('[title="Delete run"]')!.click(); });
    } else {
      await act(async () => { button(host, 'Clear all').click(); });
      await act(async () => { button(document.body, 'Delete all 1').click(); });
    }
    expect(loadRuns()).toEqual([]);
    expect(host.textContent).not.toContain('This is a summary saved in the file.');
    expect(host.querySelector('.motor-row-picked')).toBeNull();
    if (action === 'delete') {
      await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="Undo: put back run"]')!.click(); });
      expect(loadRuns()).toHaveLength(1);
      expect(host.textContent).not.toContain('This is a summary saved in the file.');
      await act(async () => { host.querySelector<HTMLTableRowElement>('tr.motor-row')!.click(); });
      expect(host.textContent).toContain('This is a summary saved in the file.');
    }
  }, 30000);

  it.each([false, true])('reconciles inspected summary after Undo (same flight=%s)', async (same) => {
    const original = importedSummaryRuns({ name: 'Original A', storedSimulations: [{ name: 'Stored', configId: 'c1',
      data: { runId: 'X', maxAltitude: 123, aeroModel: 'classic' } }] })[0]!;
    addRuns([{ ...original, importedSummary: undefined, designKey: 'original-evidence' }]);
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    await act(async () => { button(host, 'Results').click(); });
    await openSavedRuns(host);
    await act(async () => { host.querySelector<HTMLButtonElement>('[title="Delete run"]')!.click(); });
    const xml = exportOrk({ name: 'Imported B',
      tree: { name: 'Imported B', components: [{ type: 'stage', children: [
        { type: 'bodytube', length: 0.3, outerRadius: 0.02, thickness: 0.001 },
      ] }] }, launch: DEFAULT_CONDITIONS,
      configs: [{ id: 'c1', name: 'Stored', isDefault: true, motors: {} }], activeConfigId: 'c1',
      flightData: { c1: { runId: 'X', maxAltitude: same ? 123 : 456, aeroModel: 'classic' } },
    });
    const picker = input(host, 'Open a design file');
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'inspection.ork')] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    const past = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Open without saving'));
    if (past) await act(async () => { past.click(); });
    await waitFor(() => loadRuns().some((r) => r.rocket === 'Imported B'), 'imported report');
    await act(async () => { button(host, 'Results').click(); });
    await openSavedRuns(host);
    const importedRow = host.querySelector<HTMLTableRowElement>('tr.motor-row')!;
    await act(async () => { importedRow.click(); });
    expect(host.textContent).toContain('This is a summary saved in the file.');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label^="Undo: put back run"]')!.click(); });
    if (same) {
      expect(loadRuns()).toHaveLength(1);
      expect(host.textContent).not.toContain('This is a summary saved in the file.');
      expect(host.querySelector('.motor-row-picked')).toBeNull();
    } else {
      expect(loadRuns()).toHaveLength(2);
      expect(host.querySelector('.motor-row-picked')?.textContent).toContain('Imported B');
      expect(host.querySelector('.motor-row-picked')?.textContent).not.toContain('Original A');
      expect(host.textContent).toContain('This is a summary saved in the file.');
      await act(async () => { host.querySelector<HTMLButtonElement>('.motor-row-picked [title="Delete run"]')!.click(); });
      expect(host.textContent).not.toContain('This is a summary saved in the file.');
    }
  }, 30000);

  it('re-imports warning evidence into the saved report and reports an update', async () => {
    const planning = vi.spyOn(summaryImports, 'planSummaryImport');
    const persistence = vi.spyOn(runStorage, 'appendImportedRuns');
    try {
      const warning = { key: 'NO_RECOVERY_DEVICE', message: 'No recovery device', priority: 'HIGH' as const };
      const write = (withWarnings: boolean) => exportOrk({ name: 'Warning enrichment',
        tree: { components: [{ type: 'stage', children: [
          { type: 'bodytube', length: 0.3, outerRadius: 0.02, thickness: 0.001 },
        ] }] }, launch: DEFAULT_CONDITIONS,
        configs: [{ id: 'c1', name: 'Stored', isDefault: true, motors: {} }], activeConfigId: 'c1',
        flightData: { c1: { runId: 'warning-flight', maxAltitude: 123, aeroModel: 'classic',
          ...(withWarnings ? { simWarnings: [warning] } : {}) } },
      });
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      const picker = input(host, 'Open a design file');
      const open = async (withWarnings: boolean) => {
        Object.defineProperty(picker, 'files', { configurable: true, value: [new File([write(withWarnings)], 'warnings.ork')] });
        await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
        const past = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Open without saving'));
        if (past) await act(async () => { past.click(); });
      };
      await open(false);
      await waitFor(() => loadRuns().some((r) => r.id === 'warning-flight'), 'old imported report');
      expect(loadRuns()[0]!.simWarnings).toBeUndefined();
      await open(true);
      await waitFor(() => !!loadRuns()[0]?.simWarnings?.length, 'enriched imported report');
      const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
      if (toggle) await act(async () => { toggle.click(); });
      expect(host.textContent).toContain('Stored runs: 0 added to Saved runs; 1 updated in Saved runs; 0 already in Saved runs; 0 not kept.');
      expect(loadRuns()).toHaveLength(1);
      expect(loadRuns()[0]!.simWarnings).toEqual([warning]);
      for (const withWarnings of [true, false]) {
        await open(withWarnings);
        await waitFor(() => !!host.textContent?.includes('Stored runs: 0 added to Saved runs; 1 already in Saved runs; 0 not kept.'), 'unchanged import note');
        expect(loadRuns()).toHaveLength(1);
        expect(loadRuns()[0]!.simWarnings).toEqual([warning]);
      }
      expect(persistence).toHaveBeenCalledTimes(2);
      for (let i = 0; i < 2; i++) {
        expect(persistence.mock.calls[i]![2]).toBe(planning.mock.results[i]!.value.warningMergeBudget);
      }
    } finally { planning.mockRestore(); persistence.mockRestore(); }
  }, 30000);

  it('shows one import caution with the number of warning copies admission omitted', async () => {
    const budget = warningImports.createWarningMergeBudget();
    budget.remaining = 0;
    const factory = vi.spyOn(warningImports, 'createWarningMergeBudget').mockReturnValue(budget);
    try {
      const xml = exportOrk({ name: 'Limited warnings', tree: { components: [{ type: 'stage', children: [
        { type: 'bodytube', length: 0.3, outerRadius: 0.02, thickness: 0.001 },
      ] }] }, launch: DEFAULT_CONDITIONS,
      configs: [{ id: 'c1', name: 'Stored', isDefault: true, motors: {} }], activeConfigId: 'c1',
      flightData: { c1: { runId: 'limited-flight', maxAltitude: 123, aeroModel: 'classic',
        simWarnings: [{ key: 'X', message: 'm', priority: 'HIGH' }] } },
      });
      const block = xml.match(/<simulation\b[^>]*>[\s\S]*?<\/simulation>/)![0];
      const host = await mountApp();
      await waitFor(starterStored, 'starter motor');
      const picker = input(host, 'Open a design file');
      Object.defineProperty(picker, 'files', { configurable: true,
        value: [new File([xml.replace('</simulations>', block.repeat(2) + '</simulations>')], 'limits.ork')] });
      await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
      const past = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Open without saving'));
      if (past) await act(async () => { past.click(); });
      await waitFor(() => loadRuns().some(run => run.id === 'limited-flight'), 'bounded imported run');
      const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
      if (toggle) await act(async () => { toggle.click(); });
      const lines = [...host.querySelectorAll('.notice-list li')].filter(line => !line.querySelector('li')
        && line.textContent?.includes('later copies of this flight'));
      expect(lines).toHaveLength(1);
      expect(lines[0]!.textContent).toContain('2 later copies of this flight carried warnings that were not merged');
      expect(lines[0]!.textContent).toContain('I28');
      expect(loadRuns()[0]!.simWarnings).toEqual([{ key: 'X', message: 'm', priority: 'HIGH' }]);
    } finally { factory.mockRestore(); }
  }, 30000);

  it('RES-1c records an unnamed configuration’s stored run under the label the app shows for it', async () => {
    const c6 = { designation: 'C6', manufacturer: 'Estes', diameter: 0.018, length: 0.07, delay: 5 };
    const xml = exportOrk({ name: 'Unnamed config',
      tree: { name: 'Unnamed config', components: [{ type: 'stage', children: [
        { type: 'bodytube', length: 0.3, outerRadius: 0.0125, thickness: 0.001, children: [
          { type: 'innertube', id: 'mm', motorMount: true, length: 0.08, outerRadius: 0.0095, thickness: 0.0005 },
        ] },
      ] }] }, launch: DEFAULT_CONDITIONS, motors: { mm: c6 },
      configs: [{ id: 'c1', name: null, isDefault: true, motors: { mm: c6 } }], activeConfigId: 'c1',
      flightData: { c1: { runId: 'unnamed-flight', maxAltitude: 123, aeroModel: 'classic' } },
    });
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const picker = input(host, 'Open a design file');
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'unnamed.ork')] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    const past = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Open without saving'));
    if (past) await act(async () => { past.click(); });
    await waitFor(() => loadRuns().some((r) => r.id === 'unnamed-flight'), 'imported report');
    await waitFor(() => !!storedSession()?.savedConfigs?.some((c) => c.id === 'c1' && Object.keys(c.motors).length), 'matched configuration');
    const shown = savedConfigLabel(storedSession()!.savedConfigs!.find((c) => c.id === 'c1')!);
    // The matched motor's own label, not the file's bare designation.
    expect(shown).not.toBe('[C6]');
    expect(loadRuns().find((r) => r.id === 'unnamed-flight')).toMatchObject({
      flightConfig: shown, flightConfigId: 'c1', importedConfigVerified: true });
  }, 30000);

  it.each([1, 501])('opens %s stored summaries without changing the preference or session override', async (count) => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, aeroModel: 'classic', rogersKbf: false }));
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const aero = host.querySelector<HTMLSelectElement>('select[aria-label="Aerodynamics model (this session)"]')!;
    expect(aero.value).toBe('eb');
    // K2: the strip names each model exactly as every other selector leads with it.
    expect([...aero.options].map((o) => [o.value, o.text]))
      .toEqual((['kbf', 'eb', 'auto', 'supersonic', 'hybrid'] as const).map((c) => [c, AERO_NAME[c]]));
    await act(async () => {
      aero.value = 'supersonic';
      aero.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const before = localStorage.getItem('online-openrocket.prefs.v1');
    const single = exportOrk({ name: 'Imported Hybrid',
      tree: { name: 'Imported Hybrid', components: [{ type: 'stage', children: [
        { type: 'bodytube', length: 0.3, outerRadius: 0.02, thickness: 0.001 },
      ] }] },
      launch: DEFAULT_CONDITIONS,
      configs: [{ id: 'c1', name: 'Stored Hybrid', isDefault: true, motors: {} }],
      activeConfigId: 'c1', flightData: { c1: { runId: 'stored-hybrid', maxAltitude: 321, aeroModel: 'hybrid', rogersKbf: true, hybridBand: [0.8, 1.2] } },
    });
    const simulation = single.match(/<simulation status=[\s\S]*?<\/simulation>/)![0];
    const xml = single.replace(simulation, Array.from({ length: count }, (_, i) =>
      simulation.replace('runid="stored-hybrid"', `runid="stored-hybrid-${i}"`)).join('\n'));
    const kept = Math.min(count, 500);
    const picker = input(host, 'Open a design file');
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'hybrid.ork')] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    const past = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Open without saving'));
    if (past) await act(async () => { past.click(); });
    const stored = () => JSON.parse(localStorage.getItem('online-openrocket.sim-runs.v1') ?? '[]') as
      { aeroModel?: string; rogersKbf?: boolean; hybridBand?: number[]; maxAltitude: number }[];
    await waitFor(() => stored().some((r) => r.maxAltitude === 321), 'imported summary in Saved simulations');
    expect(stored()[0]).toMatchObject({ aeroModel: 'hybrid', rogersKbf: true, hybridBand: [0.8, 1.2] });
    expect(aero.value).toBe('supersonic');
    expect(localStorage.getItem('online-openrocket.prefs.v1')).toBe(before);
    const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
    if (toggle) await act(async () => { toggle.click(); });
    expect(host.textContent).toContain(`Stored runs: ${kept} added to Saved runs; 0 already in Saved runs; ${count - kept} not kept.`);
    expect(host.textContent).toContain('Imports fill available spaces up to the 500-run limit in file order; no existing runs were removed or reordered.');
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'hybrid.ork')] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    await waitFor(() => !!host.textContent?.includes(`Stored runs: 0 added to Saved runs; ${kept} already in Saved runs; ${count - kept} not kept.`),
      'duplicate-open note');
    expect(stored()).toHaveLength(kept);
    await act(async () => { button(host, 'Results').click(); });
    const strip = host.querySelector('.vitals-strip')!;
    const stripBefore = strip.textContent;
    await openSavedRuns(host);
    const row = [...host.querySelectorAll<HTMLTableRowElement>('tr.motor-row')]
      .find((r) => r.textContent?.includes('Imported Hybrid'))!;
    await act(async () => { row.click(); });
    expect(row.classList.contains('motor-row-picked')).toBe(true);
    expect(strip.textContent).toBe(stripBefore);
    expect(host.textContent).toContain('This is a summary saved in the file.');
    expect(host.textContent).not.toContain('These numbers were');
    expect(host.textContent).not.toContain('This run no longer matches the design');
    expect(host.textContent).not.toContain('The report above is stored in full');
    expect([...row.querySelectorAll('button')].some((b) => b.textContent?.includes('Charts'))).toBe(false);
  }, 30000);

  it('a full history with 499 old duplicates keeps the newest unrelated flight and reports one import not kept', async () => {
    const single = exportOrk({ name: 'Cap regression',
      tree: { name: 'Cap regression', components: [{ type: 'stage', children: [
        { type: 'bodytube', length: 0.3, outerRadius: 0.02, thickness: 0.001 },
      ] }] }, launch: DEFAULT_CONDITIONS,
      configs: [{ id: 'c1', name: 'Stored', isDefault: true, motors: {} }], activeConfigId: 'c1',
      flightData: { c1: { runId: 'old', maxAltitude: 123, aeroModel: 'classic' } },
    });
    // Imported from this same file, so already verified: the re-open proves nothing new (RES-1c).
    const run = importedSummaryRuns({ name: 'Cap regression',
      configs: [{ id: 'c1', name: 'Stored', isDefault: true, motors: {}, deployments: {}, separations: {} }], storedSimulations: [{
        name: 'Stored', configId: 'c1', data: { runId: 'old', maxAltitude: 123, aeroModel: 'classic' },
      }] })[0]!;
    expect(run.importedConfigVerified).toBe(true);
    addRuns([{ ...run, id: 'newest-unrelated', importedRunId: undefined, maxAltitude: 456 },
      ...Array.from({ length: 499 }, (_, i) => ({ ...run, id: `old-${i}`, importedRunId: `old-${i}` }))]);
    const before = localStorage.getItem('online-openrocket.sim-runs.v1');
    const simulation = single.match(/<simulation status=[\s\S]*?<\/simulation>/)![0];
    const xml = single.replace(simulation, Array.from({ length: 500 }, (_, i) =>
      simulation.replace('runid="old"', `runid="${i === 499 ? 'new-import' : `old-${i}`}"`)).join('\n'));
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const picker = input(host, 'Open a design file');
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'cap.ork')] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    const past = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Open without saving'));
    if (past) await act(async () => { past.click(); });
    await waitFor(() => host.textContent?.includes('Cap regression') ?? false, 'opened capped file');
    const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
    if (toggle) await act(async () => { toggle.click(); });
    expect(host.textContent).toContain('Stored runs: 0 added to Saved runs; 499 already in Saved runs; 1 not kept.');
    expect(host.textContent).toContain('no existing runs were removed or reordered');
    expect(host.textContent).not.toContain('the oldest 1 was removed');
    expect(localStorage.getItem('online-openrocket.sim-runs.v1')).toBe(before);
  }, 30000);

  it('inspects an imported summary without replacing a live flight and Launch returns to live results', async () => {
    addRuns(importedSummaryRuns({ name: 'File summary', storedSimulations: [{ name: 'Stored', configId: null,
      data: { runId: 'file-summary', maxAltitude: 987654, aeroModel: 'supersonic' } }] }));
    const host = await mountApp();
    await waitFor(starterStored, 'starter motor');
    const launch = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
    await act(async () => { launch(); });
    await waitFor(() => loadRuns().length === 2, 'live flight');
    await settle(50);
    const strip = host.querySelector('.vitals-strip')!;
    const before = strip.textContent;
    await openSavedRuns(host);
    const row = [...host.querySelectorAll<HTMLTableRowElement>('tr.motor-row')]
      .find((r) => r.textContent?.includes('File summary'))!;
    await act(async () => { row.click(); });
    expect(strip.textContent).toBe(before);
    expect(host.textContent).toContain('This is a summary saved in the file.');
    expect(host.textContent).not.toContain('These numbers were');
    expect(host.querySelector('.charts-grid')).toBeNull();
    await act(async () => { launch(); });
    await waitFor(() => loadRuns().length === 3, 'new live flight');
    expect(host.textContent).not.toContain('This is a summary saved in the file.');
    expect(host.textContent).toContain('Raw per-timestep flight data downloads');
  }, 30000);

  it('says the mount has no bore, not to check its length, position and overhang', async () => {
    // Solid (filled) leaves no bore (BodyTube.getMotorMountDiameter is 0), so
    // there is no motor room to estimate — and the card's hint named three
    // fields that were not the cause.
    const tree = { name: 'Solid mount', components: [{
      id: 's', type: 'stage', name: 'Stage', children: [
        { id: 'n', type: 'nosecone', name: 'Nose', length: 0.1, aftRadius: 0.015 },
        { id: 'core', type: 'bodytube', name: 'Core', length: 0.3, outerRadius: 0.015, thickness: 0.001,
          motorMount: true, filled: true },
      ],
    }] } as SessionState['tree'];
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, launch: DEFAULT_CONDITIONS, mountMotors: {}, appVersion: APP_VERSION, savedAt: Date.now(),
    }));
    const host = await mountApp();
    await act(async () => { button(host, 'Motors & Configuration').click(); });
    // The motor card says it too (CFG-3 review, finding 2): with the Estimate
    // on Design, the card's read-only line was all a user facing an empty
    // motor browser saw, and it said only "no limit".
    const toDesign = host.querySelector<HTMLButtonElement>('[aria-label="Max motor length for Core: set on Design"]')!;
    expect(toDesign.closest('.mount-card')!.textContent).toContain(
      'No motor fits this mount: it is ticked Solid (filled), so it has no bore. Untick Solid (filled) on it to make it a tube.');
    // CFG-3 (A4): the hint sits with the Estimate on Design's mount panel.
    await act(async () => { toDesign.click(); });
    const field = input(host, 'Max motor length for Core').closest('.field')!;
    expect(field.closest('.mount-card')).toBeNull();
    expect(field.textContent).toContain('No motor fits this mount: it is ticked Solid (filled), so it has no bore.');
    expect(field.textContent).not.toContain('Check its length');
  }, 30000);
});

describe('a restored bulk density above the hard ceiling', () => {
  it('is clamped on app restore and the repaired value is autosaved', async () => {
    await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await unmountAll();
    const session = storedSession()!;
    const tube = session.tree.components[0]!.children!.find((n) => n.type === 'bodytube')!;
    tube['density'] = 1e33;
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    await mountApp();
    await unmountAll();
    const restored = storedSession()!.tree.components[0]!.children!.find((n) => n.id === tube.id)!;
    expect(restored['density']).toBe(30_000);
  }, 30000);
});

describe('restored limits-table repairs (open-items, 22–23 September)', () => {
  function seed(appVersion = APP_VERSION): string[] {
    const tree = { name: 'Repair notes', components: [{
      id: 's', type: 'stage', name: 'Sustainer', separationEvent: 'unknown-event', children: [
        { id: 'n', type: 'nosecone', name: 'Nose', length: 0.1, aftRadius: 0.027, shoulderRadius: -0.013 },
        { id: 'b', type: 'bodytube', length: 0.5, outerRadius: 0.027, thickness: 0.001, children: [
          { id: 'f', type: 'trapezoidfinset', name: 'Fins', finCount: 12,
            rootChord: 0.1, tipChord: 0.05, height: 0.04, thickness: 0.002 },
          { id: 'h', type: 'fairing', name: 'Camera shroud', length: 0.05, width: 0.02, height: 0 },
        ] },
      ],
    }] } as SessionState['tree'];
    const notes: string[] = [];
    sanitizeTree(tree, notes);
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      tree, launch: DEFAULT_CONDITIONS, mountMotors: {}, appVersion, savedAt: Date.now(),
    }));
    return notes;
  }

  async function repairNotice(host: HTMLElement): Promise<HTMLElement | null> {
    const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
    if (toggle) await act(async () => { toggle.click(); });
    return [...host.querySelectorAll<HTMLElement>('.notice-list li')]
      .find((li) => li.textContent?.includes('“Nose”: shoulder')) ?? null;
  }

  it.each([APP_VERSION, '0.001'])('names every repair from build %s and autosaves the repaired tree', async (version) => {
    const notes = seed(version);
    expect(notes).toHaveLength(4);
    const host = await mountApp();
    const notice = await repairNotice(host);
    expect(notice).not.toBeNull();
    for (const note of notes) expect(notice!.textContent).toContain(note);
    expect(notice!.textContent).toContain('“Nose”: shoulder radius -13 mm (-0.512 in) cannot be negative — set to 0 mm (0 in).');
    expect(notice!.textContent).toContain('“Camera shroud”: height 0 mm (0 in) is below the minimum of 0.1 mm (0.00394 in)');
    await settle(600);
    expect(await repairNotice(host)).not.toBeNull(); // autosave must not erase the note
    await unmountAll();
    const saved = storedSession()!;
    expect(saved.tree.components[0]!.children![0]!['shoulderRadius']).toBe(0);
    const again: string[] = [];
    expect(sanitizeTree(saved.tree, again)).toBe(saved.tree);
    expect(again).toEqual([]);
    const reloaded = await mountApp();
    expect(await repairNotice(reloaded)).toBeNull();
  }, 30000);

  it('can dismiss the restore repair note without it returning on an edit', async () => {
    seed();
    const host = await mountApp();
    const notice = (await repairNotice(host))!;
    expect(notice.querySelector('.warning-code')).not.toBeNull();
    const dismiss = notice.querySelector<HTMLButtonElement>('button.notice-dismiss[aria-label^="Dismiss:"]');
    expect(dismiss).not.toBeNull();
    await act(async () => { dismiss!.click(); });
    await type(input(host, 'Measured mass'), '31');
    expect(await repairNotice(host)).toBeNull();
  }, 30000);

  it('clears the restore repair note when New replaces the design', async () => {
    seed();
    const host = await mountApp();
    expect(await repairNotice(host)).not.toBeNull();
    await act(async () => { button(host, '✕ New').click(); });
    await act(async () => { button(host, 'Discard & start new').click(); });
    expect(await repairNotice(host)).toBeNull();
  }, 30000);
});

describe('a first visit is clean once the starter motor lands (audit 2026-09-22)', () => {
  it('✕ New on the untouched starter rocket does not ask "Start a new design?"', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await act(async () => { button(host, '✕ New').click(); });
    expect(host.textContent).not.toContain('Start a new design?');
  }, 30000);

  it('and stays clean across a reload', async () => {
    await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await unmountAll();
    const host = await mountApp();
    await settle(600);
    await act(async () => { button(host, '✕ New').click(); });
    expect(host.textContent).not.toContain('Start a new design?');
  }, 30000);

  it('an edit after it lands still asks — the re-seed does not bless work', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(input(host, 'Measured mass'), '31');
    await act(async () => { button(host, '✕ New').click(); });
    expect(host.textContent).toContain('Start a new design?');
  }, 30000);
});

describe('✕ New forgets the previous rocket\'s measured mass & CG (audit 2026-09-22)', () => {
  it('clears the box, and the fresh design is saved-clean with it cleared', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(input(host, 'Measured mass'), '2000');
    await type(input(host, 'Measured CG'), '250');
    await act(async () => { button(host, '✕ New').click(); });
    // Undo covers the tree only, so the question says the weighing is not
    // coming back with it (from review; ScaleDialog says the same).
    expect(host.textContent).toContain(
      'Ctrl+Z brings the components back, but not the motors, the flight configurations,'
      + ' the Measured mass & CG, the Geodetic calculations choice or the flight.');
    await act(async () => { button(host, 'Discard & start new').click(); });
    await settle(600);
    window.dispatchEvent(new Event('pagehide'));
    // The rocket that was weighed is gone, so is its weighing: the hardware
    // term (services/hardwareMass.ts) would otherwise take 2000 g as the NEW
    // rocket's dry mass.
    expect(storedSession()?.measured).toEqual({ massKg: null, cgM: null });
    // ...and the mark New takes is over THAT, so a second ✕ New does not ask.
    await act(async () => { button(host, '✕ New').click(); });
    expect(host.textContent).not.toContain('Start a new design?');
  }, 30000);
});

describe('✕ New starts the new design on Spherical Earth (GS1)', () => {
  it('drops the Earth model the cleared design flew, keeps the rest of the launch, and marks what it writes', async () => {
    // A design restored on Flat Earth — how one of desktop's examples opens.
    await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await unmountAll();
    const session = storedSession()!;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      ...session, launch: { ...session.launch, latitudeDeg: 45, geodeticMethod: 'flat' },
    }));
    const host = await mountApp();
    await act(async () => { button(host, '✕ New').click(); });
    if ((host.textContent ?? '').includes('Start a new design?')) {
      await act(async () => { button(host, 'Discard & start new').click(); });
    }
    await settle(600);
    window.dispatchEvent(new Event('pagehide'));
    expect(storedSession()!.launch).not.toHaveProperty('geodeticMethod');
    expect(storedSession()!.launch.latitudeDeg).toBe(45);
    // The mark is over the launch New wrote, so a second ✕ New does not ask.
    await act(async () => { button(host, '✕ New').click(); });
    expect(host.textContent).not.toContain('Start a new design?');
  }, 30000);
});

describe('the 500-run cap is reported (audit 2026-09-22)', () => {
  it('a Launch with 500 runs saved says one old run was removed', async () => {
    const old = Array.from({ length: 500 }, (_, i) => ({ id: `old${i}`, when: i, rocket: 'Old', motor: 'A8-3' }));
    localStorage.setItem('online-openrocket.sim-runs.v1', JSON.stringify(old));
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
    });
    await waitFor(() => (JSON.parse(localStorage.getItem('online-openrocket.sim-runs.v1')!) as { id: string }[])
      .some((r) => !r.id.startsWith('old')), 'the flight to be saved');
    await settle(50);
    expect(document.body.textContent).toContain(
      'Saved simulations keeps up to 500 runs, so the oldest 1 was removed to make room.');
  }, 30000);
});

describe('another tab\'s autosave is not overwritten (audit 2026-09-22)', () => {
  const CONFLICT = 'changed in another tab';

  it('asks before the page is left while a file is being written', async () => {
    const saving = vi.spyOn(fileSaving, 'isSavingFile').mockReturnValue(true);
    await mountApp();
    const asks = () => {
      const leave = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(leave);
      return leave.defaultPrevented;
    };
    expect(asks()).toBe(true);
    saving.mockReturnValue(false);
    expect(asks()).toBe(false);
  }, 30000);

  it('AS1 failed Keep leaves both banners and Load other tab waits for the save (Dec21:S11-b4)', async () => {
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await settle(600);
    const other = { ...storedSession()!, stamp: 'othertab', tree: { ...storedSession()!.tree, name: 'Other tab design' } };
    onTestFinished(async () => {
      await unmountAll();
      sessionService.loadSession();
      sessionService.saveSessionDebounced(other);
      sessionService.flushSession();
      sessionService.discardSession();
      expect(sessionService.sessionSaveFailing()).toBe(false);
      expect(sessionService.sessionConflicted()).toBe(false);
      expect(sessionService.heldSession()).toBeNull();
      vi.resetModules();
    });
    const raw = JSON.stringify(other);
    localStorage.setItem(SESSION_KEY, raw);
    await type(input(host, 'Measured mass'), '33');
    await settle(600);
    const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    try { await act(async () => { button(host, 'Keep this tab').click(); }); }
    finally { blocked.mockRestore(); }
    expect(host.querySelector('.autosave-failing-alert')?.textContent).toContain("Autosave can't write");
    expect(host.querySelector('.session-conflict-alert')?.textContent).toContain(CONFLICT);
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    onTestFinished(() => { reload.mockRestore(); });
    // Dec21:S11-b4: the pending file write is the only copy of these edits.
    const saving = vi.spyOn(fileSaving, 'isSavingFile').mockReturnValue(true);
    let finishSave!: () => void;
    const settled = vi.spyOn(fileSaving, 'afterFileSaves').mockReturnValue(new Promise(resolve => { finishSave = resolve; }));
    try {
      await act(async () => { button(host, 'Load the other tab').click(); });
      expect(reload).not.toHaveBeenCalled();
      expect(host.querySelector('.notice-bar')?.textContent).toContain('Wait for the save to finish before reloading.');
      const leave = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(leave);
      expect(leave.defaultPrevented).toBe(true);
    } finally { saving.mockRestore(); settled.mockRestore(); await act(async () => finishSave()); }
    expect(host.querySelector('.notice-bar')?.textContent ?? '').not.toContain('Wait for the save to finish before reloading.');
    await act(async () => { button(host, 'Load the other tab').click(); });
    // Dec21:V259-1: the banner uses the same question as Open.
    const question = () => host.querySelector<HTMLElement>('[aria-label="Unsaved changes"]');
    expect(reload).not.toHaveBeenCalled();
    expect(question()?.textContent).toContain('This tab has changes that are not in any file you have saved.');
    expect(question()?.textContent).toContain('Loading the other tab’s design discards those changes.');
    expect(question()?.textContent).not.toContain('autosave slot');
    await act(async () => { button(question()!, 'Cancel').click(); });
    expect(reload).not.toHaveBeenCalled();
    await act(async () => { button(host, 'Load the other tab').click(); });
    await act(async () => { button(question()!, 'Open without saving').click(); });
    expect(reload).toHaveBeenCalledOnce();
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(localStorage.getItem(SESSION_KEY)).toBe(raw);
    await unmountAll();
    vi.resetModules();
    const { App: FreshApp } = await import('./App.js');
    const { PrefsProvider: FreshPrefs } = await import('./prefs/PrefsContext.js');
    host = await mountApp(FreshApp, FreshPrefs);
    expect(host.querySelector<HTMLInputElement>('#rocket-name')!.value).toBe('Other tab design');
    expect(host.querySelector('.session-conflict-alert')?.textContent).not.toContain(CONFLICT);
    expect(storedSession()!.tree).toEqual(other.tree);
    expect(storedSession()!.stamp).toBeTruthy();
  }, 30_000);

  it('one tab editing, reloading and editing again never raises the conflict', async () => {
    let host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await type(input(host, 'Measured mass'), '31');
    await settle(600);
    await unmountAll();
    host = await mountApp();
    await type(input(host, 'Measured mass'), '32');
    await settle(600);
    expect(host.textContent).not.toContain(CONFLICT);
    expect(storedSession()?.measured?.massKg).toBeCloseTo(0.032, 9);
  }, 30000);

  it('an edit here after another tab wrote holds back, says so, and "Keep" takes the slot', async () => {
    const host = await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await settle(600);
    // Another tab of the same origin writes its own design into the slot.
    const other = { ...storedSession()!, stamp: 'othertab' };
    other.tree = { ...other.tree, name: 'The other tab\'s rocket' };
    localStorage.setItem(SESSION_KEY, JSON.stringify(other));

    await type(input(host, 'Measured mass'), '33');
    await settle(600);
    expect(host.textContent).toContain(CONFLICT);
    expect(storedSession()?.tree.name).toBe('The other tab\'s rocket');
    window.dispatchEvent(new Event('pagehide')); // closing the tab flushes — and still holds back
    expect(storedSession()?.tree.name).toBe('The other tab\'s rocket');

    const keep = button(host, 'Keep this tab');
    keep.focus();
    await act(async () => keep.click());
    expect(document.activeElement?.getAttribute('aria-current')).toBe('page');
    expect(storedSession()?.tree.name).toBe('My Rocket');
    expect(storedSession()?.measured?.massKg).toBeCloseTo(0.033, 9);
    expect(host.textContent).not.toContain(CONFLICT);
  }, 30000);
});

describe('Save .ork that throws (audit 2026-09-22)', () => {
  it('says the save failed, leaves the design unsaved, and rejects nothing', async () => {
    const rejections: unknown[] = [];
    const onRejection = (e: unknown) => { rejections.push(e); };
    process.on('unhandledRejection', onRejection);
    try {
      const host = await mountApp();
      await waitFor(starterStored, 'the starter motor to be autosaved');
      await type(input(host, 'Measured mass'), '34'); // work worth asking about
      vi.mocked(exportOrk).mockImplementationOnce(() => { throw new Error('writer gave up'); });
      await act(async () => { button(host, 'Save As / Export').click(); });
      await act(async () => { button(host, 'Save .ork — OpenRocket design').click(); });
      await settle(50);
      expect(document.body.textContent).toContain('Save .ork failed — nothing was written: writer gave up');
      expect(rejections).toEqual([]);
      // Not marked saved: ✕ New still asks.
      await act(async () => { button(host, '✕ New').click(); });
      expect(host.textContent).toContain('Start a new design?');
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  }, 30000);
});

describe('a Results panel that throws stays in its panel (audit 2026-09-22)', () => {
  it('the report says it could not be drawn; the app, the plots and the run table carry on', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportThrows = true;
    try {
      const host = await mountApp();
      await waitFor(starterStored, 'the starter motor to be autosaved');
      await act(async () => {
        [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
      });
      await waitFor(() => (host.textContent ?? '').includes('Saved simulations (1)'), 'the flight to be listed');
      expect(host.textContent).toContain('This flight\'s report could not be drawn.');
      expect(host.textContent).toContain('a stored run the report cannot read');
      // Not the whole app: the workspace tabs and the rest of the tab are still there.
      expect(host.textContent).not.toContain('Something went wrong');
      expect(host.querySelector('nav.workspace-tabs button[aria-current="page"]')).toBeTruthy();
      expect(button(host, 'Clear all')).toBeTruthy();
    } finally {
      reportThrows = false;
      errors.mockRestore();
    }
  }, 30000);
});

/**
 * AUTO DELAY THROUGH A SAVE .ork (seam review of audit 2026-09-22). A .ork has
 * no "Auto (optimal)", and a Save wrote the motor's provisional first-flight
 * delay, so the file reopened flying that, not what Auto flew. It now names
 * the delay the primary's newest flight of the design flew, and says when no
 * flight says what that is. An earlier manual flight still matches the motor-set
 * key, so use the delay evidence to distinguish that flight from Auto.
 */
describe('an Auto-delay motor saved as .ork', () => {
  it('is written at the delay its last flight flew, or said to be provisional', async () => {
    let probeSpy: { mockRestore: () => void } | undefined;
    const made = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      await mountApp();
      await waitFor(starterStored, 'the starter motor to be autosaved');
      await unmountAll();
      // Use the starter geometry and curve with a fixture's sold delays so
      // the manual, optimum and flown delays are distinguishable.
      const s = storedSession()!;
      const [mountId, starter] = Object.entries(s.mountMotors!)[0]!;
      const parent = findParent(s.tree, mountId);
      if (!parent || parent === 'stage') throw new Error('fixture motor needs a parent tube');
      parent.children!.push({ ...structuredClone(findNode(s.tree, mountId)!), id: 'auto-side', name: 'Second Auto mount' });
      // This is the app's persistence/export seam, not a kernel telemetry test.
      // Supply independent per-mount target evidence; the final normal flight
      // still uses the real artifact. autoDelayProbe.test.ts tests the bridge.
      const realSimulate = OrkRocket.prototype.simulate;
      probeSpy = vi.spyOn(OrkRocket.prototype, 'simulate').mockImplementation(function (this: OrkRocket, options) {
        return options?.delayProbe ? probeFlight([mountId, 'auto-side']) : realSimulate.call(this, options);
      });
      const row = { ...labelMotor('C6', 'Estes', 'auto-export-test-c6'), delays: '3,5,7,9' };
      const fixed = mountMotorFromDb(row, { ...starter.spec, ejectionDelay: 3 }, 3, starter.ignition);
      const rec = { ...fixed, meta: { ...fixed.meta, autoDelay: true } };
      const runs = () => JSON.parse(localStorage.getItem('online-openrocket.sim-runs.v1') ?? '[]') as
        { delayS: number; recommendedDelayS: number | null; delayResolution: DelayResolution }[];
      const launch = async (host: HTMLElement) => {
        await act(async () => {
          [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Launch')!.click();
        });
      };
      // First a flight at the fixed 3 s, before Auto is ticked.
      s.mountMotors = { [mountId]: fixed, 'auto-side': fixed };
      localStorage.setItem(SESSION_KEY, JSON.stringify(s));
      await launch(await mountApp());
      await waitFor(() => runs().length === 1, 'the fixed-delay flight to be saved');
      expect(runs()[0]!.delayS).toBe(3);
      await unmountAll();
      s.mountMotors = { [mountId]: rec, 'auto-side': rec };
      localStorage.setItem(SESSION_KEY, JSON.stringify(s));
      const host = await mountApp();
      await settle(600);
      const saveOrk = async () => {
        vi.mocked(exportOrk).mockClear();
        await act(async () => { button(host, 'Save As / Export').click(); });
        await act(async () => { button(host, 'Save .ork — OpenRocket design').click(); });
        await settle(50);
        const motors = vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0].motors!;
        return motors[mountId]!;
      };
      // No flight ON AUTO yet — the 3 s one flew another delay — so the
      // provisional delay, and the Save says so.
      const before = await saveOrk();
      expect(before.delay).toBe(rec.spec.ejectionDelay);
      expect(before.autoDelayFrom).toBe('provisional');
      expect(document.body.textContent).toContain(`it is saved at its provisional ${rec.spec.ejectionDelay} s`);
      // Auto uses the nearest sold delay on each mount and records the raw optimum.
      await launch(host);
      await waitFor(() => runs().length === 2, 'the flight to be saved');
      const [run] = runs();
      expect([run!.delayS, run!.recommendedDelayS]).toEqual([9, 9]);
      expect(run!.delayResolution.mounts.map((m) => [m.rawOptimum, m.flownDelay])).toEqual([[10, 9], [7, 7]]);
      const after = await saveOrk();
      expect(after.delay).toBe(run!.delayS);
      expect(after.autoDelayFrom).toBe('flown');
      const savedMotors = vi.mocked(exportOrk).mock.calls.filter(c => !c[0].forFingerprint).at(-1)![0].motors!;
      expect(savedMotors['auto-side']!.delay).toBe(7);
      expect(savedMotors['auto-side']!.autoDelayFrom).toBe('flown');
      expect(document.body.textContent).toContain(`it is saved at ${run!.delayS} s, the delay it flies on Auto`);
    } finally {
      probeSpy?.mockRestore();
      made.mockRestore();
      revoked.mockRestore();
    }
  }, 30000);
});

/**
 * A PAD MASS THE RESTORE MOVES (seam review of audit 2026-09-22). A session
 * saved with a pod's motor picked before the core's carries its weighed pad
 * mass on the pod's record; the core-first ranking moves it onto the core's
 * at restore (treeModel.padMassOntoRankedPrimary). The saved mark, stored over
 * the design before the move, then no longer matched, so a design the user
 * had saved read as unsaved — ✕ New asked, on every reload. And the notice
 * saying where the value went stayed up over ✕ New and over an opened file,
 * describing a rocket no longer on screen.
 */
describe('a pad mass the restore moves onto the core', () => {
  /** A session with a core mount and a two-pod set, both on the starter's C6, 0.3 kg weighed on `padOn`. */
  async function seedPodSession(padOn: 'pod' | 'core', inConfig = false): Promise<void> {
    localStorage.removeItem(SESSION_KEY);
    await mountApp();
    await waitFor(starterStored, 'the starter motor to be autosaved');
    await unmountAll();
    const s = storedSession()!;
    const [core, c6] = Object.entries(s.mountMotors!)[0]!;
    const stage = s.tree.components[0]!;
    const body = stage.children!.find((n) => n.type === 'bodytube')!;
    const pods = {
      type: 'podset', id: 'pods', name: 'Pods', instanceCount: 2, radiusOffset: 0.03,
      children: [{
        type: 'bodytube', id: 'podtube', name: 'Pod tube', length: 0.2, outerRadius: 0.012, thickness: 0.0004,
        children: [{ type: 'innertube', id: 'podmount', name: 'Pod MMT', length: 0.07, outerRadius: 0.0095, thickness: 0.0005, motorMount: true }],
      }],
    } as ComponentNode;
    const tree = { ...s.tree, components: [{ ...stage, children: stage.children!.map((n) => (n === body ? { ...body, children: [...body.children!, pods] } : n)) }] };
    // Pod picked first: its key comes first, which the old ranking made primary.
    const bare = { podmount: c6, [core]: c6 };
    const key = padMassSetKey(tree, bare);
    const onPod = { podmount: { ...c6, padMassKg: 0.3, padMassWeighedWith: key }, [core]: c6 };
    const onCore = { podmount: c6, [core]: { ...c6, padMassKg: 0.3, padMassWeighedWith: key } };
    // `inConfig`: the working set is the core-weighed one, and only a SECOND,
    // non-active flight configuration — as an opened .ork carries — holds `padOn`.
    const mountMotors = inConfig || padOn === 'core' ? onCore : onPod;
    const savedConfigs = inConfig
      ? [{ id: 'A', name: 'A', isDefault: true, motors: onCore }, { id: 'B', name: 'B', isDefault: false, motors: padOn === 'pod' ? onPod : onCore }]
      : s.savedConfigs ?? [];
    const activeConfigId = inConfig ? 'A' : s.activeConfigId ?? null;
    const saved = { ...s, tree, mountMotors, savedConfigs, activeConfigId };
    // Saved as the file on disk has it: the mark over exactly this design.
    const snapshot: DesignSnapshot = {
      tree, mountMotors, launch: s.launch, maxMotorLengthByStage: s.maxMotorLengthByStage ?? {},
      savedConfigs, activeConfigId, measured: s.measured!,
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...saved, savedMark: designFingerprint(snapshot), flownSinceSave: false }));
  }
  const MOVED = 'now sits under';
  /** Every notice in the bar — expanded, since the collapsed bar shows the lead one and a "+N". */
  const notices = async (host: HTMLElement): Promise<string> => {
    const toggle = host.querySelector<HTMLButtonElement>('.notice-toggle[aria-expanded="false"]');
    if (toggle) await act(async () => { toggle.click(); });
    return host.querySelector('[aria-label="Notices"]')?.textContent ?? '';
  };

  it('keeps a saved design saved, and the notice goes with ✕ New', async () => {
    // Control: nothing moves, nothing asks — the harness's mark is the App's own.
    await seedPodSession('core');
    let host = await mountApp();
    await settle(600);
    expect(host.textContent).not.toContain(MOVED);
    await act(async () => { button(host, '✕ New').click(); });
    expect(host.textContent).not.toContain('Start a new design?');
    await unmountAll();

    await seedPodSession('pod');
    host = await mountApp();
    await settle(600);
    expect(await notices(host)).toContain(MOVED);
    await act(async () => { button(host, '✕ New').click(); });
    expect(host.textContent).not.toContain('Start a new design?');
    // New replaced the design: the notice about the old one went with it.
    expect(await notices(host)).not.toContain(MOVED);
  }, 30000);

  it('keeps it saved when only another flight configuration had its pad mass moved', async () => {
    await seedPodSession('core', true);
    let host = await mountApp();
    await settle(600);
    await act(async () => { button(host, '✕ New').click(); });
    expect(host.textContent).not.toContain('Start a new design?');
    await unmountAll();
    await seedPodSession('pod', true);
    host = await mountApp();
    await settle(600);
    await act(async () => { button(host, '✕ New').click(); });
    expect(host.textContent).not.toContain('Start a new design?');
  }, 30000);

  it('the notice goes when a file is opened over it', async () => {
    await seedPodSession('pod');
    const host = await mountApp();
    await settle(600);
    expect(await notices(host)).toContain(MOVED);
    const file = new File([readFileSync(join(here, 'services/__fixtures__/rocksimTestRocket1.rkt'), 'utf8')], 'rocksimTestRocket1.rkt');
    const picker = input(host, 'Open a design file');
    Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    // Whether or not the design reads as saved (the case above), the file opens.
    const past = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Open without saving'));
    if (past) await act(async () => { past.click(); });
    await waitFor(() => (document.body.textContent ?? '').includes('FooBar Test'), 'the file to open');
    expect(await notices(host)).not.toContain(MOVED);
  }, 30000);
});


it('S3c-1 removes a redundant allowance from the flown tree and Undo restores it', async () => {
  await mountApp();
  await waitFor(starterStored, 'the starter session');
  await unmountAll();
  const s = storedSession()!;
  const bare = OrkRocket.buildTree(engineTree(s.tree)).staticInfo();
  const body = s.tree.components[0]!.children!.find((n) => n.type === 'bodytube')!;
  body.children ??= [];
  body.children.push({ type: 'masscomponent', id: 'redundant-allowance', name: 'Build allowance',
    mass: 0.06, length: 0.02, radius: 0.005, position: { method: 'top', offset: 0.1 } } as ComponentNode);
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ...s, measured: { massKg: bare.massEmpty, cgM: bare.cgEmpty } }));
  const host = await mountApp();
  const before = OrkRocket.buildTree(engineTree(s.tree)).staticInfo().massEmpty;
  await act(async () => { button(host, 'Remove Build allowance').click(); });
  await settle(600);
  expect(findNode(storedSession()!.tree, 'redundant-allowance')).toBeNull();
  const after = OrkRocket.buildTree(engineTree(storedSession()!.tree)).staticInfo().massEmpty;
  expect(before - after).toBeCloseTo(0.06, 9);
  expect(after).toBeCloseTo(bare.massEmpty, 9);
  await act(async () => { button(host, '↩ Undo').click(); });
  await settle(600);
  expect(findNode(storedSession()!.tree, 'redundant-allowance')).not.toBeNull();
  expect(OrkRocket.buildTree(engineTree(storedSession()!.tree)).staticInfo().massEmpty).toBeCloseTo(before, 9);
}, 30000);

it('ROUND3 clears stored shroud overrides through the tree and Undo restores them', async () => {
  await mountApp();
  await waitFor(starterStored, 'the starter session');
  await unmountAll();
  const s = storedSession()!;
  const body = s.tree.components[0]!.children!.find((n) => n.type === 'bodytube')!;
  body.children ??= [];
  const shroud = { type: 'fairing', id: 'legacy-shroud', name: 'Legacy shroud', mass: 0.03,
    overrideMass: 0.1, overrideCGX: 0.02, overrideCD: 0.5,
    overrideSubcomponentsMass: true, overrideSubcomponentsCG: true, overrideSubcomponentsCD: true } as ComponentNode;
  body.children.push(shroud);
  localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  const host = await mountApp();
  const row = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')]
    .find((el) => el.querySelector('.tree-label')?.textContent === 'Legacy shroud')!;
  expect(row).toBeDefined();
  await act(async () => { row.click(); });
  await act(async () => { button(host, 'Clear stored overrides').click(); });
  await settle(600);
  const cleared = findNode(storedSession()!.tree, shroud.id!)!;
  for (const key of ['overrideMass', 'overrideCGX', 'overrideCD',
    'overrideSubcomponentsMass', 'overrideSubcomponentsCG', 'overrideSubcomponentsCD']) {
    expect(cleared[key]).toBeUndefined();
  }
  expect(cleared['mass']).toBeCloseTo(0.03, 12);
  expect(host.textContent).not.toContain('Clear stored overrides');
  await act(async () => { button(host, '↩ Undo').click(); });
  await settle(600);
  expect(findNode(storedSession()!.tree, shroud.id!)).toMatchObject(shroud);
  expect(host.textContent).toContain('Clear stored overrides');
}, 30000);


it('uses preferred units in the camera-shroud conversion notice after file open', async () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ tourOff: true, units: IMPERIAL_UNITS }));
  const host = await mountApp();
  await waitFor(starterStored, 'starter motor');
  const tree: SessionState['tree'] = { name: 'Camera units', components: [{ type: 'stage', children: [{ type: 'bodytube',
    length: 0.3, outerRadius: 0.02, thickness: 0.001, children: [{ type: 'freeformfinset',
      name: 'Camera Shroud', finCount: 1, thickness: 0.025, crossSection: 'rounded', overrideMass: 0.05,
      points: [[0, 0], [0, 0.02], [0.08, 0.02], [0.08, 0]] }] }] }] };
  const xml = exportOrk({ name: 'Camera units', tree, launch: DEFAULT_CONDITIONS, motors: {} });
  const picker = input(host, 'Open a design file');
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File([xml], 'Camera.ork')] });
  await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
  const discard = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Open without saving'));
  if (discard) await act(async () => { discard.click(); });
  await waitFor(() => !!host.querySelector('[aria-label="Convert camera shrouds"]'), 'shroud conversion prompt');
  await act(async () => { button(host, 'Convert to camera shroud').click(); });
  expect(host.querySelector('[aria-label="Notices"]')!.textContent).toContain(
    '3.15 in [80 mm] × 0.984 in [25 mm] × 0.787 in [20 mm], 1.76 oz [50 g]');
}, 30000);
