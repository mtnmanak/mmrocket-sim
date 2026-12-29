import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ALTERNATIVE_FIELDS, MEDUSA_FIELDS, MOTOR_FIELDS, projectNozzleRow } from '../../app/src/services/nozzleProjection.mjs';
import { authenticatedWorker } from './auth.testSupport.js';
import { bytesOf, clusterBody, rktWithMotor } from './fixtures.testSupport.js';
import { worker } from './index.js';

/**
 * WHAT A PROGRAM THAT CALLS THE API RELIES ON, as one file: contract.json. Normal releases deploy the API
 * without asking; scripts/api-release.mjs asks the owner first when this file differs from the one last
 * deployed (.github/workflows/api-deploy.yml). So a change here is a decision, not a chore: tell the people
 * who call the API before it goes live, then run `UPDATE_API_CONTRACT=1 npx vitest run src/contract.test.ts`.
 *
 * It holds names and types, not numbers or sentences. A field that keeps its name and changes its MEANING
 * (a unit, a reference point) is invisible to it: raise `meaning` in contract.json by hand for that.
 * Nor does it see that a field is empty (null) in designs other than the ones below.
 * /experimental/fly is for testing and is no contract (README.md), so only its address and errors are here.
 */
const FILE = new URL('../contract.json', import.meta.url);
const source = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const ctx = { waitUntil() {} };
const post = (route: string, body: BodyInit) => authenticatedWorker.fetch(
  new Request(`https://local${route}`, { method: 'POST', body }), undefined, ctx);

/** Every path of a JSON answer with the types seen there. Array items share one path. */
function shape(value: unknown, path = '', into = new Map<string, Set<string>>()): Map<string, Set<string>> {
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (path) into.set(path, (into.get(path) ?? new Set()).add(type));
  if (Array.isArray(value)) for (const item of value) shape(item, `${path}[]`, into);
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) {
    const name = /^[0-9a-f]{24}$/.test(key) ? '<motorId>' : key;
    shape(item, path ? `${path}.${name}` : name, into);
  }
  return into;
}
const listed = (found: Map<string, Set<string>>) => Object.fromEntries([...found].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  .map(([path, types]) => [path, [...types].sort().join(' | ')]));

async function currentContract(meaning: number) {
  const index = source('./index.ts');
  const describe = new Map<string, Set<string>>();
  let link = '';
  for (const [name, body] of [
    ['reference.ork', bytesOf('reference.ork')], ['cluster.ork', clusterBody()], ['kitchensink.ork', bytesOf('kitchensink.ork')],
    ['lemiv-motors.ork', bytesOf('lemiv-motors.ork')], ['ambiguous.rkt', bytesOf('ambiguous-motor-mounts.rkt')],
    ['one.rkt', bytesOf('rocksimTestRocket1.rkt')], ['unknown.rkt', rktWithMotor('ZZ99', 'Nobody', 5)],
    ['stages.CDX1', bytesOf('Three-stage rocket.CDX1')], ['show.CDX1', bytesOf('Show-off.CDX1')],
  ] as const) {
    const answer = await post(`/describe?filename=${name}`, body as BodyInit);
    expect(answer.status, name).toBe(200);
    const json = await answer.json() as { link: string; fragment: string };
    shape(json, '', describe);
    link = json.link.slice(0, json.link.indexOf('.', json.link.indexOf('#')) + 1);
    expect(json.link.endsWith(json.fragment)).toBe(true);
  }
  const get = async (route: string) => (await authenticatedWorker.fetch(new Request(`https://local${route}`), undefined, ctx)).json();
  // The envelope from an answer. The fields of a motor from the code, and their types from every motor there is.
  const nozzles = await get('/nozzles?motorId=' + /"([0-9a-f]{24})"/.exec(source('../../app/src/data/nozzles.json'))![1]);
  expect(nozzles.nozzles.motors.length).toBeGreaterThan(0);
  const refusal = await worker.fetch(new Request('https://local/describe', { method: 'POST' }), { API_KEYS: 'x:' + '0'.repeat(64) } as never, ctx);
  expect(refusal.status).toBe(401);
  const wrongKey = await worker.fetch(new Request('https://local/describe', { method: 'POST', headers: { Authorization: 'Bearer wrong' } }),
    { API_KEYS: 'x:' + '0'.repeat(64) } as never, ctx);
  expect(await wrongKey.clone().json()).toMatchObject({ error: { code: 'API_KEY_INVALID' } });
  const toml = source('../wrangler.toml');
  return {
    meaning,
    host: /pattern = "([^"]+)"/.exec(toml)![1],
    rateLimit: /simple = (\{[^}]+\})/.exec(toml)![1],
    routes: ['GET /health', 'GET /nozzles', 'POST /describe', 'POST /experimental/fly'],
    paths: [...new Set([...index.matchAll(/url\.pathname [!=]== '([^']+)'/g)].map(m => m[1]!))].sort(),
    query: [...new Set([...index.matchAll(/searchParams\.(get(?:All)?)\('([^']+)'\)/g)].map(m => m[2]!))].sort(),
    aero: /AERO_CHOICES = (\[[^\]]+\])/.exec(index)?.[1] ?? 'see AERO_CHOICES',
    linkStartsWith: link,
    errors: [...new Set([...['./index.ts', './auth.ts', './admission.ts', './body.ts'].flatMap(name =>
      [...source(name).matchAll(/'([A-Z]{2,}(?:_[A-Z0-9]+)+|[A-Z]+_[A-Z]+)'/g)].map(m => m[1]!))])].filter(name => name !== 'RATE_LIMITER').sort(),
    // Only the codes with a fixed status; a refused flight takes its code from the engine.
    status: listed([...index.matchAll(/error\('([A-Z_]+)',.*?, (4\d\d|5\d\d)[,)]/g)].reduce(
      (codes, [, code, status]) => codes.set(code!, (codes.get(code!) ?? new Set()).add(status!)),
      new Map([['API_KEY_REQUIRED', new Set([String(refusal.status)])], ['API_KEY_INVALID', new Set([String(wrongKey.status)])]]))),
    limits: Object.fromEntries([...(index + source('./body.ts')).matchAll(/const (MAX_(?:API_BODY_BYTES|API_INFLATED_BYTES|NOZZLE_MOTOR_IDS)) = ([^;]+);/g)].map(m => [m[1]!, m[2]!])),
    health: listed(shape(await get('/health'))),
    nozzles: listed(new Map([...shape(nozzles)].filter(([path]) => !path.startsWith('nozzles.motors[].')))),
    nozzleMotor: listed(shape((JSON.parse(source('../../app/src/data/nozzles.json')) as { motors: Parameters<typeof projectNozzleRow>[0][] }).motors.map(projectNozzleRow), 'motor')),
    nozzleFields: { motor: MOTOR_FIELDS, alternative: ALTERNATIVE_FIELDS, medusa: MEDUSA_FIELDS },
    error: listed(shape(await refusal.json())),
    describe: listed(describe),
  };
}

it('contract.json says what callers rely on; a change here asks the owner before the deploy', async () => {
  const committed = JSON.parse(readFileSync(FILE, 'utf8')) as { meaning: number };
  const now = await currentContract(committed.meaning);
  if (process.env['UPDATE_API_CONTRACT']) writeFileSync(FILE, JSON.stringify(now, null, 2) + '\n');
  else expect(now).toEqual(committed);
});
