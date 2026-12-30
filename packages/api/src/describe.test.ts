import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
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
import * as motorDb from '../../app/src/services/motorDb.js';
import { isAvailable, MOTOR_DB, namedDelayChoices } from '../../app/src/services/motorDb.js';
import { delayOptions } from '../../app/src/services/motorDelayPolicy.js';
import * as thrustcurve from '../../app/src/services/thrustcurve.js';
import { labelMotor } from '../../app/src/services/motorLabels.testSupport.js';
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
  analysis: { aeroRequested: string; aeroFlown: string; sourceDesignFingerprint: string | null };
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
  } as const;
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
  expect(out.designFingerprint).toBe(node.designFingerprint);
  const { aeroRequested, aeroFlown, sourceDesignFingerprint, ...a } = out.analysis;
  expect({ aeroRequested, aeroFlown, sourceDesignFingerprint }).toEqual({
    aeroRequested: 'kbf', aeroFlown: 'kbf', sourceDesignFingerprint: node.designFingerprint,
  });
  const b = node.analysis;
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
  expect(out.mountPath).toBe(node.mountPath);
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

it.each(['', '&aero=eb'])('returns HTTP 200 and null fingerprints when the design digest rejects (%s)', async query => {
  const { authenticatedWorker } = await import('./auth.testSupport.js');
  const subtle = crypto.subtle;
  const realDigest = subtle.digest.bind(subtle);
  const digest = vi.spyOn(subtle, 'digest').mockImplementationOnce(realDigest)
    .mockRejectedValueOnce(new Error('design digest failed'));
  try {
    const out = await authenticatedWorker.fetch(new Request(`http://local/describe?filename=reference.ork${query}`, {
      method: 'POST', body: bytesOf('reference.ork'),
    }), undefined, { waitUntil() {} });
    expect(out.status, await out.clone().text()).toBe(200);
    const described = await out.json() as Described;
    expect(described.designFingerprint).toBeNull();
    expect(described.analysis.sourceDesignFingerprint).toBeNull();
    expect(digest).toHaveBeenCalledTimes(2);
  } finally { digest.mockRestore(); }
});

// Dec21:S5a-4 and Dec21:S5a-5: own the names that exercise legacy matching,
// and use synthetic dimensions, delays and curves to exercise the full handler.
const legacyMotors = new Map(([
  ['E18W', 24, 70, '4,7'], ['E6', 24, 80, '3,6'], ['H128W', 29, 120, '6,10'],
  ['F62FJ', 29, 85, '6,10'], ['D13W', 18, 70, '4,7'], ['K1499N', 75, 300, 'P'],
  ['J90W', 54, 260, '10'], ['I170G', 54, 160, '6,10'], ['J180T', 54, 200, '10'],
  ['I215R', 54, 150, '8,12'], ['G80T', 29, 100, '7,10,14'],
] as const).map(([designation, diameter, length, delays]) => {
  const totalWeightG = diameter * length / 20;
  const motor = { ...labelMotor(designation, 'AeroTech', `fixture-${designation}`),
    commonName: designation === 'G80T' ? 'G80' : designation, diameter, length, delays,
    totalWeightG, propWeightG: totalWeightG * 0.4 };
  return [motor.designation, motor] as const;
}));

function legacySpec(motor: thrustcurve.TcMotor, delay: number) {
  const loadedKg = motor.totalWeightG / 1000;
  const dryKg = (motor.totalWeightG - motor.propWeightG) / 1000;
  return { designation: motor.designation, diameter: motor.diameter / 1000, length: motor.length / 1000,
    cgX: motor.length / 2000, ejectionDelay: delay, times: [0, 0.1, 2], thrusts: [0, 40, 0],
    masses: [loadedKg, loadedKg, dryKg] };
}

function withLegacyMotors(test: () => Promise<void>) {
  return async () => {
    const catalogue = vi.spyOn(motorDb, 'MOTOR_DB', 'get').mockReturnValue([...legacyMotors.values()]);
    const curves = vi.spyOn(thrustcurve, 'bundledOnlyFetchSpec').mockImplementation(async (motor, delay) => legacySpec(motor, delay));
    try { await test(); } finally { curves.mockRestore(); catalogue.mockRestore(); }
  };
}

for (const [sustainer, booster] of [['E18W', 'E6'], ['H128W', 'E6'], ['E18W', 'F62-10FJ']] as const) {
  const purchaseAlias = booster === 'F62-10FJ';
  const upperDelay = sustainer === 'E18W' ? 7 : 10;
  it(`Dec21:S5a-5 preserves legacy /describe every-delay staging with ${sustainer} and ${booster}`, withLegacyMotors(async () => {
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
      expect(lines.find(line => line.includes(`Motor ${booster}:`))).toContain('this takes 6 s');
    }
    expect(out.notes.import.text).not.toContain('shipped delay in AeroTech');
    const reopened = importOrk(await decodeShareFragment(out.fragment));
    const upperMount = motorMounts(reopened.tree)[0]!.id!;
    const ignition = reopened.configs.find(config => config.isDefault)?.ignitions?.[upperMount]
      ?? reopened.tree.ignitionDefaults?.[upperMount];
    expect(ignition).toEqual({ event: purchaseAlias ? 'burnout' : 'ejectioncharge', delay: 0 });
  }));
}

async function describeLegacyFixture(name: string, body: string | Uint8Array,
  hint: number | 'plugged' | null): Promise<Described> {
  const { authenticatedWorker } = await import('./auth.testSupport.js');
  const response = await authenticatedWorker.fetch(new Request('http://local/describe?filename=' + encodeURIComponent(name), {
    method: 'POST', body: typeof body === 'string' ? body : Uint8Array.from(body),
  }), undefined, { waitUntil() {} });
  expect(response.status, await response.clone().text()).toBe(200);
  const out = await response.json() as Described;
  expect(motorLinkParams(out.fragment)).toEqual({ motorId: null, delayHint: hint, problems: [] });
  const hintNote = hint === null ? 'no delay hint' : hint === 'plugged' ? 'a plugged delay hint' : `a delay hint of ${hint} s`;
  expect(out.notes.export[0]).toContain(`This link carries ${hintNote}`);
  expect(out.link).toBe(APP_URL + '/' + out.fragment);
  expect(out.appVersion).toBe(APP_VERSION);
  expect(out.engine).toEqual({ openRocket: '24.12', appVersion: APP_VERSION });
  expect(out.catalogue).toEqual({ motorsGenerated: MOTORS_GENERATED, curvesGenerated: CURVES_GENERATED });
  return out;
}

it('carries the sold delay from current Q-Jet CDX1 purchase names through /describe', async () => {
  const choices = MOTOR_DB.filter(row => row.manufacturerAbbrev === 'Quest' && isAvailable(row))
    .flatMap(row => namedDelayChoices(row, MOTOR_DB)).filter(({ label }) => /-\d+(?:FJ|W)$/.test(label));
  expect(choices.length).toBeGreaterThan(0);
  const fixture = strFromU8(bytesOf('Show-off.CDX1'));
  for (const { label, delay } of choices) {
    const body = fixture.replace(/(<(?:Sustainer|Booster1|Booster2)Engine>)[^<]+/g, `$1${label}  (Quest)`);
    const out = await describeLegacyFixture('q-jet.CDX1', body, delay);
    expect(out.notes.import.text, label).not.toContain('matched no motor');
  }
}, 60_000);

it('keeps the legacy RockSim every-delay default through /describe for a bare Q-Jet name', async () => {
  const row = MOTOR_DB.find(m => m.manufacturerAbbrev === 'Quest' && isAvailable(m)
    && delayOptions(m).filter(Number.isFinite).length >= 2);
  if (!row) throw new Error('The bare Q-Jet /describe test requires an available Quest motor with at least two finite delays.');
  const longest = delayOptions(row).filter(Number.isFinite).at(-1)!;
  const out = await describeLegacyFixture('q-jet.rkt', rktWithMotor(row.designation, 'Quest', -1), null);
  expect(out.notes.import.text).toContain(`this takes ${longest} s`);
});

const shortRkt = (designation: string, delay: number) => `<RockSimDocument><DesignInformation><RocketDesign><StageCount>1</StageCount>
  <Stage3Parts><BodyTube><SerialNo>1</SerialNo><OD>80</OD><ID>76</ID><Len>20</Len><IsMotorMount>1</IsMotorMount></BodyTube></Stage3Parts>
  <SimulationResultsList><SimulationResults><Stage3Engines><EngineSet>
  <EngineCode>${designation}</EngineCode><EngineMfg>AeroTech</EngineMfg><MountSerialNo>1</MountSerialNo><EjectionDelay>${delay}</EjectionDelay>
  </EngineSet></Stage3Engines></SimulationResults></SimulationResultsList></RocketDesign></DesignInformation></RockSimDocument>`;

it('Dec21:S5a-4 matches 3292127f for an explicit-delay RockSim purchase alias', withLegacyMotors(async () => {
  const out = await describeLegacyFixture('F62-10FJ.rkt', shortRkt('F62-10FJ', 10), 10);
  expect(out.notes.import.text).toContain('F62-10FJ\u201d matched no motor in the motor database');
}));

for (const [designation, delay, label] of [
  ['D13W', 7, 'D13W-7'], ['K1499N', -2, 'K1499N-P'], ['I170G', 0, 'I170G-0'],
] as const) {
  const hint = delay === -2 ? 'plugged' : delay;
  const row = legacyMotors.get(designation)!;
  it(`Dec21:S5a-4 matches 3292127f for the RockSim ${designation} fit warning`, withLegacyMotors(async () => {
    const out = await describeLegacyFixture(`${designation}.rkt`, shortRkt(designation, delay), hint);
    expect(out.notes.import.text).toContain(`${label}: Motor length`);
  }));
  it(`Dec21:S5a-4 matches 3292127f for the OpenRocket ${designation} fit warning`, withLegacyMotors(async () => {
    const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!)
      .replace('<length>0.07</length>\n                <radialposition>', '<length>0.02</length>\n                <radialposition>')
      .replace('<outerradius>0.0095</outerradius>', '<outerradius>0.0385</outerradius>')
      // An airframe as short as its mount: a case of any size sticks out of it (Dec21:BX-4 measures the loaded case).
      .replace('<length>0.3</length>', '<length>0.02</length>')
      .replace(/<motor configid="([^"]+)">[\s\S]*?<\/motor>/, (_, id: string) =>
        `<motor configid="${id}"><manufacturer>AeroTech</manufacturer><designation>${designation}</designation>`
        + `<diameter>${row.diameter / 1000}</diameter><length>${row.length / 1000}</length><delay>${delay === -2 ? 'none' : delay}</delay></motor>`);
    const out = await describeLegacyFixture(`${designation}.ork`, orkOf(xml), hint);
    expect(out.notes.import.text).toContain(`${label}: Motor length`);
  }));
}

// The launch weights are inputs in Complex.Two-Stage.CDX1 (sustainer and
// cumulative stack, in lb). The motor terms come from the owned fixture curves.
const lbPerKg = 2.20462262;
for (const [name, original, alias, openedSim, firstMotors] of [
  ['F62-booster', 'I170G', 'F62-10FJ', 2, ['J90W', null]],
  ['G80-booster', 'I170G', 'G80-7T', 1, ['J90W', 'G80T']],
  ['F62-sustainer', 'J90W', 'F62-10FJ', 1, [null, 'I170G']],
] as const) {
  const simulations = [
    { launchLb: [4.06, 5.64 - 4.06], motors: firstMotors },
    { launchLb: [3.97, 5.54 - 3.97], motors: ['J180T', 'I215R'] },
  ];
  it(`Dec21:S5a-4 matches 3292127f for the RASAero ${name} alias`, withLegacyMotors(async () => {
    const xml = strFromU8(bytesOf('Complex.Two-Stage.CDX1')).replace(`${original}  (AT)`, `${alias}  (AT)`);
    const out = await describeLegacyFixture(`${name}.CDX1`, xml, null);
    const note = out.notes.import.text;
    expect(note).toContain(`Applied from simulation ${openedSim}`);
    if (name === 'F62-booster') {
      expect(note).toContain('Simulation 1 was not opened: F62-10FJ matched no motor');
      expect(note).toContain('Simulation 2 was opened');
    }
    if (name === 'F62-sustainer') {
      expect(note).toContain('F62-10FJ\u201d matched no motor in the motor database');
      expect(note).toContain('Applied WITH the motor still included');
    }
    expect(out.notes.export).toEqual(expect.arrayContaining([
      expect.stringContaining('Per-configuration stage mass and CG are saved'),
    ]));

    const saved = importOrk(await decodeShareFragment(out.fragment));
    expect(saved.configs.find(config => config.isDefault)?.id).toBe(`rasaero-sim-${openedSim}`);
    const stageIds = saved.tree.components.map(stage => stage.id!);
    expect(stageIds).toHaveLength(2);
    for (const [i, { launchLb, motors }] of simulations.entries()) {
      const overrides = saved.configs.find(config => config.id === `rasaero-sim-${i + 1}`)?.stageMassOverrides;
      const dryMasses = motors.map((motor, stage) => {
        const motorMass = motor === null ? 0 : legacyMotors.get(motor)!.totalWeightG / 1000;
        const dryMass = launchLb[stage]! / lbPerKg - motorMass;
        const override = overrides?.[stageIds[stage]!];
        expect(override?.overrideIncludesMotor).toBe(motor === null ? 'F62-10FJ' : undefined);
        expect(override?.overrideSubcomponentsMass).toBe(true);
        expect(override?.overrideSubcomponentsCG).toBe(true);
        close(override?.overrideMass ?? null, dryMass);
        if (i + 1 === openedSim) close(out.stages[stage]!.dryMassKg, dryMass);
        return dryMass;
      });
      if (i + 1 === openedSim) close(out.analysis.dryMassKg, dryMasses.reduce((sum, mass) => sum + mass, 0));
    }
  }));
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

  it('returns independently nullable measurements and bounded recovery names in v1 JSON', async () => {
    const configId = '116b8f2f-5041-41c3-bf0a-3da96312912b';
    const name = 'Main “chute”';
    const xml = `<openrocket version="1.10"><rocket><name>Recovery test</name>
      <motorconfiguration configid="${configId}" default="true"><name>Main</name></motorconfiguration>
      <subcomponents><stage><name>Upper</name><subcomponents><bodytube><length>0.3</length><radius>0.025</radius>
      <motormount/><subcomponents><parachute><name>${name}</name><diameter>0.4</diameter>
      <deployevent>apogee</deployevent><deployaltitude>200</deployaltitude>
      <deploymentconfiguration configid="${configId}"><deployevent>altitude</deployevent><deployaltitude>125</deployaltitude><deploydelay>2</deploydelay></deploymentconfiguration>
      </parachute></subcomponents></bodytube></subcomponents></stage>
      <stage><name>Lower</name><subcomponents><bodytube><length>0.15</length><radius>0.025</radius>
      <subcomponents><streamer><name>Ribbon</name><striplength>0.5</striplength><stripwidth>0.03</stripwidth>
      <deployevent>apogee</deployevent><deployaltitude>99</deployaltitude></streamer></subcomponents>
      </bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
    const send = (measured: string) => described(normal!, 'recovery.ork', orkOf(xml.replace('<rocket>', `<rocket>${measured}`)));
    const absent = await send('');
    const massOnly = await send('<measuredmass>0.23</measuredmass>');
    const cgOnly = await send('<measuredcg>0.12</measuredcg>');
    expect(absent.analysis).toMatchObject({ measuredMassKg: null, measuredCgM: null });
    expect(massOnly.analysis).toMatchObject({ measuredMassKg: 0.23, measuredCgM: null });
    expect(cgOnly.analysis).toMatchObject({ measuredMassKg: null, measuredCgM: 0.12 });
    close(massOnly.analysis.dryMassKg, absent.analysis.dryMassKg);
    close(cgOnly.analysis.dryCgM, absent.analysis.dryCgM);
    expect(massOnly.api).toBe('1');
    expect(massOnly.stages.map(stage => stage.recovery)).toEqual([
      [{ kind: 'parachute', name: warningName(name), diameterM: 0.4, deployEvent: 'altitude', deployAltitudeM: 125, deployDelayS: 2 }],
      [{ kind: 'streamer', name: 'Ribbon', stripLengthM: 0.5, stripWidthM: 0.03, deployEvent: 'apogee', deployAltitudeM: null, deployDelayS: 0 }],
    ]);
    expect(massOnly.mounts[0]).toMatchObject({ count: 1, placement: {
      inPod: false, inStrapOn: false, motorsPerTube: 1, podCopies: 1, strapOnCopies: 1, enclosingClusterCopies: 1,
    } });
  }, 60_000);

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
    expect(Object.keys(out).sort()).toEqual(['analysis', 'api', 'appVersion', 'catalogue', 'designFingerprint', 'engine',
      'fragment', 'launchMount', 'link', 'mountPath', 'mounts', 'name', 'notes', 'sourceFormat', 'stages'].sort());
    expect({ api: out.api, sourceFormat: out.sourceFormat }).toEqual({ api: '1', sourceFormat: format });
    expect(out.designFingerprint).toMatch(/^fp1:[a-f0-9]{64}$/);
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
      'aftM', 'boreAssumed', 'count', 'diameterM', 'key', 'maxMotorLengthM', 'motorOverhangM', 'mountPath', 'name', 'placement', 'stageIndex', 'stageName',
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
