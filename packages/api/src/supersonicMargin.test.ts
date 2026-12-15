import { expect, it, vi } from 'vitest';
import { authenticatedWorker as worker } from './auth.testSupport.js';
import { bytesOf } from './fixtures.testSupport.js';

// Keep the real upload, Kbf stamp, report construction and HTTP projection.
vi.mock('../../app/src/services/flightRunner.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../app/src/services/flightRunner.js')>();
  return { ...real, flyLaunch: async (...args: Parameters<typeof real.flyLaunch>) => {
    const flight = await real.flyLaunch(...args);
    const { events, series, summary } = flight.result;
    const guideExit = events.find(event => event.type === 'LAUNCHROD')!.time;
    const apogee = events.find(event => event.type === 'APOGEE')!.time;
    const i = series.time.findIndex(time => time > guideExit && time < apogee);
    expect(i).toBeGreaterThanOrEqual(0);
    summary.maxMachNumber = 2.5;
    series.mach[i] = 2.5;
    series.stability[i] = 0.5;
    return flight;
  } };
});

it.each([
  ['', 'Rogers Modified Barrowman (Kbf)'],
  ['&aero=eb', 'Classic Extended Barrowman'],
])('193(b) names the flown classic model in the Mach cautions (%s)', async (query, name) => {
  const response = await worker.fetch(new Request(`https://local/experimental/fly?filename=reference.ork${query}`,
    { method: 'POST', body: bytesOf('reference.ork') }), {}, { waitUntil() {} });
  expect(response.status, await response.clone().text()).toBe(200);
  const out = await response.json() as {
    maxMach: number;
    notes: { flight: { level: string; text: string }[] };
  };
  expect(out.maxMach).toBe(2.5);
  expect(out.notes.flight).toContainEqual({ level: 'caution',
    text: expect.stringContaining(`Stability margin fell to 0.50 cal at Mach 2.50. Above about Mach 2 the ${name} model`) });
  expect(out.notes.flight.map(note => note.text)).toContainEqual(expect.stringContaining(`Flight reaches Mach 2.50 on the ${name} model`));
}, 60_000);
