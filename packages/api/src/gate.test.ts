import { afterEach, expect, it, vi } from 'vitest';
import { worker } from './index.js';
import * as headless from '../../app/src/headless/index.js';
import { TEST_KEY, TEST_KEYS, testEnv } from './auth.testSupport.js';
import { reservedBodyBytes } from './body.js';

const ctx = { waitUntil: (_p: Promise<unknown>) => {} };
const request = (route = '/describe', auth: string | null = `Bearer ${TEST_KEY}`, filename = 'test.ork') => {
  const headers = new Headers();
  if (auth !== null) headers.set('Authorization', auth);
  return new Request(`http://local${route}?filename=${filename}`, { method: 'POST', body: 'x', headers });
};
afterEach(() => { vi.restoreAllMocks(); expect(reservedBodyBytes()).toBe(0); });

it('checks path then method before configuration or credentials', async () => {
  expect((await worker.fetch(request('/missing', null), undefined, ctx)).status).toBe(404);
  expect((await worker.fetch(new Request('http://local/describe'), undefined, ctx)).status).toBe(405);
  expect((await worker.fetch(new Request('http://local/health'), undefined, ctx)).status).toBe(200);
  expect((await worker.fetch(request('/health', null), undefined, ctx)).status).toBe(405);
});
it('checks the /nozzles method before configuration or credentials', async () => {
  const response = await worker.fetch(new Request('http://local/nozzles', { method: 'POST' }), undefined, ctx);
  expect(response.status).toBe(405);
  expect(response.headers.get('Allow')).toBe('GET');
  expect(await response.json()).toMatchObject({ error: { code: 'METHOD_NOT_ALLOWED' } });
});
it.each([undefined, '', 'bad', `UPPER:${'a'.repeat(64)}`, `test:${'A'.repeat(64)}`])(
  'fails closed for unusable API_KEYS %s', async API_KEYS => {
    const response = await worker.fetch(request(), { ...testEnv, API_KEYS }, ctx);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'NOT_CONFIGURED' } });
  });
it.each([null, 'Basic x', 'Bearers x', 'Bearer', 'Bearer unknown'])('refuses credentials %s before reading a byte', async header => {
  const input = request('/describe', header);
  const read = vi.spyOn(input.body!, 'getReader');
  const limit = vi.fn(async (_input: { key: string }) => ({ success: true }));
  const response = await worker.fetch(input, { API_KEYS: TEST_KEYS, RATE_LIMITER: { limit } }, ctx);
  expect(response.status).toBe(401);
  expect(response.headers.get('www-authenticate')).toBe('Bearer realm="mmrsim-api"');
  expect(await response.json()).toMatchObject({ error: { code: header === 'Bearer' || header === 'Bearer unknown'
    ? 'API_KEY_INVALID' : 'API_KEY_REQUIRED', message: expect.stringContaining('https://mmrsim.mountainmanrockets.com') } });
  expect(read).not.toHaveBeenCalled();
  expect(limit).not.toHaveBeenCalled();
});
it('accepts mixed-case Bearer, skips malformed lines, and rotates the secret cache', async () => {
  const limit = vi.fn(async (_input: { key: string }) => ({ success: true }));
  for (const API_KEYS of [`bad\n\n${TEST_KEYS},later:${'0'.repeat(64)}`, `other:${'0'.repeat(64)}`, TEST_KEYS]) {
    const response = await worker.fetch(request('/describe', `bEaReR ${TEST_KEY}`), { API_KEYS, RATE_LIMITER: { limit } }, ctx);
    expect(response.status).toBe(API_KEYS.startsWith('other') ? 401 : 400);
  }
  expect(limit.mock.calls).toEqual([[{ key: 'test' }], [{ key: 'test' }]]);
});
it.each([undefined, { limit: async () => ({ success: false }) }])('refuses a missing or exhausted limiter before body and filename', async RATE_LIMITER => {
  const input = new Request('http://local/experimental/fly', request());
  const read = vi.spyOn(input.body!, 'getReader');
  const response = await worker.fetch(input, { API_KEYS: TEST_KEYS, RATE_LIMITER }, ctx);
  expect(response.status).toBe(RATE_LIMITER ? 429 : 503);
  expect(response.headers.get('retry-after')).toBe(RATE_LIMITER ? '60' : null);
  expect(await response.json()).toMatchObject({ error: { code: RATE_LIMITER ? 'RATE_LIMITED' : 'NOT_CONFIGURED' } });
  expect(read).not.toHaveBeenCalled();
});
it('shares three admission slots across routes and retains them after abort until work settles', async () => {
  // Authentication may take longer than the former admission polling window. The aborted request
  // finishes authenticating only after the other two have been admitted (a gate, not a timer), and
  // each request's work is settled by name, never by arrival order (API-FLAKE-1: CI runners admitted
  // the three in another order, the test settled another request's work and then waited forever).
  let openGate!: () => void;
  const othersAdmitted = new Promise<void>(resolve => { openGate = resolve; });
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let digests = 0;
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (...args) => {
    const first = ++digests === 1;
    await new Promise(resolve => setTimeout(resolve, 2000));
    if (first) await othersAdmitted;
    return digest(...args);
  });
  const reject = new Map<string, (e: Error) => void>();
  const admitted: string[] = [];
  let cleaning = false;
  const work = (_data: unknown, filename: string) => new Promise<never>((_, no) => {
    admitted.push(filename);
    if (admitted.includes('fly.ork') && admitted.includes('describe.ork')) openGate();
    if (cleaning) no(new Error('Test cleanup.'));
    else reject.set(filename, no);
  });
  vi.spyOn(headless, 'describeFile').mockImplementation(work as typeof headless.describeFile);
  vi.spyOn(headless, 'simulateFile').mockImplementation(work as typeof headless.simulateFile);
  const pending: Promise<unknown>[] = [];
  const runtime = { waitUntil(p: Promise<unknown>) { pending.push(p); } };
  const controller = new AbortController();
  const active = [worker.fetch(new Request(request('/describe', undefined, 'aborted.ork'), { signal: controller.signal }), testEnv, runtime),
    worker.fetch(request('/experimental/fly', undefined, 'fly.ork'), testEnv, runtime),
    worker.fetch(request('/describe', undefined, 'describe.ork'), testEnv, runtime)];
  try {
    await vi.waitFor(() => { expect(pending, 'Three requests must reach admission.').toHaveLength(3); }, { timeout: 10000, interval: 5 });
    expect(admitted.at(-1), 'The aborted request must be admitted last.').toBe('aborted.ork');
    controller.abort();
    const fourth = worker.fetch(request('/experimental/fly', undefined, 'fourth.ork'), testEnv, runtime);
    active.push(fourth);
    let refused: Response | undefined;
    void fourth.then(response => { refused = response; });
    await vi.waitFor(() => { expect(refused, 'Fourth request must refuse without waiting for a slot.').toBeDefined(); }, { timeout: 10000, interval: 5 });
    expect(refused!.status).toBe(503);
    expect(refused!.headers.get('retry-after')).toBe('5');
    expect(await refused!.json()).toMatchObject({ error: { code: 'KERNEL_BUSY' } });
    expect([...reject.keys()].sort()).toEqual(['aborted.ork', 'describe.ork', 'fly.ork']);
    reject.get('aborted.ork')!(new Error('Finished after client disconnect.'));
    expect((await active[0]!).status).toBe(500);
    const later = worker.fetch(request('/describe', undefined, 'later.ork'), testEnv, runtime);
    active.push(later);
    await vi.waitFor(() => { expect(reject.has('later.ork'), 'A settled slot must admit the later request.').toBe(true); }, { timeout: 10000, interval: 5 });
  } finally {
    cleaning = true;
    openGate();
    for (const no of reject.values()) no(new Error('Test cleanup.'));
    await Promise.all(active);
    await Promise.all(pending);
  }
});

it('compares every configured entry even after matching, and rejects a digest differing only in the final byte', async () => {
  const limit = vi.fn(async (_input: { key: string }) => ({ success: true }));
  const digest = TEST_KEYS.split(':')[1]!;
  const API_KEYS = 'first:' + digest + ',last:' + digest;
  expect((await worker.fetch(request(), { API_KEYS, RATE_LIMITER: { limit } }, ctx)).status).toBe(400);
  expect(limit.mock.calls).toEqual([[{ key: 'last' }]]);
  const wrong = digest.slice(0, -2) + (digest.endsWith('00') ? '01' : '00');
  expect((await worker.fetch(request(), { API_KEYS: 'test:' + wrong, RATE_LIMITER: { limit } }, ctx)).status).toBe(401);
});
