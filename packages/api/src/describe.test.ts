import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { unstable_startWorker } from 'wrangler';
import {
  APP_VERSION, CURVES_GENERATED, MOTORS_GENERATED, describeFile, jsXmlParser, motorMounts, setXmlParser, type DescribeFileResult,
} from '../../app/src/headless/index.js';
import { decodeShareFragment, MAX_INFLATED_BYTES, SHARE_TOO_LARGE_ERROR_NAME } from '../../app/src/services/shareLink.js';
import { KERNEL_HANDLES } from '../../app/src/services/buildDesign.js';
import { motorFreeOrk, motorFreeProjection } from '../../app/src/services/describeFile.js';
import { motorLinkParams } from '../../app/src/services/motorLink.js';
import { exportOrk, importOrk } from '../../app/src/services/orkFile.js';
import { MOTOR_DB } from '../../app/src/services/motorDb.js';
import { delayOptions } from '../../app/src/services/motorDelayPolicy.js';
import { bundleHasCurve } from '../../app/src/services/thrustcurve.js';
import { withKernel } from '../../app/src/services/simulateDesign.js';
import { openHeadlessDesign, planHeadlessImport } from '../../app/src/services/simulateFile.js';
import { engineTree } from '../../app/src/tree/treeModel.js';
import { displayEcho } from './filenameEcho.js';
import { warningName } from './fileStrings.js';
import { API_XML_LIMITS } from './xmlLimits.js';
import { autoBody, bytesOf, clusterBody, orkOf, rktWithMotor, stampOf, unbundledDigestCase } from './fixtures.testSupport.js';

/**
 * V1: POST /describe in real local workerd. Compare against a fresh Node
 * describeFile for cross-runtime parity and read the kernel directly for
 * the single mount's aft station.
 */
type LocalWorker = Awaited<ReturnType<typeof unstable_startWorker>>;
type Described = Omit<DescribeFileResult, 'fragment'> & {
  api: string; appVersion: string; fragment: string; link: string;
  engine: { openRocket: string; appVersion: string }; catalogue: { motorsGenerated: string; curvesGenerated: string };
};
const APP_URL = 'https://mmrsim.mountainmanrockets.com';
const FIXTURES = [['reference.ork', 'ork'], ['rocksimTestRocket1.rkt', 'rkt'], ['Show-off.CDX1', 'cdx1']] as const;
let normal: LocalWorker | undefined;
let trapped: LocalWorker | undefined;
/** /health's own stamp keys: every error body carries them beside `error`. */
let STAMP: ReturnType<typeof stampOf>;

async function startWorkers() {
  process.env['WRANGLER_SEND_METRICS'] = 'false';
  process.env['WRANGLER_HIDE_BANNER'] = 'true';
  process.env['CLOUDFLARE_CF_FETCH_ENABLED'] = 'false';
  process.env['WRANGLER_LOG_PATH'] = fileURLToPath(new URL('../.wrangler/test.log', import.meta.url));
  process.env['XDG_CONFIG_HOME'] = fileURLToPath(new URL('../.wrangler/config', import.meta.url));
  const { unstable_startWorker: start } = await import('wrangler');
  const options = {
    config: fileURLToPath(new URL('../wrangler.toml', import.meta.url)),
    entrypoint: fileURLToPath(new URL('./authenticatedWorker.testSupport.ts', import.meta.url)),
    dev: { remote: false, persist: false, watch: false, inspector: false,
      server: { hostname: '127.0.0.1', port: 0 }, logLevel: 'error' },
  };
  normal = await start(options);
  await normal.ready;
  trapped = await start({ ...options,
    entrypoint: fileURLToPath(new URL('./trappedWorker.testSupport.ts', import.meta.url)) });
  await trapped.ready;
  STAMP = stampOf(await (await normal.fetch('http://local/health')).json());
  setXmlParser(jsXmlParser);
}

const post = (worker: LocalWorker, name: string, body: Uint8Array | string, query = '') =>
  worker.fetch(`http://local/describe?filename=${encodeURIComponent(name)}${query}`, { method: 'POST', body });
async function described(worker: LocalWorker, name: string, body: Uint8Array, query = ''): Promise<Described> {
  const response = await post(worker, name, body, query);
  expect(response.status, await response.clone().text()).toBe(200);
  expect(response.headers.get('content-type')).toContain('application/json');
  return await response.json() as Described;
}
// The same tolerance the S1 parity tests use for non-time quantities: workerd's Math may part from Node's in
// the last bits (README); only arithmetic results (areas, bores, counts) are compared exactly.
const close = (actual: number | null, expected: number | null) => {
  if (expected === null) { expect(actual).toBeNull(); return; }
  expect(actual).not.toBeNull();
  expect(Math.abs(actual! - expected)).toBeLessThanOrEqual(1e-10 * Math.max(1, Math.abs(expected)));
};
/** The Worker's own name rule, so the Node oracle reads the name the API returns. */
const API_NAME = { designName: displayEcho };
const singleMountBody = (overhang: number) => {
  const reference = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!);
  return orkOf(reference.replace(/<overhang>[^<]*<\/overhang>/,
    overhang === 0 ? '' : `<overhang>${overhang}</overhang>`));
};
async function expectSingleMount(out: Described, body: Uint8Array, overhang: number) {
  const { tree } = await openHeadlessDesign(body, 'mount.ork', { network: 'forbid' });
  const expected = await withKernel(() => {
    const rocket = KERNEL_HANDLES.build(engineTree(tree));
    try {
      const { positionX, length } = rocket.componentInfo(motorMounts(tree)[0]!.id!);
      return positionX + length;
    } finally {
      rocket.release();
    }
  });
  expect(out.mounts).toHaveLength(1);
  const [mount] = out.mounts;
  close(mount!.aftM, expected);
  expect(mount!.aftM).toBeGreaterThanOrEqual(0);
  expect(mount!.aftM).toBeLessThanOrEqual(out.analysis.lengthM);
  expect(mount!.motorOverhangM).toBe(overhang);
}

async function sameAsNode(out: Described, node: DescribeFileResult) {
  const a = out.analysis, b = node.analysis;
  expect({ ...a, lengthM: 0, aerodynamicLengthM: 0, minStabilityCalibers: 0, referenceDiameterM: 0, dryMassKg: 0, dryCgM: 0, cpM: 0, stabilityCalibers: 0,
    cdEstimate: { ...a.cdEstimate, value: 0, referenceAreaM2: 0 } }).toEqual({ ...b, lengthM: 0, aerodynamicLengthM: 0, minStabilityCalibers: 0, referenceDiameterM: 0,
    dryMassKg: 0, dryCgM: 0, cpM: 0, stabilityCalibers: 0, cdEstimate: { ...b.cdEstimate, value: 0, referenceAreaM2: 0 } });
  for (const key of ['lengthM', 'aerodynamicLengthM', 'minStabilityCalibers', 'referenceDiameterM',
    'dryMassKg', 'dryCgM', 'cpM', 'stabilityCalibers'] as const) close(a[key], b[key]);
  close(a.cdEstimate.value, b.cdEstimate.value);
  close(a.cdEstimate.referenceAreaM2, b.cdEstimate.referenceAreaM2);
  expect(out.mounts).toHaveLength(node.mounts.length);
  for (const [i, mount] of node.mounts.entries()) {
    const actual = out.mounts[i]!;
    close(actual.aftM, mount.aftM);
    expect({ ...actual, aftM: null }).toEqual({ ...mount, aftM: null });
  }
  expect(out.stages).toHaveLength(node.stages.length);
  for (const [i, stage] of node.stages.entries()) {
    const actual = out.stages[i]!;
    const numeric = ['foreM', 'lengthM', 'maxDiameterM', 'dryMassKg', 'dryCgM'] as const;
    for (const key of numeric) close(actual[key], stage[key]);
    expect({ ...actual, foreM: 0, lengthM: 0, maxDiameterM: 0, dryMassKg: 0, dryCgM: null }).toEqual({
      ...stage, name: warningName(stage.name), foreM: 0, lengthM: 0, maxDiameterM: 0, dryMassKg: 0, dryCgM: null,
    });
  }
  expect(out.launchMount).toBe(node.launchMount);
  expect(motorLinkParams(out.fragment)).toEqual(motorLinkParams(node.fragment));
  expect(out.notes).toEqual(node.notes);
  // Deflate output may differ between runtimes; the design it carries must not.
  expect(await decodeShareFragment(out.fragment)).toBe(await decodeShareFragment(node.fragment));
}

it('OWNER-3 matches the kernel aft station through the authenticated /describe handler', async () => {
  const { authenticatedWorker } = await import('./auth.testSupport.js');
  const body = singleMountBody(0);
  const response = await authenticatedWorker.fetch(new Request('http://local/describe?filename=mount.ork', {
    method: 'POST', body,
  }), undefined, { waitUntil() {} });
  expect(response.status, await response.clone().text()).toBe(200);
  await expectSingleMount(await response.json() as Described, body, 0);
});

function longestListed(designation: string) {
  const row = MOTOR_DB.find(motor => motor.manufacturerAbbrev === 'AeroTech' && motor.designation === designation);
  return row && delayOptions(row).filter(Number.isFinite).at(-1);
}

for (const [sustainer, booster] of [['E18W', 'E6'], ['H128W', 'E6'], ['E18W', 'F62-10FJ']] as const) {
  const upperDelay = longestListed(sustainer);
  const purchaseAlias = booster === 'F62-10FJ';
  const lowerDelay = longestListed(purchaseAlias ? 'F62FJ' : booster);
  it.skipIf(upperDelay === undefined || lowerDelay === undefined)(`preserves legacy /describe every-delay staging with ${sustainer} and ${booster}`, async () => {
    const body = (serial: number, length = 300) => `<BodyTube><SerialNo>${serial}</SerialNo>
      <OD>40</OD><ID>38</ID><Len>${length}</Len><IsMotorMount>1</IsMotorMount></BodyTube>`;
    const engine = (serial: number, designation: string) => `<EngineSet><EngineCode>${designation}</EngineCode>
      <EngineMfg>AeroTech</EngineMfg><MountSerialNo>${serial}</MountSerialNo><EjectionDelay>-1</EjectionDelay></EngineSet>`;
    const xml = `<RockSimDocument><DesignInformation><RocketDesign><StageCount>2</StageCount>
      <Stage3Parts>${body(1, purchaseAlias ? 20 : 300)}</Stage3Parts><Stage2Parts>${body(2)}</Stage2Parts>
      <SimulationResultsList><SimulationResults><Stage3Engines>${engine(1, sustainer)}</Stage3Engines>
      <Stage2Engines>${engine(2, booster)}</Stage2Engines></SimulationResults></SimulationResultsList>
      </RocketDesign></DesignInformation></RockSimDocument>`;
    const { authenticatedWorker } = await import('./auth.testSupport.js');
    const response = await authenticatedWorker.fetch(new Request('http://local/describe?filename=legacy-staged.rkt', {
      method: 'POST', body: xml,
    }), undefined, { waitUntil() {} });
    expect(response.status, await response.clone().text()).toBe(200);
    const out = await response.json() as Described;
    const lines = out.notes.import.text.split('\n');
    expect(lines.find(line => line.includes(`Motor ${sustainer}:`))).toContain(`this takes ${upperDelay} s`);
    if (purchaseAlias) {
      // origin/main's matcher does not recognize the F62 purchase spelling.
      // Its unresolved every-delay reference keeps the upper ignition at burnout.
      expect(lines.find(line => line.includes('Motor F62-10FJ:'))).toContain(
        'this motor matched nothing in the motor database, so there is no list to take one from.');
      expect(out.notes.import.text).toContain('Motor “F62-10FJ” matched no motor in the motor database');
      expect(lines.find(line => line.includes(`${sustainer}-${upperDelay}`))).toContain('length');
      const opened = await openHeadlessDesign(strToU8(xml), 'legacy-staged.rkt', { network: 'forbid' });
      const plan = await planHeadlessImport(opened, { network: 'forbid' });
      expect(Object.values(plan.snapshot.mountMotors).map(m => m.spec.designation)).toContain('F62FJ');
    } else {
      expect(lines.find(line => line.includes(`Motor ${booster}:`))).toContain(`this takes ${lowerDelay} s`);
    }
    expect(out.notes.import.text).not.toContain('shipped delay in AeroTech');
    const reopened = importOrk(await decodeShareFragment(out.fragment));
    const upperMount = motorMounts(reopened.tree)[0]!.id!;
    const ignition = reopened.configs.find(config => config.isDefault)?.ignitions?.[upperMount]
      ?? reopened.tree.ignitionDefaults?.[upperMount];
    expect(ignition).toEqual({ event: purchaseAlias ? 'burnout' : 'ejectioncharge', delay: 0 });
  });
}

const parityNumericFields = new Set([
  'lengthM', 'aerodynamicLengthM', 'minStabilityCalibers', 'referenceDiameterM', 'dryMassKg', 'dryCgM',
  'cpM', 'stabilityCalibers', 'value', 'referenceAreaM2', 'aftM', 'foreM', 'maxDiameterM',
]);
const rktNumbers = [0.02, 0.02, 1, 0.08, 0.006665202973856, 0.01, 1.030667722924, 0.005026548245744, 0.02, 0, 0.02, 0.08, 0.006665202973856, 0.01];
const orkNumbers = [0.37, 0.37, 1, 0.024, 0.02758680541111, 0.1959058764858, 0.2990617804118, 4.298162663586, 1.084058796327, 0.0004523893421169, 0.37, 0, 0.37, 0.024, 0.02758680541111, 0.1959058764858];
// Authenticated Node /describe captures from 3292127f. Check the complete
// notes and inflated fragment along with the rest of the response. Compare
// kernel numbers with the same tolerance as the real-workerd parity tests.
const mainParity: Record<string, readonly [digest: string, numbers: readonly number[]]> = {
  'F62-10FJ.rkt': ['0a03a90662b96746d0f112d649726cada61e9ab2cac012e287861eed11271225', rktNumbers],
  'D13W.rkt': ['b5c1fcf6081850b9c4418f3e06f9d01986e016b3e6e03ecbc74b68650e252358', rktNumbers],
  'D13W.ork': ['706ac6856b423cdf7794367ac1404a8fcc4bd0875daa8fbfd25faee62c2121a5', orkNumbers],
  'K1499N.rkt': ['0d1c42612d4fa75a3236c63655091452c069df0840a01ba076ecd07805c19a74', rktNumbers],
  'K1499N.ork': ['314e68fe08aa09637164585c09699512aabcb3d0d8311e280bc3d692e5dab5f2', orkNumbers],
  'I170G.rkt': ['05899c8d5740d63b95074b8153a0ba2c877e26e0435c73efeffe052160b43d1b', rktNumbers],
  'I170G.ork': ['383a72b5fb63f8f381b663cce916e63a5db7c40869ec70b2f8980ce45ed4a828', orkNumbers],
  'F62-booster.CDX1': ['ff8473b28985bafc26792d5e58a605454740545a06ff70c37b730bb758169772', [1.651003302007, 1.651003302007, 1, 0.1651003302007, 1.176813731907, 0.7493730247378, 1.266924642171, 3.134770335132, 0.5996592781413, 0.02140847662569, 1.397002794006, 1.638303276607, 0, 1.397002794006, 0.0762001524003, 0.9916737104101, 0.6015685154112, 1.397002794006, 0.254000508001, 0.1651003302007, 0.1851400214972, 1.541064875014]],
  'G80-booster.CDX1': ['21a06e009d66e8c0ecc66057d7cba096c14ebdeb28d9f57a05618ef8d0f270e5', [1.651003302007, 1.651003302007, 1, 0.1651003302007, 1.576716968945, 0.9559557416231, 1.266924642171, 1.883514709935, 0.5996592781413, 0.02140847662569, 1.397002794006, 1.638303276607, 0, 1.397002794006, 0.0762001524003, 0.9890410237443, 0.6012444288904, 1.397002794006, 0.254000508001, 0.1651003302007, 0.587675945201, 1.5529242627]],
  'F62-sustainer.CDX1': ['ec4a062edad947f3d9444072c2e2a099d27be93688e6473059a28caf2d90c6b0', [1.651003302007, 1.651003302007, 1, 0.1651003302007, 2.030260968945, 0.9712284854931, 1.266924642171, 1.791008875141, 0.5996592781413, 0.02140847662569, 1.397002794006, 1.638303276607, 0, 1.397002794006, 0.0762001524003, 1.841585023744, 0.9133858267717, 1.397002794006, 0.254000508001, 0.1651003302007, 0.188675945201, 1.535805882583]],
};

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
async function expectMainDescribe(name: string, body: string | Uint8Array, importText: string, hint: number | 'plugged' | null) {
  const { authenticatedWorker } = await import('./auth.testSupport.js');
  const response = await authenticatedWorker.fetch(new Request('http://local/describe?filename=' + encodeURIComponent(name), {
    method: 'POST', body: typeof body === 'string' ? body : Uint8Array.from(body),
  }), undefined, { waitUntil() {} });
  expect(response.status, await response.clone().text()).toBe(200);
  const { fragment, link, appVersion, engine, catalogue, ...description } = await response.json() as Described;
  expect(description.notes.import.text).toContain(importText);
  expect(motorLinkParams(fragment)).toEqual({ motorId: null, delayHint: hint, problems: [] });
  expect(link).toBe(APP_URL + '/' + fragment);
  expect(appVersion).toBe(APP_VERSION);
  expect(engine).toEqual({ openRocket: '24.12', appVersion: APP_VERSION });
  expect(catalogue).toEqual({ motorsGenerated: MOTORS_GENERATED, curvesGenerated: CURVES_GENERATED });
  const numbers: number[] = [];
  const json = JSON.stringify({ ...description, fragment: { xml: sha256(await decodeShareFragment(fragment)), delayHint: hint } },
    (key, value: unknown) => {
      if (typeof value !== 'number' || !parityNumericFields.has(key)) return value;
      numbers.push(value);
      return 0;
    });
  const [digest, expectedNumbers] = mainParity[name]!;
  expect(sha256(json), json).toBe(digest);
  expect(numbers).toHaveLength(expectedNumbers.length);
  expectedNumbers.forEach((expected, index) => close(numbers[index]!, expected));
}

const cdxMotors = ['J90W', 'I170G', 'J180T', 'I215R', 'G80T'];
const parityMotors = new Set(await Promise.all([...cdxMotors, 'D13W', 'K1499N', 'F62FJ'].map(async designation => {
  const row = MOTOR_DB.find(motor => motor.manufacturerAbbrev === 'AeroTech' && motor.designation === designation);
  return row && await bundleHasCurve(row.motorId) ? designation : undefined;
})));

const shortRkt = (designation: string, delay: number) => `<RockSimDocument><DesignInformation><RocketDesign><StageCount>1</StageCount>
  <Stage3Parts><BodyTube><SerialNo>1</SerialNo><OD>80</OD><ID>76</ID><Len>20</Len><IsMotorMount>1</IsMotorMount></BodyTube></Stage3Parts>
  <SimulationResultsList><SimulationResults><Stage3Engines><EngineSet>
  <EngineCode>${designation}</EngineCode><EngineMfg>AeroTech</EngineMfg><MountSerialNo>1</MountSerialNo><EjectionDelay>${delay}</EjectionDelay>
  </EngineSet></Stage3Engines></SimulationResults></SimulationResultsList></RocketDesign></DesignInformation></RockSimDocument>`;

it.skipIf(!parityMotors.has('F62FJ'))('matches 3292127f for an explicit-delay RockSim purchase alias', async () => {
  await expectMainDescribe('F62-10FJ.rkt', shortRkt('F62-10FJ', 10), 'F62-10FJ\u201d matched no motor in the motor database', 10);
});

for (const [designation, delay, diameterMm, lengthMm] of [
  ['D13W', 7, 18, 70], ['K1499N', -2, 75, 374], ['I170G', 0, 54, 208],
] as const) {
  const hint = delay === -2 ? 'plugged' : delay;
  const label = `${designation}-${hint === 'plugged' ? 'P' : hint}: Motor length`;
  it.skipIf(!parityMotors.has(designation))(`matches 3292127f for the RockSim ${designation} fit warning`, async () => {
    await expectMainDescribe(`${designation}.rkt`, shortRkt(designation, delay), label, hint);
  });
  it.skipIf(!parityMotors.has(designation))(`matches 3292127f for the OpenRocket ${designation} fit warning`, async () => {
    const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!)
      .replace('<length>0.07</length>\n                <radialposition>', '<length>0.02</length>\n                <radialposition>')
      .replace('<outerradius>0.0095</outerradius>', '<outerradius>0.0385</outerradius>')
      .replace(/<motor configid="([^"]+)">[\s\S]*?<\/motor>/, (_, id: string) =>
        `<motor configid="${id}"><manufacturer>AeroTech</manufacturer><designation>${designation}</designation>`
        + `<diameter>${diameterMm / 1000}</diameter><length>${lengthMm / 1000}</length><delay>${delay === -2 ? 'none' : delay}</delay></motor>`);
    await expectMainDescribe(`${designation}.ork`, orkOf(xml), label, hint);
  });
}

for (const [name, original, alias, note] of [
  ['F62-booster', 'I170G', 'F62-10FJ', 'Simulation 1 was not opened: F62-10FJ matched no motor'],
  ['G80-booster', 'I170G', 'G80-7T', 'Applied from simulation 1'],
  ['F62-sustainer', 'J90W', 'F62-10FJ', 'F62-10FJ\u201d matched no motor in the motor database'],
] as const) {
  it.skipIf(![...cdxMotors, 'F62FJ'].every(motor => parityMotors.has(motor)))(`matches 3292127f for the RASAero ${name} alias`, async () => {
    const xml = strFromU8(bytesOf('Complex.Two-Stage.CDX1')).replace(`${original}  (AT)`, `${alias}  (AT)`);
    await expectMainDescribe(`${name}.CDX1`, xml, note, null);
  });
}

it('OWNER-3 serializes an unavailable mount station and its analysis note through /describe', async () => {
  const { authenticatedWorker } = await import('./auth.testSupport.js');
  const real = KERNEL_HANDLES.build;
  const build = vi.spyOn(KERNEL_HANDLES, 'build').mockImplementation(engine => {
    const rocket = real(engine);
    const componentInfo = rocket.componentInfo.bind(rocket);
    const mountId = motorMounts(engine)[0]!.id;
    rocket.componentInfo = id => {
      const info = componentInfo(id);
      return id === mountId ? Object.assign(info, { positionX: null }) : info;
    };
    return rocket;
  });
  try {
    const response = await authenticatedWorker.fetch(new Request('http://local/describe?filename=reference.ork', {
      method: 'POST', body: bytesOf('reference.ork'),
    }), undefined, { waitUntil() {} });
    expect(response.status, await response.clone().text()).toBe(200);
    const out = await response.json() as Described;
    expect(out.mounts[0]!.aftM).toBeNull();
    expect(out.notes.analysis.filter(note => note.includes('aft end'))).toEqual([expect.stringContaining('Inner Tube')]);
  } finally {
    build.mockRestore();
  }
});

describe('V1 POST /describe in real workerd', () => {
  beforeAll(startWorkers);
  afterAll(async () => { await Promise.all([normal?.dispose(), trapped?.dispose()]); });

  it.each(['finned', 'virtual cone', 'no fins', 'zero length'] as const)('describes modeled aerodynamic length and floor with %s', async shape => {
    const finned = shape === 'finned' || shape === 'virtual cone';
    const fins = finned ? `<subcomponents><trapezoidfinset>
      <fincount>3</fincount><rootchord>0.08</rootchord><tipchord>0.04</tipchord>
      <sweeplength>0.02</sweeplength><height>0.04</height><thickness>0.002</thickness>
      <crosssection>rounded</crosssection></trapezoidfinset></subcomponents>` : '';
    const cone = shape === 'virtual cone' ? `<transition><name>Base drag cone</name>
      <length>0.1</length><foreradius>0.00001</foreradius><aftradius>0.025</aftradius>
      <overridemass>0</overridemass></transition>` : '';
    const airframe = shape === 'zero length' ? `<bodytube><length>0</length><radius>0.025</radius>
      <subcomponents><innertube><length>0.3</length><outerradius>0.0095</outerradius></innertube></subcomponents>
      </bodytube>` : `
      <nosecone><length>0.08</length><shape>ogive</shape><aftradius>0.025</aftradius></nosecone>
      <bodytube><length>0.17</length><radius>0.025</radius><thickness>0.002</thickness>${fins}</bodytube>${cone}`;
    const body = orkOf(`<openrocket version="1.10"><rocket><name>Short fixture</name>
      <subcomponents><stage><subcomponents>${airframe}</subcomponents></stage></subcomponents></rocket></openrocket>`);
    const { analysis } = await described(normal!, 'short.ork', body);
    const { aerodynamicLengthM, minStabilityCalibers, referenceDiameterM } = analysis;
    close(aerodynamicLengthM, shape === 'zero length' ? 0 : shape === 'virtual cone' ? 0.35 : 0.25);
    close(minStabilityCalibers, shape === 'finned' ? 0.1 * aerodynamicLengthM! / referenceDiameterM : 1);
    if (shape === 'zero length') expect(analysis.lengthM).toBeGreaterThan(0);
    if (shape === 'no fins') expect(analysis.cpM).not.toBeNull();
  });

  it('projects the stage name in the entry and its mount using the same warning rule', async () => {
    const raw = 'Upper “shell”';
    const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!)
      .replace(/(<stage>\s*<name>)Sustainer/, `$1${raw}`);
    const out = await described(normal!, 'stage-name.ork', orkOf(xml));
    expect(out.stages[0]).toMatchObject({ kind: 'stage', stageIndex: 0, name: warningName(raw), count: 1 });
    expect(out.mounts[0]?.stageName).toBe(out.stages[0]?.name);
  });

  it.each(['Body \u201cspoofed\u201d', 'Body ' + 'L'.repeat(1500)])('r7 shares warning string rules on both doors: %.30s', async name => {
    const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!)
      .replace('<name>Body Tube</name>', `<name>${name}</name>`)
      .replace('<radius>0.012</radius>', '<radius>0.014</radius>');
    const body = orkOf(xml);
    const out = await described(normal!, 'warning.ork', body);
    const response = await normal!.fetch('http://local/experimental/fly?filename=warning.ork', { method: 'POST', body });
    expect(response.status).toBe(200);
    const fly = await response.json() as { notes: { flight: { text: string }[] } };
    const warning = fly.notes.flight.find(w => w.text.includes('Airframe diameter steps abruptly'));
    expect(warning).toBeDefined();
    expect(out.notes.analysis).toContain(warning!.text);
    expect(Array.from(warning!.text).length).toBeLessThanOrEqual(1000);
    if (name.includes('spoofed')) expect(warning!.text).toContain('Body [U+201C]spoofed[U+201D]');
    else expect(warning!.text).not.toContain('L'.repeat(200));
  }, 60_000);

  it.each(FIXTURES)('%s: v1 schema, version stamps, SI basis and Node parity', async (name, format) => {
    const body = bytesOf(name);
    const out = await described(normal!, name, body);
    expect(Object.keys(out).sort()).toEqual(['analysis', 'api', 'appVersion', 'catalogue', 'engine',
      'fragment', 'launchMount', 'link', 'mounts', 'name', 'notes', 'sourceFormat', 'stages'].sort());
    expect({ api: out.api, sourceFormat: out.sourceFormat }).toEqual({ api: '1', sourceFormat: format });
    const health = await (await normal!.fetch('http://local/health')).json() as Record<string, unknown>;
    expect({ appVersion: out.appVersion, engine: out.engine, catalogue: out.catalogue })
      .toEqual({ appVersion: health['appVersion'], engine: health['engine'], catalogue: health['catalogue'] });
    expect(out.appVersion).toBe(APP_VERSION);
    expect(out.catalogue).toEqual({ motorsGenerated: MOTORS_GENERATED, curvesGenerated: CURVES_GENERATED });
    expect(out.analysis.basis).toBe('dry; no installed motors');
    expect(out.link).toBe(APP_URL + '/' + out.fragment);
    expect(out.analysis).toMatchObject({ aeroModel: 'classic', rogersKbf: true });
    expect(out.fragment).toMatch(/^#d=1\.[A-Za-z0-9_-]+(?:&delay=(?:P|\d{1,3}(?:\.\d{1,2})?))?$/);
    expect(Object.keys(out.mounts[0]!).sort()).toEqual([
      'aftM', 'boreAssumed', 'count', 'diameterM', 'key', 'maxMotorLengthM', 'motorOverhangM', 'name', 'stageIndex', 'stageName',
    ]);
    expect(out.stages.length).toBeGreaterThan(0);
    for (const mount of out.mounts) {
      expect(out.stages.find(stage => stage.kind === 'stage' && stage.stageIndex === mount.stageIndex)?.name).toBe(mount.stageName);
    }
    await sameAsNode(out, await describeFile(body, name, API_NAME));
  });

  it.each([0, 0.012, -0.008])('OWNER-3 describes a single mount with %s m of overhang', async overhang => {
    const body = singleMountBody(overhang);
    const out = await described(normal!, 'mount.ork', body);
    await expectSingleMount(out, body, overhang);
    await sameAsNode(out, await describeFile(body, 'mount.ork', API_NAME));
  });

  it('OWNER-3 measures both mount ends from the whole rocket nose', async () => {
    const body = new Uint8Array(readFileSync(new URL('../../app/src/data/examples/two-stage.ork', import.meta.url)));
    const out = await described(normal!, 'two-stage.ork', body);
    expect(out.mounts.map(m => m.stageIndex)).toEqual([0, 1]);
    const [sustainer, booster] = out.mounts;
    expect(sustainer!.aftM).toBeGreaterThan(0);
    expect(booster!.aftM).toBeGreaterThan(sustainer!.aftM!);
    await sameAsNode(out, await describeFile(body, 'two-stage.ork', API_NAME));
  });

  it('OWNER-3 returns one aft station for multiple identical pods', async () => {
    const { tree } = await openHeadlessDesign(bytesOf('reference.ork'), 'reference.ork', { network: 'forbid' });
    const airframe = tree.components[0]!.children!.find(node => node.type === 'bodytube')!;
    const [mount] = motorMounts(tree);
    airframe.children!.push({ type: 'podset', id: 'pods', instanceCount: 3, radiusMethod: 'relative',
      position: { method: 'bottom', offset: 0 }, children: [
        { type: 'bodytube', id: 'pod-body', length: 0.2, outerRadius: 0.01, thickness: 0.001,
          children: [{ ...mount!, id: 'pod-mount', name: 'Pod mount', position: { method: 'bottom', offset: -0.02 } }] },
      ] });
    const body = orkOf(exportOrk({ name: 'Pods', tree }));
    const out = await described(normal!, 'pods.ork', body);
    const pods = out.mounts.filter(m => m.name === 'Pod mount');
    expect(pods).toHaveLength(1);
    expect(pods[0]!.count).toBe(3);
    close(pods[0]!.aftM, out.stages[0]!.foreM + out.stages[0]!.lengthM - 0.02);
  });

  it('describes motorless, unmatched and clustered designs without a flight', async () => {
    const reference = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!);
    const bodies = {
      'motorless.ork': orkOf(reference.replace(/<motor configid[\s\S]*?<\/motor>/, '')),
      'unmatched.rkt': rktWithMotor('Z99999-NOPE', 'XX', 5),
      'cluster.ork': clusterBody(),
    };
    for (const [name, body] of Object.entries(bodies)) {
      const out = await described(normal!, name, body);
      await sameAsNode(out, await describeFile(body, name, API_NAME));
      if (name === 'cluster.ork') expect(out.mounts[0]!.count).toBe(4);
    }
  });

  it('says when a desktop digest names no bundled curve, as the app\'s open words it', async () => {
    const { body, sentence } = await unbundledDigestCase();
    const out = await described(normal!, 'digest.ork', body);
    expect(out.notes.import.text).toContain(sentence);
    await sameAsNode(out, await describeFile(body, 'digest.ork', API_NAME));
  }, 60_000);

  it('ignores unknown query options: they cannot enable network or change the analysis', async () => {
    const body = bytesOf('reference.ork');
    const plain = await described(trapped!, 'reference.ork', body);
    const options = await described(trapped!, 'reference.ork', body, '&network=allow&motor=123&mach=2&aoa=0.1&delay=auto&src=https://example.invalid/x');
    expect(options).toEqual(plain);
  });

  it('arms the fetch trap, then describes every format without attempting fetch or scheduling a kernel timer', async () => {
    const probe = await trapped!.fetch('http://local/__test/probe-fetch-trap');
    expect(await probe.json()).toMatchObject({ trapped: true });
    for (const [name] of FIXTURES) {
      const response = await post(trapped!, name, bytesOf(name), '&network=allow');
      expect(response.status, await response.clone().text()).toBe(200);
      expect(response.headers.get('x-test-fetch-attempts')).toBe('0');
      expect(response.headers.get('x-test-timer-calls')).toBe('1');
    }
  });

  it('the same bytes give the same complete JSON and fragment around unrelated requests in one isolate', async () => {
    const show = bytesOf('Show-off.CDX1');
    const first = await described(trapped!, 'Show-off.CDX1', show);
    await described(trapped!, 'rocksimTestRocket1.rkt', bytesOf('rocksimTestRocket1.rkt'));
    expect((await trapped!.fetch('http://local/experimental/fly?filename=reference.ork', { method: 'POST', body: bytesOf('reference.ork') })).status).toBe(200);
    await described(trapped!, 'cluster.ork', clusterBody());
    expect(await described(trapped!, 'Show-off.CDX1', show)).toEqual(first);
  });

  it('overlapping describes and flights each get their own answer', async () => {
    const solo = await described(normal!, 'Show-off.CDX1', bytesOf('Show-off.CDX1'));
    // An auto-delay flight (several probes in one kernel turn) between them. Lock ordering itself is
    // proven deterministically in describeFile.test.ts; here each answer must still be its own.
    const auto = await autoBody();
    const responses = await Promise.all([
      post(normal!, 'Show-off.CDX1', bytesOf('Show-off.CDX1')),
      normal!.fetch('http://local/experimental/fly?filename=auto.rkt', { method: 'POST', body: auto }),
      post(normal!, 'reference.ork', bytesOf('reference.ork')),
    ]);
    responses.push(...await Promise.all([
      normal!.fetch('http://local/experimental/fly?filename=reference.ork', { method: 'POST', body: bytesOf('reference.ork') }),
      post(normal!, 'Show-off.CDX1', bytesOf('Show-off.CDX1')),
    ]));
    for (const response of responses) expect(response.status, await response.clone().text()).toBe(200);
    const [a, , ref, , b] = await Promise.all(responses.map(r => r.json())) as Described[];
    expect(a).toEqual(solo);
    expect(b).toEqual(solo);
    await sameAsNode(ref!, await describeFile(bytesOf('reference.ork'), 'reference.ork', API_NAME));
  });

  it('a refused build is 422 and releases the kernel for the next request', async () => {
    const refused = await trapped!.fetch('http://local/__test/describe-build-failure', { method: 'POST', body: bytesOf('reference.ork') });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ ...STAMP, error: { code: 'DESIGN_BUILD_FAILED', message: expect.stringContaining('Test-only kernel build refusal'),
      importNote: expect.objectContaining({ text: expect.stringContaining('Reference Rocket'), severity: expect.any(String) }) } });
    await described(trapped!, 'reference.ork', bytesOf('reference.ork'));
  });

  it('returns 503 with retry guidance when a dead holder poisons the kernel', async () => {
    const response = await trapped!.fetch('http://local/__test/dead-kernel?route=describe', { method: 'POST', body: bytesOf('reference.ork') });
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBeNull();
    expect(await response.json()).toEqual({ ...STAMP, error: { code: 'KERNEL_UNAVAILABLE', message: expect.stringMatching(/retry/i) } });
  }, 60_000);

  it.each([
    ['/describe', 'GET', 405, 'METHOD_NOT_ALLOWED'],
    ['/describe', 'PUT', 405, 'METHOD_NOT_ALLOWED'],
    ['/describe', 'POST', 400, 'FILENAME_REQUIRED'],
    ['/describe?filename=%20', 'POST', 400, 'FILENAME_REQUIRED'],
    ['/describe?filename=empty.ork', 'POST', 400, 'EMPTY_FILE'],
    ['/describe/extra', 'POST', 404, 'NOT_FOUND'],
    ['/simulate', 'POST', 404, 'NOT_FOUND'],
  ] as const)('%s %s returns %s %s', async (path, method, status, code) => {
    const response = await normal!.fetch(`http://local${path}`, { method });
    expect(response.status).toBe(status);
    if (status === 405) expect(response.headers.get('allow')).toBe('POST');
    expect(await response.json()).toEqual({ ...STAMP, error: { code, message: expect.any(String) } });
  });

  it('keeps the importer\'s own explanation for a file it cannot read, without a stack', async () => {
    const response = await post(normal!, 'bad.ork', 'not a rocket');
    expect(response.status).toBe(400);
    const result = await response.json() as { error: { code: string; message: string } };
    expect(result).toEqual({ ...STAMP, error: { code: 'INVALID_FILE', message: expect.stringMatching(/Could not open that \.ork file: .+/) } });
    expect(JSON.stringify(result)).not.toMatch(/\n\s+at |"stack"/);
  });

  it('applies the body, streamed, inflated and XML-structure caps exactly as the flight does', async () => {
    const declared = await trapped!.fetch('http://local/__test/declared-oversize?route=describe');
    expect(declared.status).toBe(413);
    expect(await declared.json()).toEqual({ ...STAMP, error: { code: 'FILE_TOO_LARGE', message: expect.stringMatching(/8 MiB.*https:\/\/mmrsim\.mountainmanrockets\.com/) } });
    const streamed = await trapped!.fetch('http://local/__test/streamed-cap?route=describe');
    expect(streamed.status).toBe(413);
    expect(streamed.headers.get('x-test-reader-cancelled')).toBe('true');
    expect(streamed.headers.get('x-test-bytes-read')).toBe(String(8 * 1024 * 1024 + 1));
    const inflated = await post(normal!, 'large.ork', zipSync({ 'rocket.ork': new Uint8Array(16 * 1024 * 1024 + 1) }));
    expect(inflated.status).toBe(413);
    expect(await inflated.json()).toEqual({ ...STAMP, error: { code: 'FILE_TOO_LARGE', message: expect.stringMatching(/16 MiB.*https:\/\/mmrsim\.mountainmanrockets\.com/) } });
    const internal = await trapped!.fetch('http://local/__test/body-error?route=describe');
    expect(internal.status).toBe(500);
    expect(await internal.json()).toEqual({ ...STAMP, error: { code: 'INTERNAL_ERROR', message: 'The design could not be described.' } });
    for (const payload of ['<x/>'.repeat(API_XML_LIMITS.maxElements), '<x>'.repeat(63) + '</x>'.repeat(63)]) {
      const structure = await post(normal!, 'structure.ork', `<openrocket><rocket>${payload}</rocket></openrocket>`);
      expect(structure.status).toBe(413);
      expect(await structure.json()).toEqual({ ...STAMP, error: { code: 'FILE_TOO_LARGE', message: expect.stringMatching(/XML.*https:\/\/mmrsim\.mountainmanrockets\.com/) } });
    }
  });

  // A long part comment survives import and export, and the upload stays far inside the 8 MiB body,
  // 16 MiB inflate and XML structure caps. 'x'.repeat passes the share link's 4 MiB XML cap; pseudo-random
  // URL-safe text under 4 MiB of XML deflates past the 1,048,576-character fragment cap instead.
  const noise = (length: number) => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let seed = 1;
    return Array.from({ length }, () => alphabet[(seed = (seed * 48271) % 2147483647) % 64]).join('');
  };
  it.each([
    ['XML bytes', () => 'x'.repeat(4 * 1024 * 1024 + 1), true],
    ['fragment characters', () => noise(2 * 1024 * 1024), false],
  ] as const)('a design past the share link\'s %s limit is 413 LINK_TOO_LARGE with no partial result', async (_kind, comment, overXml) => {
    const reference = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!);
    const xml = reference.replace('<name>Nose Cone</name>', `<name>Nose Cone</name><comment>${comment()}</comment>`);
    expect(xml).not.toBe(reference);
    const body = zipSync({ 'rocket.ork': strToU8(xml) });
    expect(body.byteLength).toBeLessThan(8 * 1024 * 1024);
    // Which cap the Node oracle meets: the projection's written XML is over or under the 4 MiB XML cap.
    const opened = (await planHeadlessImport(await openHeadlessDesign(body, 'long.ork', { network: 'forbid' }), { network: 'forbid' })).snapshot;
    expect(strToU8(motorFreeOrk(motorFreeProjection(opened))).byteLength > MAX_INFLATED_BYTES).toBe(overXml);
    await expect(describeFile(body, 'long.ork')).rejects.toMatchObject({ name: SHARE_TOO_LARGE_ERROR_NAME });
    const response = await post(normal!, 'long.ork', body);
    expect(response.status).toBe(413);
    const result = await response.json() as Record<string, unknown>;
    expect(result).toEqual({ ...STAMP, error: { code: 'LINK_TOO_LARGE', message: expect.stringMatching(/share link.*4 MiB.*1,048,576.*https:\/\/mmrsim\.mountainmanrockets\.com\/ with the file itself\./) } });
  });

  it('leaves /health and the flight route unchanged', async () => {
    const health = await normal!.fetch('http://local/health');
    expect(await health.json()).toMatchObject({ ok: true, api: 's1' });
    const flight = await normal!.fetch('http://local/experimental/fly?filename=reference.ork', { method: 'POST', body: bytesOf('reference.ork') });
    expect(flight.status).toBe(200);
    expect(await flight.json()).toMatchObject({ experimental: true, outcome: 'completed' });
  });
});
