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

it('193(b) projects the Kbf margin caution into notes.flight', async () => {
  const response = await worker.fetch(new Request('https://local/experimental/fly?filename=reference.ork',
    { method: 'POST', body: bytesOf('reference.ork') }), {}, { waitUntil() {} });
  expect(response.status, await response.clone().text()).toBe(200);
  const out = await response.json() as {
    maxMach: number;
    notes: { flight: { level: string; text: string }[] };
  };
  expect(out.maxMach).toBe(2.5);
  expect(out.notes.flight).toContainEqual({
    level: 'caution',
    text: expect.stringMatching(/^Stability margin fell to 0\.50 cal at Mach 2\.50\. Above about Mach 2 the Rogers Modified Barrowman \(Kbf\) model/),
  });
}, 60_000);
