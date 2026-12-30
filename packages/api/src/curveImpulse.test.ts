import { expect, it } from 'vitest';
import { authenticatedWorker as worker } from './auth.testSupport.js';
import { MOTOR_DB } from '../../app/src/services/motorDb.js';
import { bundledOnlyFetchSpec, bundledSimFiles, defaultDelay, type RepairedMotorSpec } from '../../app/src/services/thrustcurve.js';
import { defaultTree, motorMounts } from '../../app/src/tree/treeModel.js';
import { exportOrk } from '../../app/src/services/orkFile.js';
import { simulateFile } from '../../app/src/services/simulateFile.js';

async function scaledCatalogueMotor() {
  for (const motor of MOTOR_DB.filter(row => row.diameter === 18 && row.impulseClass === 'C')) {
    const delay = defaultDelay(motor);
    if (delay === null || !Number.isFinite(delay) || !(await bundledSimFiles(motor.motorId)).length) continue;
    if ((await bundledOnlyFetchSpec(motor, delay)).curveScale) return { motor, delay };
  }
  throw new Error('Expected a shipped 18 mm C motor whose curve scales');
}

it('flies the same scaled motor as the app and honours the choice in the upload', async () => {
  const { motor, delay } = await scaledCatalogueMotor();
  const tree = defaultTree();
  const mount = motorMounts(tree)[0]!;
  const appFlights = [];
  const appFingerprints = [];
  for (const asFiled of [false, true]) {
    const xml = exportOrk({ name: 'Catalogue curve policy', tree, motors: { [mount.id!]: {
      designation: motor.designation, manufacturer: motor.manufacturerAbbrev,
      diameter: motor.diameter / 1000, length: motor.length / 1000, delay,
      ...(asFiled ? { curveAsFiled: true } : {}),
    } } });
    const bytes = new TextEncoder().encode(xml);
    const app = await simulateFile(bytes, 'scale.ork', {
      aero: { aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false }, network: 'allow',
    });
    const loaded = Object.values(app.state.mountMotors)[0]!.spec as RepairedMotorSpec;
    expect(loaded.curveAsFiled === true).toBe(asFiled);
    expect(Boolean(loaded.curveScale)).toBe(!asFiled);
    appFlights.push(app.result.summary.maxAltitude);
    const fingerprint = app.run.designFingerprint;
    expect(fingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
    appFingerprints.push(fingerprint);
    const response = await worker.fetch(new Request('http://local/experimental/fly?filename=scale.ork&aero=eb',
      { method: 'POST', body: bytes }), undefined, { waitUntil: () => {} });
    expect(response.status, await response.clone().text()).toBe(200);
    const result = await response.json() as { apogeeM: number; maxVelocityMs: number };
    expect(result.apogeeM).toBeCloseTo(app.result.summary.maxAltitude, 6);
    expect(result.maxVelocityMs).toBeCloseTo(app.result.summary.maxVelocity, 6);
    const description = await worker.fetch(new Request('http://local/describe?filename=scale.ork&aero=eb',
      { method: 'POST', body: bytes }), undefined, { waitUntil: () => {} });
    expect(description.status, await description.clone().text()).toBe(200);
    const described = await description.json() as { analysis: { sourceDesignFingerprint: string } };
    expect(described.analysis.sourceDesignFingerprint).toBe(fingerprint);
  }
  expect(appFlights[0]).not.toBeCloseTo(appFlights[1]!, 2);
  expect(appFingerprints[0]).not.toBe(appFingerprints[1]);
}, 30_000);
