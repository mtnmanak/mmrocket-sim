import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { assertApprovalIsOn, assertStillFree, currentVersion, decide, lastDeployed, liveFault, liveVersion, UPLOAD_STEP, WATCHED, waitUntilLive } from '../../../scripts/api-release.mjs';

const REVIEWED = { protection_rules: [{ type: 'branch_policy' }, { type: 'required_reviewers', reviewers: [{ type: 'User' }] }] };
/** A repository as the gate sees it: files by commit, and API deployments newest first as [sha, ...states]. */
function repository({ environment = REVIEWED, deployments = [['old', 'success', 'in_progress']], files = () => 'same', upload = 'skipped' } = {}) {
  return async (path) => {
    if (path.startsWith('environments/')) return environment;
    if (path.startsWith('deployments?')) return deployments.map(([sha], id) => ({ id, sha }));
    const status = /^deployments\/(\d+)\/statuses/.exec(path);
    if (status) return deployments[Number(status[1])].slice(1).map(state => ({ state, log_url: 'https://github.com/x/y/actions/runs/1/job/77' }));
    if (path === 'actions/jobs/77') return { steps: [{ name: 'Set up job', conclusion: 'success' }, { name: UPLOAD_STEP, conclusion: upload }] };
    const [, file, ref] = /^contents\/(.+)\?ref=(.+)$/.exec(path);
    return file === 'version.json' ? '{"version":"0.284"}' : files(file, ref);
  };
}
const ask = (over = {}, input = {}) => decide({ action: '', sha: 'new', get: repository(over), live: async () => '0.284', ...input });

describe('who approves an API deploy', () => {
  it('lets a release through by itself when nothing that callers rely on has changed', async () => {
    expect(await ask()).toMatchObject({ review: false });
  });

  it.each(WATCHED)('asks the owner when %s has changed, is new, or is gone', async (changed) => {
    for (const [before, now] of [['a', 'b'], [null, 'b'], ['a', null]]) {
      const answer = await ask({ files: (file, ref) => (file !== changed ? 'same' : ref === 'old' ? before : now) });
      expect(answer.review).toBe(true);
      expect(answer.why).toContain(changed);
    }
  });

  it('asks for a delete, for an API that does not answer, and when no finished deploy is known', async () => {
    expect((await ask({}, { action: 'delete' })).review).toBe(true);
    expect((await ask({}, { live: async () => null })).review).toBe(true);
    expect((await ask({ deployments: [] })).review).toBe(true);
    expect((await ask({ deployments: [['x', 'failure', 'waiting'], ['y', 'waiting']] })).review).toBe(true);
  });

  it('compares with the last deploy that finished, not with one that failed or waited', async () => {
    const get = repository({ deployments: [['waited', 'failure', 'waiting'], ['done', 'inactive', 'success'], ['older', 'success']] });
    expect(await lastDeployed(get)).toEqual({ sha: 'done', broken: null });
  });

  it('asks after a way back: by hand in Cloudflare, or by a deploy that failed after its upload', async () => {
    expect(await ask({}, { live: async () => '0.283' })).toMatchObject({ review: true, why: expect.stringContaining('0.283') });
    const deployments = [['overtaken', 'failure'], ['bad', 'failure'], ['old', 'success']];
    expect((await ask({ deployments })).review).toBe(false);
    for (const upload of ['success', 'failure', 'cancelled']) expect((await ask({ deployments, upload })).review).toBe(true);
  });

  it('asks when a failed deploy cannot be looked up, and not for one that never started', async () => {
    const deployments = [['bad', 'failure'], ['old', 'success']];
    const without = change => { const get = repository({ deployments }); return async path => change(path, await get(path)); };
    const review = async change => (await ask({}, { get: without(change) })).review;
    expect(await review((path, answer) => (path === 'actions/jobs/77' ? null : answer))).toBe(true);
    expect(await review((path, answer) => (path.includes('/statuses') ? answer.map(({ state }) => ({ state })) : answer))).toBe(true);
    expect(await review((path, answer) => (path === 'actions/jobs/77' ? { steps: [] } : answer))).toBe(false);
  });

  it('names every reason, not only the first', async () => {
    const { why } = await ask({ files: (file, ref) => ref }, { live: async () => null });
    expect(why).toContain('does not answer');
    expect(why).toContain('contract.json');
  });

  it('stops when the approval is not switched on, also for a run that needs none', async () => {
    for (const environment of [null, {}, { protection_rules: [] }, { protection_rules: [{ type: 'required_reviewers', reviewers: [] }] }]) {
      await expect(ask({ environment })).rejects.toThrow('no required reviewer');
    }
    await expect(assertApprovalIsOn(repository())).resolves.toBeUndefined();
  });

  it('stops rather than deploys when GitHub does not answer', async () => {
    await expect(ask({ files: () => { throw new Error('GitHub answered 500'); } })).rejects.toThrow('500');
  });

  it('stops an upload that nobody approved and that needs approval by now', async () => {
    expect(() => assertStillFree({ review: true, why: 'Changed.' })).toThrow('Changed.');
    expect(() => assertStillFree({ review: false, why: '' })).not.toThrow();
    expect(readFileSync(new URL('../../../scripts/api-release.mjs', import.meta.url), 'utf8'))
      .toContain("if (command === 'regate') return assertStillFree(answer);");
  });

  it('counts a deploy that GitHub closed with "error", as it does for a cancelled one', async () => {
    expect((await ask({ deployments: [['bad', 'error'], ['old', 'success']], upload: 'cancelled' })).review).toBe(true);
  });

  it('watches the contract and every file of the procedure', () => {
    expect([...WATCHED].sort()).toEqual(['.github/workflows/api-deploy.yml', '.github/workflows/test-suites.yml',
      'packages/api/contract.json', 'packages/api/src/contract.test.ts', 'packages/api/wrangler.toml',
      'scripts/api-release.mjs', 'scripts/is-main.mjs', 'scripts/stage-deploy-wrangler.mjs']);
    for (const file of WATCHED) expect(readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8').length).toBeGreaterThan(0);
  });
});

describe('the live check after an upload', () => {
  const answers = (health, describeStatus = 401, code = 'API_KEY_REQUIRED') => async (url) => (url.endsWith('/health')
    ? { status: health ? 200 : 503, json: async () => ({ ok: true, appVersion: health }) }
    : { status: describeStatus, json: async () => ({ error: { code } }) });

  it('accepts the expected version and names every fault', async () => {
    expect(await liveFault('0.285', answers('0.285'))).toBeNull();
    expect(await liveFault('0.285', answers('0.284'))).toContain('0.284');
    expect(await liveFault('0.285', answers(null))).toContain('503');
    expect(await liveFault('0.285', answers('0.285', 500))).toContain('500');
    expect(await liveFault('0.285', answers('0.285', 401, 'NOT_CONFIGURED'))).toContain('401');
    expect(await liveFault('0.285', async () => { throw new Error('refused'); })).toContain('refused');
  });

  it('wants three right answers in a row', async () => {
    const seen = [null, null, 'old', null, null, null];
    const fault = vi.fn(async () => (seen.length ? seen.shift() : 'asked too often'));
    await waitUntilLive('0.285', { fault, pauseMs: 0 });
    expect(fault).toHaveBeenCalledTimes(6);
    await expect(waitUntilLive('0.285', { fault: async () => 'old', limitMs: 30, pauseMs: 5 })).rejects.toThrow('old');
  });

  it('gives an upload with the same version number time to spread before the first question', async () => {
    const started = Date.now();
    let first = 0;
    const fault = async () => { first ||= Date.now(); return null; };
    await waitUntilLive('0.285', { before: '0.285', fault, pauseMs: 0, sameMs: 60 });
    expect(first - started).toBeGreaterThanOrEqual(50);
  });

  it('reads the live version, and null for every other answer', async () => {
    expect(await liveVersion(answers('0.285'))).toBe('0.285');
    expect(await liveVersion(answers(null), 0)).toBeNull();
    expect(await liveVersion(async () => { throw new Error('refused'); }, 0)).toBeNull();
    let asked = 0;
    expect(await liveVersion(async (url) => (++asked < 3 ? answers(null)(url) : answers('0.285')(url)), 0)).toBe('0.285');
  });

  it('reads the version that serves all traffic', () => {
    const id = '0a1b2c3d-0000-4000-8000-000000000001';
    expect(currentVersion(`note\n${JSON.stringify({ id: 'x', versions: [{ version_id: id, percentage: 100 }] }, null, 2)}`)).toBe(id);
    for (const versions of [[], [{ version_id: id, percentage: 50 }], [{ version_id: 'x; rm', percentage: 100 }]]) {
      expect(() => currentVersion(JSON.stringify({ versions }))).toThrow('no version');
    }
  });
});
