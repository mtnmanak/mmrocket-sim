import { strFromU8, unzipSync } from 'fflate';
import { afterEach, expect, it, vi } from 'vitest';
import { bytesOf, orkOf, timeCappedDescentBody } from './fixtures.testSupport.js';
import { authenticatedWorker as worker } from './auth.testSupport.js';

const injection = vi.hoisted(() => ({ enabled: true, boosterOnly: false, mainLanded: false, lateEvent: false, lateAbort: false,
  reClimb: false, reportedTime: 0,
  summary: { maxAltitude: 0, maxVelocity: 0, maxMachNumber: 0, flightTime: 0 } }));
afterEach(() => {
  injection.enabled = true;
  injection.boosterOnly = false;
  injection.lateEvent = false;
  injection.lateAbort = false;
  injection.reClimb = false;
});

// Keep the real import/build/flight response shape; isolate the summary's
// warning contract from kernel timing and local-only corpus availability.
vi.mock('../../app/src/headless/index.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../app/src/headless/index.js')>();
  return { ...real, simulateFile: async (...args: Parameters<typeof real.simulateFile>) => {
    const out = await real.simulateFile(...args);
    injection.mainLanded = out.result.events.some(e => e.type === 'GROUND_HIT');
    injection.summary = out.result.summary;
    injection.reportedTime = out.run.totalFlightTime;
    if (injection.lateEvent) {
      const time = injection.reportedTime + 7;
      out.result = { ...out.result, summary: { ...out.result.summary, flightTime: time },
        events: out.result.events.map(event => event.type === 'IGNITION' ? { ...event, time } : event) };
    }
    if (injection.lateAbort) {
      const ground = out.result.events.find(event => event.type === 'GROUND_HIT')!;
      out.result = { ...out.result, events: [...out.result.events,
        { type: 'SIM_ABORT', time: ground.time + 0.5, cause: 'DEPLOY_UNDER_THRUST' }] };
    }
    if (injection.reClimb) {
      const { series } = out.result;
      out.result = { ...out.result, events: [
        ...out.result.events.filter(event => event.type !== 'GROUND_HIT' && event.type !== 'SIMULATION_END'),
        { type: 'SIMULATION_END', time: series.time.at(-1)! },
      ], series: { ...series, altitude: [...series.altitude.slice(0, -1), out.result.summary.maxAltitude + 1],
        Vz: [...series['Vz']!.slice(0, -1), 1] } };
    }
    if (injection.enabled) out.run = { ...out.run, simWarnings: [{ key: 'INCOMPLETE_FLIGHT', priority: 'HIGH',
      message: injection.boosterOnly ? 'The booster stage\'s flight is incomplete; its landing rate is unavailable.'
        : 'The flight is incomplete; landing rate and landing drift are unavailable.' }] };
    return out;
  } };
});

it('preserves the completed main flight numbers when only a booster warning makes the run incomplete', async () => {
  injection.boosterOnly = true;
  const response = await worker.fetch(new Request('http://local/experimental/fly?filename=booster-warning.ork',
    { method: 'POST', body: bytesOf('reference.ork') }), {}, { waitUntil() {} });
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(injection.mainLanded).toBe(true);
  expect(result).toMatchObject({ outcome: 'incomplete', partial: true, aborts: [],
    mainFlightEvents: { apogee: true, landing: true },
    apogeeM: injection.summary.maxAltitude, maxVelocityMs: injection.summary.maxVelocity,
    maxMach: injection.summary.maxMachNumber, flightTimeS: injection.reportedTime });
  expect(result.warnings[0].message).toContain('booster');
});

it('Dec21:BX-8 and Dec21:S7a-b1 report the recorded duration and in-flight motors', async () => {
  injection.enabled = false;
  injection.lateEvent = true;
  const response = await worker.fetch(new Request('http://local/experimental/fly?filename=late-event.ork',
    { method: 'POST', body: bytesOf('reference.ork') }), {}, { waitUntil() {} });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ flightTimeS: injection.reportedTime, motors: [] });
});

it('BX26-11 reports completion when the abort follows touchdown', async () => {
  injection.enabled = false;
  injection.lateAbort = true;
  const response = await worker.fetch(new Request('http://local/experimental/fly?filename=late-abort.ork',
    { method: 'POST', body: bytesOf('reference.ork') }), {}, { waitUntil() {} });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ outcome: 'completed', partial: false, aborts: [],
    apogeeM: injection.summary.maxAltitude, flightTimeS: injection.reportedTime });
});

it('S7a-5 says that a second-climb cutoff height is not the apogee', async () => {
  injection.reClimb = true;
  const response = await worker.fetch(new Request('http://local/experimental/fly?filename=re-climb.ork',
    { method: 'POST', body: bytesOf('reference.ork') }), {}, { waitUntil() {} });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ outcome: 'incomplete', partial: true, apogeeM: injection.summary.maxAltitude,
    notes: { flight: expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining('not the apogee') })]) } });
});

it.each([
  ['reference.ork', 'completed', false, { apogee: true, landing: true }],
  ['TubeFins2.rkt', 'completed', false, { apogee: true, landing: true }],
  ['Show-off.CDX1', 'aborted', true, { apogee: true, landing: false }],
] as const)('reports the independent expected outcome and main-flight events for %s', async (name, outcome, partial, mainFlightEvents) => {
  injection.enabled = false;
  const response = await worker.fetch(new Request(`http://local/experimental/fly?filename=${name}`,
    { method: 'POST', body: bytesOf(name) }), {}, { waitUntil() {} });
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({ outcome, partial, mainFlightEvents });
});

it('S8a-1 reports no apogee when the main flight aborts during the climb', async () => {
  injection.enabled = false;
  const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!)
    .replace('<deployevent>ejection</deployevent>', '<deployevent>launch</deployevent>')
    .replace('<deploydelay>0.0</deploydelay>', '<deploydelay>0.25</deploydelay>');
  const response = await worker.fetch(new Request('http://local/experimental/fly?filename=early-deploy.ork',
    { method: 'POST', body: Uint8Array.from(orkOf(xml)) }), {}, { waitUntil() {} });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = await response.json();
  expect(result).toMatchObject({ outcome: 'aborted', partial: true, aborts: [{ reason: 'DEPLOY_UNDER_THRUST' }] });
  expect(result.mainFlightEvents).toEqual({ apogee: false, landing: false });
});

it('honors incomplete-flight warnings without inventing an abort event', async () => {
  const response = await worker.fetch(new Request('http://local/experimental/fly?filename=slow-descent.ork',
    { method: 'POST', body: bytesOf('reference.ork') }), {}, { waitUntil() {} });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = await response.json() as {
    warnings: { key: string }[]; aborts: unknown[]; outcome: string; partial: boolean;
  };
  expect(result.warnings.some(w => w.key === 'INCOMPLETE_FLIGHT'), JSON.stringify(result)).toBe(true);
  expect(result.aborts).toEqual([]);
  expect(result.outcome).toBe('incomplete');
  expect(result.partial).toBe(true);
});

it('Dec21:S5a-2 reports a real 1,200 s cutoff at the last sample', async () => {
  injection.enabled = false;
  const response = await worker.fetch(new Request('http://local/experimental/fly?filename=slow-descent.ork',
    { method: 'POST', body: Uint8Array.from(timeCappedDescentBody()) }), {}, { waitUntil() {} });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = await response.json() as {
    warnings: { key: string; message: string }[]; aborts: unknown[]; outcome: string; partial: boolean; flightTimeS: number;
    mainFlightEvents: { apogee: boolean; landing: boolean };
  };
  expect(result.aborts).toEqual([]);
  expect(result.flightTimeS).toBeCloseTo(1200, 0);
  expect(result.outcome).toBe('incomplete');
  expect(result.partial).toBe(true);
  expect(result.mainFlightEvents).toEqual({ apogee: true, landing: false });
  const warning = result.warnings.find(w => w.key === 'INCOMPLETE_FLIGHT')!;
  const quotedTime = Number(/T\+(\d+\.\d+) s/.exec(warning.message)![1]);
  // The note rounds the same last sample to hundredths; no fixed kernel float.
  expect(Math.abs(quotedTime - result.flightTimeS)).toBeLessThanOrEqual(0.005);
}, 180_000);
