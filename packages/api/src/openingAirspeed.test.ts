import { expect, it, vi } from 'vitest';
import { bytesOf } from './fixtures.testSupport.js';
import { authenticatedWorker as worker } from './auth.testSupport.js';

const scenario = vi.hoisted(() => ({ sound: true, grade: '' as boolean | string, speed: 0 }));

// Keep the real summary API request and response; supply a wind/deployment
// sample whose airspeed and ground speed straddle the opening threshold.
vi.mock('../../app/src/headless/index.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../app/src/headless/index.js')>();
  const { buildSimRun } = await import('../../app/src/services/simReport.js');
  const { DEFAULT_CONDITIONS } = await import('../../app/src/services/launchConditions.js');
  const { testMotor } = await import('../../app/src/services/autoDelay.testSupport.js');
  return { ...real, simulateFile: async (...args: Parameters<typeof real.simulateFile>) => {
    expect(args[2]?.reportSeries).toBe('summary');
    const out = await real.simulateFile(...args);
    // This must be the rebuilt kernel's real summary column. Removing Vs
    // from SUMMARY_SYMBOL_TYPES must fail before any test sample is changed.
    const soundSpeed = out.result.series['Vs'];
    expect(soundSpeed).toHaveLength(out.result.series.time.length);
    expect(soundSpeed!.every(v => v !== null && Number.isFinite(v) && v > 0)).toBe(true);
    out.result.series.velocity = out.result.series.time.map(() => 18);
    out.result.series.mach = soundSpeed!.map(v => 23 / v!);
    if (!scenario.sound) delete out.result.series['Vs'];
    out.run = buildSimRun({ result: out.result, info: out.build.info, motor: testMotor().spec,
      launch: DEFAULT_CONDITIONS, rocketName: 'Wind case', execMs: 1 });
    scenario.grade = out.run.deployments[0]!.openingOk!;
    scenario.speed = out.run.deployments[0]!.velocityAtDeployment!;
    return out;
  } };
});

it('A25:4-1 returns the shared airspeed opening grade and note, with legacy fallback', async () => {
  for (const sound of [false, true]) {
    scenario.sound = sound;
    const response = await worker.fetch(new Request('https://local/experimental/fly?filename=wind.ork',
      { method: 'POST', body: bytesOf('reference.ork') }), {}, { waitUntil() {} });
    expect(response.status).toBe(200);
    const out = await response.json() as { notes: { flight: { text: string }[] } };
    expect(scenario.speed).toBeCloseTo(sound ? 23 : 18, 10);
    expect(scenario.grade).toBe(sound ? 'caution' : true);
    expect(out.notes.flight.some(n => /fast opening/.test(n.text))).toBe(sound);
  }
}, 60_000);
