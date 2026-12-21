import { strFromU8, unzipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import * as simReport from '../../app/src/services/simReport.js';
import { authenticatedWorker as worker } from './auth.testSupport.js';
import { bytesOf, orkOf } from './fixtures.testSupport.js';

it('BH-2 projects the plugged cause as a Caution apart from the deployment Danger', async () => {
  const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!)
    .replace(/<delay>[^<]+<\/delay>/, '<delay>none</delay>');
  const response = await worker.fetch(new Request('https://local/experimental/fly?filename=plugged.ork',
    { method: 'POST', body: orkOf(xml) }), {}, { waitUntil() {} });
  expect(response.status, await response.clone().text()).toBe(200);
  const out = await response.json() as {
    warnings: { key: string; message: string }[];
    notes: { flight: { level: string; text: string }[] };
  };
  expect(out.warnings).toContainEqual(expect.objectContaining({ key: 'PLUGGED_CHARGE_MISSING' }));
  expect(out.notes.flight.filter(note => note.text.includes('Parachute'))).toEqual(expect.arrayContaining([
    expect.objectContaining({ level: 'caution', text: expect.stringMatching(/plugged.*no ejection charge.*Parachute/i) }),
    expect.objectContaining({ level: 'warning', text: expect.stringMatching(/Parachute.*did not deploy/) }),
  ]));
}, 60_000);

it('keeps the flight response bytes identical with and without report type evidence', async () => {
  const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!)
    .replace(/<delay>[^<]+<\/delay>/, '<delay>none</delay>');
  const runFlight = async () => {
    const response = await worker.fetch(new Request('https://local/experimental/fly?filename=plugged.ork',
      { method: 'POST', body: orkOf(xml) }), {}, { waitUntil() {} });
    expect(response.status, await response.clone().text()).toBe(200);
    return response.text();
  };
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
  const build = simReport.buildSimRun;
  const spy = vi.spyOn(simReport, 'buildSimRun').mockImplementation(input => {
    const run = build(input);
    expect(run.commentTypes).toContain('plugged-recovery-consequence');
    delete run.commentTypes;
    return run;
  });
  try {
    const baseline = await runFlight();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(await runFlight()).toBe(baseline);
  } finally {
    spy.mockRestore();
    clock.mockRestore();
  }
}, 60_000);
