/**
 * What .github/workflows/api-deploy.yml asks before and after it uploads the API Worker. No dependencies.
 *
 *   node scripts/api-release.mjs gate      Must the owner approve this run? Writes review=true|false.
 *   node scripts/api-release.mjs current   Reads `wrangler deployments status --json`, writes version=<id>.
 *   node scripts/api-release.mjs live      Does the live API answer, with the version of version.json?
 *
 * Every doubt ends in "the owner approves": no earlier deploy on record, a file that cannot be read, an API that
 * does not answer. And the run stops if the approval itself is not switched on: GitHub creates a missing
 * environment on first use, WITHOUT a reviewer, and the approval job would then pass by itself.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';

export const API = 'https://api.mmrsim.mountainmanrockets.com';
export const REVIEW_ENVIRONMENT = 'api-review';
export const DEPLOY_ENVIRONMENT = 'api-production';
/** A change in one of these since the last deploy waits for the owner. */
export const WATCHED = ['packages/api/contract.json', 'packages/api/wrangler.toml',
  '.github/workflows/api-deploy.yml', 'scripts/api-release.mjs'];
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

/** The commit of the newest deploy that finished, or null. A rejected, failed or rolled-back one does not count. */
export async function lastDeployed(get) {
  const deployments = await get(`deployments?environment=${DEPLOY_ENVIRONMENT}&per_page=30`) ?? [];
  for (const { id, sha } of deployments) {
    const statuses = await get(`deployments/${id}/statuses?per_page=30`) ?? [];
    if (statuses.some(status => status.state === 'success')) return sha;
  }
  return null;
}

export async function assertApprovalIsOn(get) {
  const environment = await get(`environments/${REVIEW_ENVIRONMENT}`);
  const reviewers = environment?.protection_rules?.find(rule => rule.type === 'required_reviewers')?.reviewers ?? [];
  if (!reviewers.length) {
    throw new Error(`The environment ${REVIEW_ENVIRONMENT} has no required reviewer, so nobody would be asked. `
      + 'Set one under Settings > Environments, then start this run again.');
  }
}

/** { review, why } for this run. `health` fetches the live /health answer. */
export async function decide({ action, sha, get, health }) {
  await assertApprovalIsOn(get);
  if (action === 'delete') return { review: true, why: 'This run deletes the API.' };
  if (!await health()) return { review: true, why: 'The live API does not answer. It may have been deleted on purpose.' };
  const last = await lastDeployed(get);
  if (!last) return { review: true, why: 'No finished API deploy is on record.' };
  const changed = [];
  for (const file of WATCHED) {
    const at = ref => get(`contents/${file}?ref=${ref}`, 'application/vnd.github.raw+json');
    const [before, now] = [await at(last), await at(sha)];
    if (before === null || now === null || before !== now) changed.push(file);
  }
  return changed.length
    ? { review: true, why: `Changed since the last API deploy (${last.slice(0, 8)}): ${changed.join(', ')}.` }
    : { review: false, why: `Nothing that callers rely on has changed since the last API deploy (${last.slice(0, 8)}).` };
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
    const response = await fetchImpl(API + path, { ...init, headers: AGENT, signal: AbortSignal.timeout(20_000) });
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

/** Right three times in a row: for some seconds after an upload the old and the new version both answer. */
export async function waitUntilLive(expected, { fault = liveFault, attempts = 30, pauseMs = 5_000 } = {}) {
  let inRow = 0, last = 'not asked';
  for (let i = 0; i < attempts; i++) {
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
  if (command === 'gate') {
    const { review, why } = await decide({ action: process.env.ACTION, sha: process.env.GITHUB_SHA,
      get: github(process.env.GITHUB_REPOSITORY, process.env.GITHUB_TOKEN), health: async () => await liveFault(null) === null });
    console.log(`${review ? 'The owner approves this run' : 'This run deploys by itself'}. ${why}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${review ? '**Needs approval.**' : '**Deploys by itself.**'} ${why}\n`);
    output('review', review);
  } else if (command === 'current') {
    output('version', currentVersion(readFileSync(0, 'utf8')));
  } else if (command === 'live') {
    await waitUntilLive(JSON.parse(readFileSync('version.json', 'utf8')).version);
    console.log('The live API answers with the new version.');
  } else {
    throw new Error('Usage: node scripts/api-release.mjs <gate|current|live>');
  }
}

if (isMain(import.meta.url)) main(process.argv[2]).catch((error) => { console.error(`::error::${error.message}`); process.exitCode = 1; });
