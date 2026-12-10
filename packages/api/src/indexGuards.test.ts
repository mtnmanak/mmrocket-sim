import { afterEach, expect, it, vi } from 'vitest';
import { gzipSync, zipSync } from 'fflate';
import { API_XML_LIMITS, authenticatedWorker as worker } from './auth.testSupport.js';
import { keptShapeXml, xmlStats } from './storedFlight.testSupport.js';
import { bytesOf, orkOf, secondaryBody, stampOf, timeStepBody } from './fixtures.testSupport.js';
import { strFromU8, unzipSync } from 'fflate';
import * as headless from '../../app/src/headless/index.js';
import { simulateFile } from '../../app/src/headless/index.js';
import { resetKernelForTests, withKernel } from '../../app/src/services/simulateDesign.js';
import { DOMParser } from '@xmldom/xmldom';
import * as foreignParts from '../../app/src/services/foreignPartPrecount.js';
import * as extensions from '../../app/src/services/orkExtensions.js';
import * as flightRunner from '../../app/src/services/flightRunner.js';

afterEach(() => { vi.useRealTimers(); resetKernelForTests(); });

const request = (body: Uint8Array | string, filename = 'test.ork', headers?: HeadersInit) =>
  new Request('http://local/experimental/fly?filename=' + filename, { method: 'POST', body: typeof body === 'string' ? body : new Uint8Array(body).buffer, headers });
const ctx = { waitUntil: (_p: Promise<unknown>) => {} };
/** The API's DOM budgets: elements, and nodes at the gate's x4 default. */
const MAX_ELEMENTS = API_XML_LIMITS.maxElements;
const MAX_NODES = MAX_ELEMENTS * 4;
/** reference.ork with a second, named copy of its motor mount and motor. */
function clusterOfTwo() {
  const xml = strFromU8(unzipSync(bytesOf('reference.ork'))['rocket.ork']!);
  const mount = xml.match(/<innertube>[\s\S]*?<\/innertube>/)![0]
    .replace('Inner Tube', 'Secondary mount').replace('cf2a3edb-ead5-4bbd-93b2-1b5631003347', 'secondary-mount');
  return orkOf(xml.replace('</innertube>', `</innertube>${mount}`));
}
/** /health's own stamp keys: every error body carries them beside `error`. */
const STAMP = stampOf(await (await worker.fetch(new Request('http://local/health'), undefined, ctx)).json());

it.each([
  { designation: 'F25W', maker: 'AeroTech', delay: 6, displayName: 'F25-6W', custom: undefined },
  { designation: 'F25W', maker: 'AeroTech', delay: 7, displayName: 'F25W', custom: true },
  { designation: 'HP-I1410X', maker: 'Loki', delay: 7, displayName: 'I1410X', custom: undefined },
] as const)('reports the app display name for $designation at $delay s', async ({ designation, maker, delay, displayName, custom }) => {
  const fly = headless.simulateFile;
  const spy = vi.spyOn(headless, 'simulateFile').mockImplementation(async (...args) => {
    const out = await fly(...args);
    for (const record of out.flight.delayResolution.mounts) {
      const motor = out.state.mountMotors[record.mountId]!;
      motor.spec = { ...motor.spec, designation };
      motor.meta = { ...motor.meta, manufacturer: maker, motorId: 'display-name-fixture', delayPolicyMotor: undefined };
      record.flownDelay = delay;
      record.customDelay = custom;
    }
    return out;
  });
  try {
    const response = await worker.fetch(request(bytesOf('reference.ork'), 'reference.ork'), undefined, ctx);
    expect(response.status, await response.clone().text()).toBe(200);
    const { motors } = await response.json();
    expect(motors).toEqual([expect.objectContaining({ designation, displayName, delayS: delay })]);
    expect(motors[0].customDelay).toBe(custom);
  } finally { spy.mockRestore(); }
});

it('reports an out-of-motor EX snapshot as an import refusal before installation', async () => {
  const body = secondaryBody('refused');
  const node = await simulateFile(body, 'refused.ork', { network: 'forbid', reportSeries: 'summary' });
  expect(node.importNote.text).toContain('Embedded EX motor Bad-C6 was not loaded');
  expect(node.build.motorFailures).toEqual([]);
  const response = await worker.fetch(request(body, 'refused.ork'), undefined, ctx);
  expect(response.status).toBe(200);
  const result = await response.json() as { motorFailures: unknown[]; motors: { mount: string }[];
    notes: { import: { text: string } } };
  expect(result.notes.import.text).toContain('Embedded EX motor Bad-C6 was not loaded');
  expect(result.motorFailures).toEqual([]);
  expect(result.motors).toHaveLength(1);
  expect(result.motors.some(m => m.mount === 'Secondary mount')).toBe(false);
});

it('reports a kernel motor refusal with no isolate-history node id: two posts give the same bytes', async () => {
  // Two mounts, each with the C6; the kernel refuses the second mount's motor in every build.
  const body = clusterOfTwo();
  const write = flightRunner.writeMountMotor;
  const spy = vi.spyOn(flightRunner, 'writeMountMotor');
  const post = async () => {
    const seen: string[] = [];
    spy.mockImplementation((rocket, id, spec, ignition) => {
      if (!seen.includes(id)) seen.push(id);
      if (seen.indexOf(id) === 1) throw new Error(`${spec.designation}: refused for this test.`);
      write(rocket, id, spec, ignition);
    });
    const response = await worker.fetch(request(body, 'refused-mount.ork'), undefined, ctx);
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json() as { motorFailures: Record<string, unknown>[] }).motorFailures;
  };
  try {
    const first = await post();
    // Unrelated traffic in the same isolate moves the node-id counter.
    await worker.fetch(request(bytesOf('reference.ork'), 'reference.ork'), undefined, ctx);
    const second = await post();
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(first).toEqual([{ mount: 'Secondary mount', text: 'C6: refused for this test.' }]);
  } finally { spy.mockRestore(); }
}, 60_000);

it('returns an abort event without its kernel node ids', async () => {
  // The kernel's EXCEPTION event names the rocket as its source, so it carries the rocket's node id.
  const fly = headless.simulateFile;
  const spy = vi.spyOn(headless, 'simulateFile').mockImplementation(async (...args) => {
    const out = await fly(...args);
    out.result.events.push({ type: 'EXCEPTION', time: 1, sourceId: 'c99', motorMountId: 'c98', source: 'Reference Rocket' });
    return out;
  });
  try {
    const response = await worker.fetch(request(bytesOf('reference.ork'), 'reference.ork'), undefined, ctx);
    const out = await response.json() as { outcome: string; aborts: { branch: string; reason: string; event: Record<string, unknown> }[] };
    expect(out.outcome).toBe('aborted');
    expect(out.aborts).toEqual([{ branch: 'Reference Rocket', reason: 'EXCEPTION',
      event: { type: 'EXCEPTION', time: 1, source: 'Reference Rocket' } }]);
  } finally { spy.mockRestore(); }
}, 60_000);

it('W1F r3 omits motors after an explicit no-ignition abort and keeps the legacy fallback', async () => {
  const fly = headless.simulateFile;
  let explicitAbort = true;
  const spy = vi.spyOn(headless, 'simulateFile').mockImplementation(async (...args) => {
    const out = await fly(...args);
    out.result.events = explicitAbort ? [{ type: 'SIM_ABORT', time: 0, cause: 'NO_MOTORS_FIRED' }] : [];
    out.result.branches = [];
    return out;
  });
  try {
    const post = () => worker.fetch(request(bytesOf('reference.ork'), 'reference.ork'), undefined, ctx);
    const aborted = await post();
    expect(aborted.status, await aborted.clone().text()).toBe(200);
    const result = await aborted.json() as { outcome: string; aborts: { reason: string }[]; motors: unknown[] };
    expect(result.outcome).toBe('aborted');
    expect(result.aborts.map(a => a.reason)).toEqual(['NO_MOTORS_FIRED']);
    expect(result.motors).toHaveLength(0);
    explicitAbort = false;
    const legacy = await post();
    expect(legacy.status, await legacy.clone().text()).toBe(200);
    expect((await legacy.json() as { motors: unknown[] }).motors).toHaveLength(1);
  } finally { spy.mockRestore(); }
}, 60_000);

it('refuses 9 MiB bodies and declared sizes above 8 MiB with app guidance', async () => {
  for (const input of [request(new Uint8Array(9 * 1024 * 1024)),
    request('x', 'test.ork', { 'Content-Length': String(8 * 1024 * 1024 + 1) })]) {
    const response = await worker.fetch(input, undefined, ctx);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ ...STAMP, error: { code: 'FILE_TOO_LARGE',
      message: expect.stringMatching(/8 MiB.*https:\/\/mmrsim\.mountainmanrockets\.com/) } });
  }
});

it('accepts exactly 8 MiB and parses it, ignoring an in-limit declared size', async () => {
  const body = new Uint8Array(8 * 1024 * 1024);
  body.fill(32);
  const response = await worker.fetch(request(body, 'test.ork', { 'Content-Length': '1' }), undefined, ctx);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: 'INVALID_FILE' } });
});

it('cancels streaming input on the first byte above 8 MiB, even if cancellation fails', async () => {
  let sent = 0;
  let cancelled = false;
  const chunk = new Uint8Array(1024 * 1024);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const bytes = Math.min(chunk.length, 8 * 1024 * 1024 + 1 - sent);
      if (!bytes) throw new Error('Read past the limit.');
      controller.enqueue(chunk.subarray(0, bytes));
      sent += bytes;
    },
    cancel() { cancelled = true; throw new Error('Cancellation failed.'); },
  }, { highWaterMark: 0 });
  const input = new Request('http://local/experimental/fly?filename=stream.ork',
    { method: 'POST', body, duplex: 'half' } as RequestInit & { duplex: 'half' });
  const response = await worker.fetch(input, undefined, ctx);
  expect(response.status).toBe(413);
  expect(cancelled).toBe(true);
  expect(sent).toBe(8 * 1024 * 1024 + 1);
});

it.each([['ork', 'zip'], ['ork', 'gzip'], ['rkt', 'zip'], ['rkt', 'gzip'], ['CDX1', 'zip'], ['CDX1', 'gzip']] as const)(
  'classifies oversized inflated %s in %s as 413 rather than a parse failure', async (ext, compression) => {
    const xml = new Uint8Array(16 * 1024 * 1024 + 1);
    const body = compression === 'zip' ? zipSync({ ['rocket.' + ext]: xml }) : gzipSync(xml);
    const response = await worker.fetch(request(body, 'large.' + ext), undefined, ctx);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ ...STAMP, error: { code: 'FILE_TOO_LARGE',
      message: expect.stringMatching(/16 MiB.*https:\/\/mmrsim\.mountainmanrockets\.com/) } });
  });

it.each([
  ['elements', '<x/>'.repeat(MAX_ELEMENTS)],
  ['depth', '<x>'.repeat(63) + '</x>'.repeat(63)],
  ['comments', '<!---->'.repeat(MAX_NODES)],
  ['processing instructions', '<?a?>'.repeat(MAX_NODES)],
  ['text siblings', 'x<!---->'.repeat(MAX_NODES / 2)],
  ['CDATA siblings', '<![CDATA[x]]>'.repeat(MAX_NODES)],
  ['attributes', '<x ' + Array.from({ length: MAX_NODES }, (_, i) => `a${i}=""`).join(' ') + '/>'],
])('refuses excessive XML %s before constructing any DOM', async (_kind, payload) => {
  const dom = vi.spyOn(DOMParser.prototype, 'parseFromString');
  try {
    const response = await worker.fetch(request(`<openrocket><rocket>${payload}</rocket></openrocket>`), undefined, ctx);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ ...STAMP, error: { code: 'FILE_TOO_LARGE',
      message: expect.stringMatching(/XML.*https:\/\/mmrsim\.mountainmanrockets\.com/) } });
    expect(dom).not.toHaveBeenCalled();
  } finally { dom.mockRestore(); }
});

it.each(['extension', 'rows'] as const)('refuses the kept-content attack shape (%s) past the element budget before any DOM', async shape => {
  // Audit S1-1: stored-flight rows the gate keeps for the DOM (a sample branch holding an
  // <extension/> is kept whole; rows under <simulation> are never omitted). 30,000 rows passed
  // main's 50,000-element budget and built the DOM; two columns keep the test small.
  const xml = keptShapeXml(shape, 30_000, 2);
  const { elements } = xmlStats(xml);
  expect(elements).toBeGreaterThan(MAX_ELEMENTS);
  // Main's budget before the audit: the shape passed it.
  expect(elements).toBeLessThan(50_000);
  const dom = vi.spyOn(DOMParser.prototype, 'parseFromString');
  try {
    const response = await worker.fetch(request(gzipSync(new TextEncoder().encode(xml)), 'kept.ork'), undefined, ctx);
    expect(await response.json()).toEqual({ ...STAMP, error: { code: 'FILE_TOO_LARGE',
      message: `kept.ork: XML element limit is ${MAX_ELEMENTS.toLocaleString('en-US')}. Use https://mmrsim.mountainmanrockets.com for larger files.` } });
    expect(response.status).toBe(413);
    expect(dom).not.toHaveBeenCalled();
  } finally { dom.mockRestore(); }
}, 60_000);

it.each([
  ['rkt', '<RockSimDocument><DesignInformation><RocketDesign>', '</RocketDesign></DesignInformation></RockSimDocument>', '<x/>'.repeat(MAX_ELEMENTS)],
  ['CDX1', '<RASAeroDocument><RocketDesign>', '</RocketDesign></RASAeroDocument>', '<x/>'.repeat(MAX_ELEMENTS)],
  ['rkt', '<RockSimDocument><DesignInformation><RocketDesign>', '</RocketDesign></DesignInformation></RockSimDocument>', '<x>'.repeat(64) + '</x>'.repeat(64)],
  ['CDX1', '<RASAeroDocument><RocketDesign>', '</RocketDesign></RASAeroDocument>', '<x>'.repeat(64) + '</x>'.repeat(64)],
  ['ork', '<openrocket><simulations>', '</simulations></openrocket>', '<simulation/>'.repeat(MAX_ELEMENTS)],
  ['ork', '<openrocket>', '</openrocket>', '<x>'.repeat(64) + '</x>'.repeat(64)],
].flatMap(([ext, open, close, payload]) => ['plain', 'zip', 'gzip'].map(compression => ({
  ext: ext!, compression, xml: open! + payload! + close!,
}))))('refuses excessive $ext XML ($compression) before importer pre-passes', async ({ ext, compression, xml }) => {
  const parts = vi.spyOn(foreignParts, 'refuseOversizedForeignXml');
  const slices = vi.spyOn(extensions, 'extensionXmlBySimulation');
  const dom = vi.spyOn(DOMParser.prototype, 'parseFromString');
  try {
    const bytes = new TextEncoder().encode(xml);
    const body = compression === 'plain' ? bytes
      : compression === 'zip' ? zipSync({ ['rocket.' + ext]: bytes }) : gzipSync(bytes);
    const response = await worker.fetch(request(body, 'flood.' + ext), undefined, ctx);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ ...STAMP, error: { code: 'FILE_TOO_LARGE',
      message: expect.stringMatching(/XML.*https:\/\/mmrsim\.mountainmanrockets\.com/) } });
    expect(parts.mock.calls.length).toBe(0);
    expect(slices.mock.calls.length).toBe(0);
    expect(dom).not.toHaveBeenCalled();
  } finally { parts.mockRestore(); slices.mockRestore(); dom.mockRestore(); }
});

it.each([
  ['ork', '<openrocket><rocket><x></rocket></openrocket>', 'Could not open that .ork file: Not a valid .ork file (XML parse error)'],
  ['rkt', '<RockSimDocument><x></RockSimDocument>', 'Could not open that .rkt file: Not a valid RockSim file (XML parse error)'],
  ['CDX1', '<RASAeroDocument><x></RASAeroDocument>', 'Could not open that .CDX1 file: Not a valid RASAero file (XML parse error)'],
])('keeps the %s malformed-XML message while refusing before pre-passes', async (ext, xml, message) => {
  const parts = vi.spyOn(foreignParts, 'refuseOversizedForeignXml');
  const slices = vi.spyOn(extensions, 'extensionXmlBySimulation');
  try {
    const response = await worker.fetch(request(xml!, 'broken.' + ext), undefined, ctx);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_FILE', message } });
    expect(parts.mock.calls.length).toBe(0);
    expect(slices.mock.calls.length).toBe(0);
  } finally { parts.mockRestore(); slices.mockRestore(); }
});

it('keeps the binary RockSim refusal before XML parsing', async () => {
  const response = await worker.fetch(request('[[RS001024RS]]', 'old.rkt'), undefined, ctx);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: 'INVALID_FILE', message: expect.stringContaining('older BINARY RockSim file') } });
});

it('keeps the extension-byte refusal for XML within the structural budgets', async () => {
  const xml = '<openrocket><simulations><simulation><extension>' + 'x'.repeat(1024 * 1024)
    + '</extension></simulation></simulations></openrocket>';
  const response = await worker.fetch(request(gzipSync(new TextEncoder().encode(xml))), undefined, ctx);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: 'INVALID_FILE',
    message: expect.stringContaining('Simulation extension XML exceeds the limit of 1,048,576 bytes total.') } });
});

it('discloses a floor above the default when the file omits its time step', async () => {
  const out = await simulateFile(bytesOf('reference.ork'), 'reference.ork', { minTimeStepS: 0.1, reportSeries: 'summary' });
  expect(out.timeStepFloor).toEqual({ appStepS: 0.05, flownStepS: 0.1 });
  expect(out.plan.snapshot.launch.timeStepS).toBe(0.1);
  expect(out.run.timeStepS).toBe(0.1);
});

it.each([0.005, 0.01, 0.05, 0.1])('flies at the API floor for an own-file step of %s s and reports changes', async step => {
  const body = timeStepBody(step);
  const node = await simulateFile(body, 'step.ork', { reportSeries: 'summary', minTimeStepS: 0.05 });
  expect(node.plan.snapshot.launch.timeStepS).toBe(Math.max(step, 0.05));
  expect(node.timeStepFloor).toEqual(step < 0.05 ? { appStepS: 0.01, flownStepS: 0.05 } : undefined);
  expect(node.run.timeStepS).toBe(Math.max(step, 0.05));
  const response = await worker.fetch(request(body), undefined, ctx);
  expect(response.status).toBe(200);
  const out = await response.json() as { apogeeM: number; flightTimeS: number; notes: { api: string[]; import: { text: string; group: { lines: { text: string }[] } } } };
  expect(out.apogeeM).toBeCloseTo(node.result.summary.maxAltitude, 8);
  expect(out.flightTimeS).toBeCloseTo(node.result.summary.flightTime, 8);
  expect(out.notes.api).toEqual(step < 0.05
    ? ['The API raised Time step to its minimum setting of 0.05 s. The browser sets it to 0.01 s. The solver can take shorter steps.'] : []);
  for (const text of [out.notes.import.text, ...out.notes.import.group.lines.map(line => line.text)]) {
    expect(text).not.toContain('The simulation time step setting is now 0.01 s');
  }
  if (step === 0.005) {
    expect(out.notes.import.text).toContain('asks for a 0.005 s time step');
    expect(out.notes.import.text).toContain('The browser’s Time step is set to 0.01 s');
  }
}, 60_000);

it('distinguishes API and browser Time step settings at the same display precision', async () => {
  const response = await worker.fetch(request(timeStepBody(0.04999999)), undefined, ctx);
  expect(response.status).toBe(200);
  const out = await response.json() as { notes: { api: string[] } };
  expect(out.notes.api).toEqual([
    'The API raised Time step to its minimum setting of 0.05 s. The browser uses a slightly finer setting. The solver can take shorter steps.',
  ]);
}, 60_000);

it('passes the ten-second watchdog through simulateFile and returns unwrapped 503 without Retry-After', async () => {
  const body = bytesOf('reference.ork');
  // Load the lazy bundled inputs before advancing the host's fake clock.
  await simulateFile(body, 'reference.ork', { reportSeries: 'summary' });
  vi.useFakeTimers();
  void withKernel(() => new Promise(() => {}));
  let armed!: () => void;
  const watchdogArmed = new Promise<void>(resolve => { armed = resolve; });
  const schedule = globalThis.setTimeout;
  const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...args: Parameters<typeof setTimeout>) => {
    const timer = schedule(...args);
    if (args[1] === 10_000) armed();
    return timer;
  }) as typeof setTimeout);
  let settled = false;
  const flight = worker.fetch(request(body), undefined, ctx);
  void flight.then(() => { settled = true; });
  // Authentication hashes asynchronously: start the fake interval when the watchdog really arms.
  try { await watchdogArmed; } finally { timers.mockRestore(); }
  await vi.advanceTimersByTimeAsync(9999);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  const response = await flight;
  expect(response.status).toBe(503);
  expect(response.headers.get('retry-after')).toBeNull();
  expect(await response.json()).toEqual({ ...STAMP, error: { code: 'KERNEL_UNAVAILABLE',
    message: expect.stringMatching(/previous flight.*stopped part-way.*retry/i) } });
  const later = await worker.fetch(request(body), undefined, ctx);
  expect(later.status).toBe(503);
}, 60_000);
