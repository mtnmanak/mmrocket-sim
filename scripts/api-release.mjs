/**
 * What .github/workflows/api-deploy.yml asks before and after it uploads the API Worker. No dependencies.
 *
 *   node scripts/api-release.mjs gate      Must the owner approve this run? Writes review=true|false.
 *   node scripts/api-release.mjs regate    The same question just before the upload; fails if the answer is now yes.
 *   node scripts/api-release.mjs current   Reads `wrangler deployments status --json`, writes version=<id> and app=<n>.
 *   node scripts/api-release.mjs live      Does the live API answer, with the version of version.json?
 *
 * A doubt ends in "the owner approves" (no earlier deploy on record, a watched file that is missing, an API that
 * does not answer), or stops the run (GitHub answers with an error). It guards against mistakes, not against someone who can push to main: they can change this file.
 * The run stops if the approval itself is not switched on: GitHub creates a missing
 * environment on first use, WITHOUT a reviewer, and the approval job would then pass by itself.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';

export const API = 'https://api.mmrsim.mountainmanrockets.com';
export const REVIEW_ENVIRONMENT = 'api-review';
export const DEPLOY_ENVIRONMENT = 'api-production';
/** A change in one of these since the last deploy waits for the owner. */
export const WATCHED = ['packages/api/contract.json', 'packages/api/src/contract.test.ts', 'packages/api/wrangler.toml',
  '.github/workflows/api-deploy.yml', '.github/workflows/test-suites.yml',
  'scripts/api-release.mjs', 'scripts/is-main.mjs', 'scripts/stage-deploy-wrangler.mjs'];
/** The name of the step in api-deploy.yml after which the live API may have changed. */
export const UPLOAD_STEP = 'Upload the built Worker';
// Cloudflare refuses requests without a named client.
const AGENT = { 'User-Agent': 'mmrsim-api-release' };

/** GitHub's REST API for this repository, or null for a 404. */
export function github(repository, token, fetchImpl = fetch) {
  return async (path, accept = 'application/vnd.github+json') => {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}/${path}`, {
      headers: { ...AGENT, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
    return accept.includes('raw') ? response.text() : response.json();
  };
}

/**
 * The commit of the newest deploy that finished, or null, and whether a newer one failed after its upload had begun
 * (`broken`: its commit). A run that was rejected or overtaken never came to its upload and does not count; a failed
 * one that cannot be looked up does.
 */
export async function lastDeployed(get) {
  const deployments = await get(`deployments?environment=${DEPLOY_ENVIRONMENT}&per_page=30`) ?? [];
  let broken = null;
  for (const { id: deployment, sha } of deployments) {
    const statuses = await get(`deployments/${deployment}/statuses?per_page=30`) ?? [];
    if (statuses.some(status => status.state === 'success')) return { sha, broken };
    const failed = statuses.find(status => ['failure', 'error'].includes(status.state));
    if (broken || !failed) continue;
    const id = /\/job\/(\d+)/.exec(failed.log_url ?? '')?.[1];
    const job = id ? await get(`actions/jobs/${id}`) : null;
    const upload = job?.steps?.find(step => step.name === UPLOAD_STEP);
    if (!job || (upload && upload.conclusion !== 'skipped')) broken = sha;
  }
  return { sha: null, broken };
}

export async function assertApprovalIsOn(get) {
  const environment = await get(`environments/${REVIEW_ENVIRONMENT}`);
  const reviewers = environment?.protection_rules?.find(rule => rule.type === 'required_reviewers')?.reviewers ?? [];
  if (!reviewers.length) {
    throw new Error(`The environment ${REVIEW_ENVIRONMENT} has no required reviewer, so nobody would be asked. `
      + 'Set one under Settings > Environments, then start this run again.');
  }
}

/** { review, why } for this run. `live` gives the version that the live API names, or null if it does not answer. */
export async function decide({ action, sha, get, live }) {
  await assertApprovalIsOn(get);
  if (action === 'delete') return { review: true, why: 'This run deletes the API.' };
  const serving = await live();
  const { sha: last, broken } = await lastDeployed(get);
  if (!last) return { review: true, why: 'No finished API deploy is on record.' };
  const reasons = [], changed = [];
  if (!serving) reasons.push('The live API does not answer. It may have been deleted on purpose.');
  const recorded = JSON.parse(await get(`contents/version.json?ref=${last}`, 'application/vnd.github.raw+json') ?? '{}').version;
  if (serving && serving !== recorded) reasons.push(`The live API is ${serving}, but the last finished deploy was ${recorded}. Someone may have gone back to it on purpose.`);
  if (broken) reasons.push(`The deploy of ${broken.slice(0, 8)} failed after its upload, or its log is gone.`);
  for (const file of WATCHED) {
    const at = ref => get(`contents/${file}?ref=${ref}`, 'application/vnd.github.raw+json');
    const [before, now] = [await at(last), await at(sha)];
    if (before === null || now === null || before !== now) changed.push(file);
  }
  if (changed.length) reasons.push(`Changed since the last API deploy (${last.slice(0, 8)}): ${changed.join(', ')}.`);
  return reasons.length ? { review: true, why: reasons.join(' ') }
    : { review: false, why: `Nothing that callers rely on has changed since the last API deploy (${last.slice(0, 8)}).` };
}

/** Just before an upload that nobody approved: throws when it would need approval by now. */
export function assertStillFree({ review, why }) {
  if (review) throw new Error(`This run was let through without approval, and now it needs one. ${why} Start a new run.`);
}

/** The one version that serves all traffic, from Wrangler's JSON. */
export function currentVersion(text) {
  const versions = JSON.parse(text.slice(text.indexOf('{'))).versions ?? [];
  const only = versions.find(version => version.percentage === 100)?.version_id;
  if (!/^[0-9a-f-]{36}$/.test(only ?? '')) throw new Error('Wrangler names no version that serves all traffic.');
  return only;
}

/** Null when the live API is right, else what is wrong. */
export async function liveFault(expected, fetchImpl = fetch) {
  const ask = async (path, init) => {
    const response = await fetchImpl(API + path, { ...init, headers: AGENT, signal: AbortSignal.timeout(10_000) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  try {
    const health = await ask('/health');
    if (health.status !== 200 || health.body?.ok !== true) return `/health answers ${health.status}`;
    if (expected && health.body.appVersion !== expected) return `/health says ${health.body.appVersion}, not ${expected}`;
    // Without a key: this reaches the route, the key check and the error answer, and costs no flight.
    const refused = await ask('/describe?filename=check.ork', { method: 'POST' });
    if (refused.status !== 401 || refused.body?.error?.code !== 'API_KEY_REQUIRED') return `/describe without a key answers ${refused.status}`;
    return null;
  } catch (error) {
    return `no answer (${error.message})`;
  }
}

/**
 * The version that the live API names, or null when it does not answer in three tries. It is the app's version
 * number, so going back by hand to another build with the same number is not seen.
 */
export async function liveVersion(fetchImpl = fetch, pauseMs = 3_000) {
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise(resolve => { setTimeout(resolve, pauseMs); });
    try {
      const response = await fetchImpl(`${API}/health`, { headers: AGENT, signal: AbortSignal.timeout(10_000) });
      const body = response.status === 200 ? await response.json() : null;
      if (body?.ok === true && typeof body.appVersion === 'string') return body.appVersion;
    } catch { /* the next try */ }
  }
  return null;
}

export const LIVE_LIMIT_MS = 180_000;
export const SAME_VERSION_MS = 60_000;

/**
 * Right three times in a row: for some seconds after an upload the old and the new version both answer. When
 * `before` had the same version number, the answers cannot tell them apart, so the first question waits a minute.
 */
export async function waitUntilLive(expected, { before = '', fault = liveFault, limitMs = LIVE_LIMIT_MS, pauseMs = 5_000, sameMs = SAME_VERSION_MS } = {}) {
  if (before === expected) await new Promise(resolve => { setTimeout(resolve, sameMs); });
  let inRow = 0, last = 'not asked';
  for (const end = Date.now() + limitMs; Date.now() < end;) {
    last = await fault(expected);
    inRow = last === null ? inRow + 1 : 0;
    if (inRow === 3) return;
    await new Promise(resolve => { setTimeout(resolve, pauseMs); });
  }
  throw new Error(`The live API is not right: ${last ?? 'it changes between answers'}`);
}

const output = (name, value) => {
  console.log(`${name}=${value}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
};

async function main(command) {
  if (command === 'gate' || command === 'regate') {
    const answer = await decide({ action: process.env.ACTION, sha: process.env.GITHUB_SHA,
      get: github(process.env.GITHUB_REPOSITORY, process.env.GITHUB_TOKEN), live: () => liveVersion() });
    if (command === 'regate') return assertStillFree(answer);
    const { review, why } = answer;
    console.log(`${review ? 'The owner approves this run' : 'This run deploys by itself'}. ${why}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${review ? '**Needs approval.**' : '**Deploys by itself.**'} ${why}\n`);
    output('review', review);
  } else if (command === 'current') {
    output('version', currentVersion(readFileSync(0, 'utf8')));
    output('app', await liveVersion() ?? '');
  } else if (command === 'live') {
    await waitUntilLive(JSON.parse(readFileSync('version.json', 'utf8')).version, { before: process.env.BEFORE });
    console.log('The live API answers with the new version.');
  } else {
    throw new Error('Usage: node scripts/api-release.mjs <gate|regate|current|live>');
  }
}

if (isMain(import.meta.url)) main(process.argv[2]).catch((error) => { console.error(`::error::${error.message}`); process.exitCode = 1; });
