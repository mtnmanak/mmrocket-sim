import { expect, it, vi } from 'vitest';
import { OrkRocket } from '@online-openrocket/engine';
import { effectiveAero, prefsForAeroChoice } from '../../app/src/prefs/aeroChoice.js';
import { DEFAULT_PREFS } from '../../app/src/prefs/preferences.js';
import { buildDesign, KERNEL_HANDLES } from '../../app/src/services/buildDesign.js';
import { designCdOf } from '../../app/src/services/designCd.js';
import { currentSetKeyOf } from '../../app/src/services/designDerivation.js';
import { resolveFlightState } from '../../app/src/services/flightState.js';
import { DEFAULT_CONDITIONS } from '../../app/src/services/launchConditions.js';
import { exportOrk } from '../../app/src/services/orkFile.js';
import { simulateDesign, withKernel } from '../../app/src/services/simulateDesign.js';
import { openHeadlessDesign, planHeadlessImport } from '../../app/src/services/simulateFile.js';
import { shownCp } from '../../app/src/services/simReport.js';
import { authenticatedWorker, TEST_KEY, TEST_KEYS } from './auth.testSupport.js';
import { bytesOf, orkOf, stampOf } from './fixtures.testSupport.js';
import { worker } from './index.js';

const ctx = { waitUntil() {} };
const reference = 'reference.ork';
const fast = 'Wildman_Mach 2 this one.CDX1';
const cases = [
  ['kbf', 'classic', 'kbf', true],
  ['eb', 'classic', 'eb', false],
  ['supersonic', 'supersonic', 'supersonic', false],
  ['hybrid', 'hybrid', 'hybrid', true],
  ['auto', 'auto-supersonic', 'supersonic', false],
] as const;
const upload = (route: string, filename: string, query: string, body = bytesOf(filename)) =>
  authenticatedWorker.fetch(new Request(`http://local/${route}?filename=${encodeURIComponent(filename)}${query}`,
    { method: 'POST', body }), undefined, ctx);
const preference = (choice: typeof cases[number][0]) => ({
  ...effectiveAero({ ...DEFAULT_PREFS, ...prefsForAeroChoice(choice) }, null), autoSupersonic: false,
});
const close = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1e-10 * Math.max(1, Math.abs(expected)));

it.each(cases)('flies %s like a first app Launch with that preference', async (choice, stamp, flown, rogersKbf) => {
  const body = bytesOf(fast);
  const aero = preference(choice);
  const imported = await openHeadlessDesign(body, fast, { aero });
  const { snapshot } = await planHeadlessImport(imported);
  // Use the same integration controls as the API. The public API floors the
  // step and supplies its own time limit regardless of the uploaded settings.
  const app = await simulateDesign({ ...snapshot, launch: { ...snapshot.launch, maxFlightTimeS: 1200 } },
    { aero, minTimeStepS: 0.05, reportSeries: 'summary' });
  const response = await upload('experimental/fly', fast, `&aero=${choice}`, body);
  expect(response.status, await response.clone().text()).toBe(200);
  const actual = await response.json();
  expect(app.run.aeroModel).toBe(stamp);
  expect(app.run.rogersKbf).toBe(rogersKbf);
  expect(actual.analysis).toEqual({ aeroModel: app.run.aeroModel, aeroRequested: choice, aeroFlown: flown, rogersKbf,
    physicsRevision: app.run.physicsRevision });
  close(actual.apogeeM, app.result.summary.maxAltitude);
  close(actual.maxVelocityMs, app.result.summary.maxVelocity);
  close(actual.maxMach, app.result.summary.maxMachNumber);
}, 60_000);

it('reports the model Auto used below the upgrade threshold and in a RASAero import note', async () => {
  const filename = 'Show-off.CDX1';
  const response = await upload('experimental/fly', filename, '&aero=auto');
  expect(response.status, await response.clone().text()).toBe(200);
  const out = await response.json();
  expect(out.analysis).toMatchObject({ aeroRequested: 'auto', aeroModel: 'classic', aeroFlown: 'kbf', rogersKbf: true });
  expect(out.notes.import.text).toContain('The API used Rogers Modified Barrowman (Kbf).');
});

it('names Kbf in the dry RASAero Auto note and omits the caution for EB', async () => {
  const filename = 'Show-off.CDX1';
  const auto = await upload('describe', filename, '&aero=auto');
  expect(auto.status, await auto.clone().text()).toBe(200);
  const autoNote = (await auto.json()).notes.import.text;
  expect(autoNote).toContain('The file’s author turned Modified Barrowman off.');
  expect(autoNote).toContain('The API used Rogers Modified Barrowman (Kbf).');

  const eb = await upload('describe', filename, '&aero=eb');
  expect(eb.status, await eb.clone().text()).toBe(200);
  expect((await eb.json()).notes.import.text).not.toContain('The file’s author turned Modified Barrowman off.');
});

it('records the Auto upgrade and names Supersonic even when the reported Mach is below 0.9', async () => {
  const body = new TextEncoder().encode(new TextDecoder().decode(bytesOf(fast))
    .replace('<ModifiedBarrowman>True</ModifiedBarrowman>', '<ModifiedBarrowman>False</ModifiedBarrowman>'));
  const simulate = OrkRocket.prototype.simulate;
  const flight = vi.spyOn(OrkRocket.prototype, 'simulate').mockImplementation(function (this: OrkRocket, options) {
    const result = simulate.call(this, options);
    if (!options?.delayProbe) result.summary.maxMachNumber = options?.delayProbe === false ? 0.85 : 1.10;
    return result;
  });
  const response = await upload('experimental/fly', fast, '&aero=auto', body).finally(() => flight.mockRestore());
  expect(response.status, await response.clone().text()).toBe(200);
  const out = await response.json();
  expect(out.maxMach).toBe(0.85);
  expect(out.analysis).toMatchObject({ aeroRequested: 'auto', aeroModel: 'auto-supersonic', aeroFlown: 'supersonic', rogersKbf: false });
  expect(out.notes.import.text).toContain('The API used Supersonic.');
}, 60_000);

it('can choose Supersonic when Auto in the app honors a short stored flight limit', async () => {
  const aero = preference('auto');
  const imported = await openHeadlessDesign(bytesOf(fast), fast, { aero });
  const filename = 'short-flight.ork';
  const body = orkOf(exportOrk({ name: imported.name, tree: imported.tree, motors: imported.motors,
    configs: imported.configs, activeConfigId: imported.chosenConfigId,
    launch: { ...DEFAULT_CONDITIONS, ...imported.launch, timeStepS: 0.05, maxFlightTimeS: 1 } }));
  const { snapshot } = await planHeadlessImport(await openHeadlessDesign(body, filename, { aero }));
  expect(snapshot.launch.maxFlightTimeS).toBe(1);
  const app = await simulateDesign(snapshot, { aero });
  expect(app.run).toMatchObject({ aeroModel: 'classic', rogersKbf: true });

  const response = await upload('experimental/fly', filename, '&aero=auto', body);
  expect(response.status, await response.clone().text()).toBe(200);
  const out = await response.json();
  expect(out.analysis).toMatchObject({ aeroRequested: 'auto', aeroModel: 'auto-supersonic', aeroFlown: 'supersonic', rogersKbf: false });
  expect(out.notes.import.text).toContain('This API overrides the file\'s Maximum flight time; flown at 1200 s.');
}, 60_000);

it('scopes dry analysis fingerprints and keeps the same share link across models', async () => {
  const body = bytesOf(reference);
  const defaultResponse = await upload('describe', reference, '', body);
  expect(defaultResponse.status).toBe(200);
  const original = await defaultResponse.json();
  expect(original.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
  for (const [choice, stamp, flown, rogersKbf] of cases) {
    const response = await upload('describe', reference, `&aero=${choice}`, body);
    expect(response.status).toBe(200);
    const out = await response.json();
    // Auto does not run a Mach probe when calculating the dry figures.
    expect(out.analysis).toMatchObject({ aeroModel: choice === 'auto' ? 'classic' : stamp,
      aeroRequested: choice, aeroFlown: choice === 'auto' ? 'kbf' : flown,
      rogersKbf: choice === 'auto' || rogersKbf, sourceDesignFingerprint: original.designFingerprint });
    expect(out.designFingerprint).toBe(choice === 'kbf' ? original.designFingerprint : `aero:${choice}:${original.designFingerprint}`);
    expect(out.link).toBe(original.link);
    expect(out.fragment).toBe(original.fragment);
    if (choice === 'kbf') expect(out).toEqual(original);
    if (choice === 'eb') expect(out.analysis.cdEstimate.value).not.toBe(original.analysis.cdEstimate.value);
    if (choice === 'auto') {
      close(out.analysis.cpM, original.analysis.cpM);
      close(out.analysis.cdEstimate.value, original.analysis.cdEstimate.value);
    }
  }
}, 60_000);

it.each(['supersonic', 'hybrid'] as const)('builds dry %s analysis with the selected kernel model', async choice => {
  const body = bytesOf(fast);
  const imported = await openHeadlessDesign(body, fast, { network: 'forbid' });
  const { snapshot } = await planHeadlessImport(imported, { network: 'forbid' });
  const { tree } = resolveFlightState(snapshot.tree, snapshot.savedConfigs, snapshot.activeConfigId,
    snapshot.detachedOverrides ?? {}, {});
  const expected = await withKernel(() => {
    // Set the app builder's flags directly, independently of the describe service's mapping.
    const built = buildDesign({ tree, assigned: [], kbf: choice === 'hybrid',
      supersonic: choice === 'supersonic', hybrid: choice === 'hybrid',
      measuredDryMassKg: snapshot.measured.massKg, primaryMountId: null, currentSetKey: currentSetKeyOf(tree, []),
    }, KERNEL_HANDLES);
    if ('error' in built) throw new Error(built.error);
    try {
      const cd = designCdOf(built.rocket);
      if (cd === null) throw new Error('The dry fixture has no reference Cd');
      return { cp: shownCp(built.info), cd };
    } finally {
      built.rocket.release();
    }
  });
  if (choice === 'supersonic') {
    const kbf = await upload('describe', fast, '&aero=kbf', body);
    expect(kbf.status).toBe(200);
    const { analysis } = await kbf.json();
    expect(Math.abs(analysis.cpM - expected.cp)).toBeGreaterThan(1e-10);
    expect(Math.abs(analysis.cdEstimate.value - expected.cd)).toBeGreaterThan(1e-10);
  }

  const setHybrid = vi.spyOn(OrkRocket.prototype, 'setHybridAero');
  const dragSweep = vi.spyOn(OrkRocket.prototype, 'dragSweep');
  try {
    const response = await upload('describe', fast, `&aero=${choice}`, body);
    expect(response.status, await response.clone().text()).toBe(200);
    const { analysis } = await response.json();
    close(analysis.cpM, expected.cp);
    close(analysis.cdEstimate.value, expected.cd);
    if (choice === 'hybrid') {
      expect(dragSweep).toHaveBeenCalledTimes(1);
      const [dryHandle] = dragSweep.mock.contexts;
      expect(setHybrid.mock.calls.some(([enabled], i) => enabled && setHybrid.mock.contexts[i] === dryHandle)).toBe(true);
    }
  } finally {
    dragSweep.mockRestore();
    setHybrid.mockRestore();
  }
});

it('keeps the omitted model equivalent to explicit Kbf on the fly route', async () => {
  async function withoutTiming(query: string) {
    const response = await upload('experimental/fly', reference, query);
    expect(response.status).toBe(200);
    const { timing: _timing, ...payload } = await response.json();
    return payload;
  }
  const original = await withoutTiming('');
  expect(original.analysis).toMatchObject({ aeroRequested: 'kbf', aeroModel: 'classic', aeroFlown: 'kbf', rogersKbf: true });
  expect(await withoutTiming('&aero=kbf')).toEqual(original);
});

it.each(['describe', 'experimental/fly'])('rejects unknown and repeated aero values on %s', async route => {
  const health = await (await authenticatedWorker.fetch(new Request('http://local/health'), undefined, ctx)).json();
  for (const query of ['&aero=classic', '&aero=', '&aero', '&aero=KBF', '&aero=auto-supersonic',
    '&aero=kbf&aero=kbf', '&aero=kbf&aero=eb', '&aero=%20eb', '&aero=eb%20', '&aero=+eb', '&aero=eb&%61ero=eb', '&aero=%2565%2562']) {
    const response = await upload(route, reference, query);
    expect(response.status, query).toBe(400);
    const body = await response.json();
    expect(body).toEqual({ error: { code: 'INVALID_AERO', message: expect.stringContaining('kbf, eb, supersonic, hybrid, auto') }, ...stampOf(health) });
  }
});

it.each(['describe', 'experimental/fly'])('decodes the aero value once on %s', async route => {
  const response = await upload(route, reference, '&aero=%65b');
  expect(response.status).toBe(200);
  expect((await response.json()).analysis).toMatchObject({ aeroRequested: 'eb', aeroFlown: 'eb' });
});

it('charges only the shared per-key work and refusal buckets across models', async () => {
  const limit = vi.fn((_input: { key: string }) => Promise.resolve({ success: true }));
  const env = { API_KEYS: TEST_KEYS, RATE_LIMITER: { limit } };
  async function request(route: string, suffix: string, filename = '&filename=rocket.ork') {
    limit.mockClear();
    const response = await worker.fetch(new Request(`http://local/${route}?aero=${suffix}${filename}`, {
      method: 'POST', body: 'invalid file', headers: { Authorization: `Bearer ${TEST_KEY}` },
    }), env, ctx);
    const body = await response.json();
    return { status: response.status, code: body.error.code, keys: limit.mock.calls.map(([{ key }]) => key) };
  }
  expect(await request('experimental/fly', 'hybrid')).toEqual({ status: 400, code: 'INVALID_FILE', keys: ['test'] });
  expect(await request('describe', 'eb')).toEqual({ status: 400, code: 'INVALID_FILE', keys: ['test'] });
  expect(await request('describe', 'auto', '')).toEqual({ status: 400, code: 'FILENAME_REQUIRED', keys: ['refused:test'] });
  expect(await request('experimental/fly', 'kbf')).toEqual({ status: 400, code: 'INVALID_FILE', keys: ['test'] });
  expect(await request('describe', 'classic')).toEqual({ status: 400, code: 'INVALID_AERO', keys: ['refused:test'] });
  limit.mockResolvedValue({ success: false });
  expect(await request('describe', 'supersonic')).toEqual({ status: 429, code: 'RATE_LIMITED', keys: ['test'] });
  for (const route of ['describe', 'experimental/fly']) {
    expect(await request(route, 'classic')).toEqual({ status: 429, code: 'RATE_LIMITED', keys: ['refused:test'] });
  }
});
