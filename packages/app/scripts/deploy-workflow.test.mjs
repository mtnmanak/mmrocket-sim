/**
 * .github/workflows/deploy.yml checks every pull request into main and deploys
 * only main (audit 2026-09-30). A Dependabot PR used to get no run at all, so
 * its gate was whatever someone ran by hand before merging — and in this repo
 * the merge IS the deploy. A pull-request run is only safe if three things
 * hold, and each is pinned here because each fails silently:
 *
 *   - the deploy job refuses it. On a pull_request run github.ref is
 *     refs/pull/<n>/merge, but on pull_request_target it is the BASE branch,
 *     main, and that event's runs hold the repository's secrets;
 *   - it never shares the deploy's concurrency group, so production jobs
 *     never wait behind pull request checks;
 *   - and, as in every checkout here, the token is not left in .git/config
 *     while `npm ci` runs every dependency's install script.
 *
 * GitHub starts no workflow for a push or a PR made with a run's own
 * GITHUB_TOKEN, which is how motors-refresh.yml opens its weekly PR.
 * The refresh job runs typecheck, lint, tests and build on the new data.
 * The tests below pin the npm commands shared with the deploy build.
 *
 * Read as text, the way scripts/upstream-advisories.mjs reads the wrangler pin:
 * no YAML parser is installed, and these files keep one key per line.
 */
import { LIVE_LIMIT_MS, SAME_VERSION_MS, UPLOAD_STEP as API_UPLOAD_STEP } from '../../../scripts/api-release.mjs';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { FREEZE_STEP, INPUT_ARTIFACT, REFRESH_JOB, SEAL_STEP, UPLOAD_STEP, SOURCE_REPO, SOURCE_WORKFLOW_FILE, SOURCE_WORKFLOW_NAME } from './catalogue-source.mjs';

const workflow = (name) => readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8')
  .split(/\r?\n/).map((l) => l.replace(/\s+#.*$/, ''));
const DEPLOY = workflow('deploy.yml');
const REFRESH = workflow('motors-refresh.yml');
const CATALOGUE = workflow('catalogue-publish.yml');
const SUITES = workflow('test-suites.yml');
const API_DEPLOY = workflow('api-deploy.yml');

it('Dec21:S5b-3 limits every refresh job to canonical main', () => {
  for (const job of ['week', 'refresh', 'publish']) {
    expect(value(path(REFRESH, 'jobs', job), 'if')).toContain("github.ref == 'refs/heads/main'");
  }
});

it('Dec21:S5b-b1 checks the published refresh run before the shared ref or PR is changed', () => {
  const publish = path(REFRESH, 'jobs', 'publish').join('\n');
  const guard = publish.indexOf('"$published_run" -gt "$GITHUB_RUN_NUMBER"');
  expect(guard).toBeGreaterThan(0);
  expect(guard).toBeLessThan(publish.indexOf('git push --force-with-lease'));
  expect(guard).toBeLessThan(publish.indexOf('gh pr close'));
});

function findBash() {
  if (process.platform !== 'win32') return 'bash';
  const candidates = [];
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
    candidates.push(resolve(exec, '../../../bin/bash.exe'), resolve(exec, '../../../../bin/bash.exe'));
  } catch { /* no git on PATH */ }
  candidates.push('C:/Program Files/Git/bin/bash.exe');
  return candidates.find(candidate => existsSync(candidate)) ?? null;
}

const BASH = findBash();

function runRefreshBranchGuard(branchPresent, forkFirst = false) {
  const step = steps(REFRESH, 'publish').find(step => value(step, 'id') === 'branch');
  const script = child(step, 'run').map(line => line.slice(10)).join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'refresh-branch-'));
  const output = join(dir, 'out').replaceAll('\\', '/');
  const head = 'a'.repeat(40);
  const base = 'b'.repeat(40);
  const parent = 'c'.repeat(40);
  const dispatch = 'd'.repeat(40);
  const fork = 'e'.repeat(40);
  const commit = JSON.stringify({ commit: { message: branchPresent ? 'Hand edit' : 'Refresh\n\nRefresh-Run-Number: 50' },
    parents: [{ sha: parent }] });
  const forkCommit = JSON.stringify({ commit: { message: 'Refresh\n\nRefresh-Run-Number: 99' } });
  try {
    const stubs = `
      git() {
        case "$*" in
          'ls-remote --refs origin refs/heads/chore/motors-refresh')
            ${branchPresent ? `printf '%s\\t%s\\n' '${head}' 'refs/heads/chore/motors-refresh'` : ':'} ;;
          *) echo "unexpected git call: $*" >&2; return 7 ;;
        esac
      }
      gh() {
        case "$*" in
          'pr list --base main --head chore/motors-refresh --state closed --json comments,isCrossRepository --jq '*) echo 0 ;;
          'pr list --base main --head chore/motors-refresh --state all --json headRefOid,isCrossRepository --jq [.[] | select(.isCrossRepository | not)][0].headRefOid // empty')
            ${branchPresent ? 'return 7' : `echo '${head}'`} ;;
          # The old query would take the fork when it appears first.
          'pr list --base main --head chore/motors-refresh --state all --limit 1 --json headRefOid --jq .[0].headRefOid // empty')
            ${forkFirst ? `echo '${fork}'` : 'return 7'} ;;
          'api repos/mtnmanak/mmrocket-sim/commits/${head}') printf '%s\\n' '${commit}' ;;
          'api repos/mtnmanak/mmrocket-sim/commits/${fork}') printf '%s\\n' '${forkCommit}' ;;
          'api repos/mtnmanak/mmrocket-sim/compare/main...${head} --jq .merge_base_commit.sha') echo '${base}' ;;
          'api repos/mtnmanak/mmrocket-sim/compare/main...${fork} --jq .merge_base_commit.sha') echo '${base}' ;;
          'api repos/mtnmanak/mmrocket-sim/compare/${base}...${dispatch} --jq .status') echo ahead ;;
          'api repos/mtnmanak/mmrocket-sim/compare/${parent}...${dispatch} --jq .status')
            echo '${branchPresent ? 'diverged' : 'ahead'}' ;;
          *) echo "unexpected gh call: $*" >&2; return 7 ;;
        esac
      }
      jq() {
        local input
        IFS= read -r input
        case "$*:$input" in
          '-er .parents[0].sha:'*) echo '${parent}' ;;
          '-r .commit.message | split('*':${commit}')
            ${branchPresent ? 'echo' : 'echo 50'} ;;
          '-r .commit.message | split('*':${forkCommit}') echo 99 ;;
          *) echo "unexpected jq call: $*" >&2; return 7 ;;
        esac
      }
    `;
    const result = spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', '-c', `${stubs}\n${script}`], {
      env: { ...process.env, BRANCH: 'chore/motors-refresh', GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: 'mtnmanak/mmrocket-sim', GITHUB_SHA: dispatch, GITHUB_RUN_NUMBER: branchPresent || forkFirst ? '51' : '49' },
      encoding: 'utf8',
    });
    return { ...result, output: existsSync(output) ? readFileSync(output, 'utf8') : '' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!BASH)('motors-refresh.yml publish branch guard, run under bash', () => {
  it('Dec21:S5b-b1 refuses an older run after the newer proposal branch is deleted', () => {
    const result = runRefreshBranchGuard(false);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('A newer refresh already owns this branch');
    expect(result.output).toBe('');
  });

  it('Dec21:S5b-b1 accepts a newer run when a hand edit follows the published commit', () => {
    const result = runRefreshBranchGuard(true);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toBe(`head=${'a'.repeat(40)}\n`);
  });

  it('Dec21:S10c-b2 ignores a fork proposal with a higher run number', () => {
    const result = runRefreshBranchGuard(false, true);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toBe('head=\n');
  });
});

it('Dec21:S10c-b2 closes an open proposal after a successful no-change refresh', () => {
  const publish = path(REFRESH, 'jobs', 'publish');
  expect(value(publish, 'if')).toContain("needs.refresh.result == 'success'");
  expect(publish.join('\n')).toContain('gh pr close "$n" --comment');
  expect(publish.join('\n')).toContain("needs.refresh.outputs.open-pr == 'false'");
});

it('Dec21:S5b-b2 checks catalogue ancestry before planning', () => {
  const plan = path(CATALOGUE, 'jobs', 'plan').join('\n');
  const guard = plan.indexOf('catalogue-source.mjs ancestry');
  expect(guard).toBeGreaterThan(0);
  expect(guard).toBeLessThan(plan.indexOf('catalogue-publish.mjs plan'));
});

const indentOf = (l) => l.length - l.trimStart().length;
const isContent = (l) => l.trim() !== '' && !l.trim().startsWith('#');
const mappingLine = (line) => line.replace(/^(\s*)(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))[ \t]*:/, '$1$2$3$4:');

/** The lines nested under `key`, found at the shallowest indent of `lines`; null when absent. */
function child(lines, key) {
  lines = lines.map(mappingLine);
  const top = Math.min(...lines.filter(isContent).map(indentOf));
  const at = lines.findIndex((l) => isContent(l) && indentOf(l) === top && l.trim().startsWith(`${key}:`));
  if (at < 0) return null;
  let end = at + 1;
  while (end < lines.length && (!isContent(lines[end]) || indentOf(lines[end]) > top)) end++;
  return lines.slice(at + 1, end);
}

/** The scalar on `key`'s own line, at the shallowest indent of `lines`; undefined when absent. */
function value(lines, key) {
  if (!lines) return undefined;
  lines = lines.map(mappingLine);
  const top = Math.min(...lines.filter(isContent).map(indentOf));
  const line = lines.find((l) => isContent(l) && indentOf(l) === top && l.trim().startsWith(`${key}:`));
  return line === undefined ? undefined : line.trim().slice(key.length + 1).trim();
}

const path = (lines, ...keys) => keys.reduce((ls, k) => (ls ? child(ls, k) : null), lines);

/** A job's steps, each as mapping lines (its `- ` turned into indentation). */
function steps(lines, job) {
  const body = path(lines, 'jobs', job, 'steps');
  const top = Math.min(...body.filter(isContent).map(indentOf));
  const out = [];
  for (const l of body) {
    if (isContent(l) && indentOf(l) === top && l.trim().startsWith('- ')) out.push([l.replace('- ', '  ')]);
    else if (out.length) out[out.length - 1].push(l);
  }
  return out;
}

/** The one-line `run:` commands of a job, in order. */
const runs = (lines, job) => steps(lines, job).map((s) => value(s, 'run')).filter((r) => r && r !== '|');

function reservedStepEnvOverrides(catalogue = CATALOGUE) {
  const reserved = [];
  for (const [lines, jobs] of [[REFRESH, ['week', 'refresh', 'publish']], [catalogue, ['validate', 'plan', 'approve', 'catalogue']]]) {
    for (const job of jobs) for (const step of steps(lines, job)) {
      const keys = (child(step, 'env') ?? []).filter(isContent).map(l => l.trim().split(':')[0]);
      reserved.push(...keys.filter(key => /^(GITHUB_|RUNNER_)/.test(key)));
    }
  }
  return reserved;
}

/**
 * A GitHub Actions expression over event, ref and run ID: string
 * literals, == != && || ! and parentheses — what these workflows use. Anything
 * else throws, so a test cannot pass by misreading an expression.
 */
function evaluate(expr, { event, ref, runId = '1' }) {
  const tokens = expr.match(/'[^']*'|github\.event_name|github\.ref|github\.run_id|==|!=|&&|\|\||!|\(|\)|\s+/g) ?? [];
  if (tokens.join('') !== expr) throw new Error(`expression this test cannot read: ${expr}`);
  const js = tokens.map((t) => ({
    'github.event_name': JSON.stringify(event), 'github.ref': JSON.stringify(ref), 'github.run_id': JSON.stringify(runId),
    '==': '===', '!=': '!==',
  })[t] ?? t).join('');
  return Function(`"use strict"; return (${js});`)();
}

/** A workflow value with `${{ }}` in it, as Actions interpolates it. */
const interpolate = (text, ctx) => text.replace(/\$\{\{(.*?)\}\}/g, (_, e) => String(evaluate(e.trim(), ctx)));

const PUSH_MAIN = { event: 'push', ref: 'refs/heads/main' };
const RUN_MAIN = { event: 'workflow_dispatch', ref: 'refs/heads/main' };
const PR = (n) => ({ event: 'pull_request', ref: `refs/pull/${n}/merge` });

function isolatedPagesWorkflow(text) {
  if (/(?:^[ \t]*|:[ \t]+|[[{,][ \t]*|^[ \t]*-[ \t]+)[&*][^\s[\]{},]+/m.test(text)) return false;
  const source = text.replace(/\r\n/g, '\n').replace(/^[ \t]*#[^\n]*/gm, '')
    .replace(/^(\s*(?:- )?)(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))[ \t]*:/gm, '$1$2$3$4:');
  const properties = (block, indent) => {
    const keys = [...block.matchAll(new RegExp(`^ {${indent}}([\\w-]+):`, 'gm'))];
    return keys.map((key, i) => ({ name: key[1], text: block.slice(key.index, keys[i + 1]?.index) }));
  };
  const secret = /\bsecrets\b/i;
  const root = properties(source, 0);
  if (root.some(field => field.name !== 'jobs' && secret.test(field.text))) return false;
  const jobs = properties(root.find(field => field.name === 'jobs')?.text ?? '', 2);
  const build = jobs.find(field => field.name === 'build')?.text ?? '';
  if (!build || secret.test(build) || /^ {4}environment:/m.test(build)) return false;
  if (jobs.some(field => field.name !== 'deploy' && secret.test(field.text))) return false;
  const deploy = jobs.find(field => field.name === 'deploy')?.text ?? '';
  const fields = properties(deploy, 4);
  if (fields.some(field => field.name !== 'steps' && secret.test(field.text))) return false;
  const deploySteps = (fields.find(field => field.name === 'steps')?.text ?? '').split(/^ {6}- /m).slice(1);
  const installs = (step) => {
    // Flow mappings can put run after another field; exclude following fields.
    const flowRun = step.trimStart().startsWith('{')
      ? step.match(/[{,][ \t]*["']?run["']?[ \t]*:[ \t]*("[^"]*"|'[^']*'|[^,}]*)/)?.[1] : undefined;
    let run = (flowRun ?? step.match(/(?:^|\n {8})run:[ \t]*([^\n]*(?:\n(?:[ \t]*(?=\n|$)| {9,}[^\n]*))*)/)?.[1] ?? '').trim();
    if (/^>[+-]?\n/.test(run)) run = run.replace(/^>[+-]?\n/, '').replace(/\n/g, ' ');
    if ((run.startsWith('"') && run.endsWith('"')) || (run.startsWith("'") && run.endsWith("'"))) run = run.slice(1, -1);
    const aliases = new Set(['install', 'ci', 'i', 'clean-install', 'add', 'in', 'ic', 'it', 'isntall', 'install-clean', 'install-test']);
    return run.split(/\n|&&|\|\||[;|]/).some(command => {
      const tokens = command.trim().split(/\s+/);
      while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] ?? '')) tokens.shift();
      if (tokens.shift() !== 'npm') return false;
      while (tokens[0]?.startsWith('-')) {
        const option = tokens.shift();
        if (!option.includes('=') && tokens[0] && !tokens[0].startsWith('-') && !aliases.has(tokens[0])) tokens.shift();
      }
      return aliases.has(tokens[0] ?? '');
    });
  };
  // Preserve the base API whole-step guard as well as the newer scalar checks.
  return deploySteps.some(installs)
    && !deploySteps.some(step => (/run\s*:\s*['"]?npm (install|ci)/.test(step) || installs(step)) && secret.test(step));
}

it('isolates Pages build and npm installers from secrets', () => {
  const text = readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  expect(isolatedPagesWorkflow(text)).toBe(true);
  for (const reference of ['secrets.X', "secrets['X']", 'secrets["X"]', 'toJSON(secrets)']) {
    for (const quote of ['', "'", '"']) {
      const env = `${quote}env${quote} :\n      TOKEN: \u0024{{ ${reference} }}`;
      for (const name of ['build', 'oldest-browser', 'preflight', 'deploy']) {
        expect.soft(isolatedPagesWorkflow(text.replace(`\n  ${name}:`, `\n  ${name}:\n    ${env}`)), `${name} ${env}`).toBe(false);
      }
      expect.soft(isolatedPagesWorkflow(`${quote}env${quote}:\n  TOKEN: \u0024{{ ${reference} }}\n${text}`)).toBe(false);
      expect.soft(isolatedPagesWorkflow(`${text}\n${quote}env${quote}:\n  TOKEN: \u0024{{ ${reference} }}\n`)).toBe(false);
      expect.soft(isolatedPagesWorkflow(text.replace('run: npm ci --prefix', `${quote}env${quote}:\n          TOKEN: \u0024{{ ${reference} }}\n        run: npm ci --prefix`))).toBe(false);
    }
  }
  for (const run of ['npm ci', 'npm install', 'npm i', 'npm clean-install', 'npm --prefix packages/app ci',
    '"npm ci"', "'npm i'", '|\n          npm ci', '>\n          npm\n          ci', 'NODE_ENV=production npm ci']) {
    expect.soft(isolatedPagesWorkflow(text.replace(/run: npm ci --prefix[^\n]*/, `run: ${run}`)), `clean ${run}`).toBe(true);
    const changed = text.replace(/( {2}deploy:[\s\S]*? {4}steps:\n)/,
      `$1      - "run" : ${run}\n        env:\n          TOKEN: \u0024{{ secrets.X }}\n`);
    expect(changed).not.toBe(text);
    expect.soft(isolatedPagesWorkflow(changed), run).toBe(false);
  }
  expect.soft(isolatedPagesWorkflow(text.replace('  build:', '  build:\n    environment: production'))).toBe(false);
});

it('handles final-round blank lines, comments and nine-space block contents', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  for (const run of ['|\n          # install\n          npm i evil-pkg',
    '|\n          echo prep\n\n          npm i evil-pkg', '|\n         npm i evil-pkg']) {
    const clean = workflow.replace(/run: npm ci --prefix[^\n]*/, `run: ${run}`);
    expect.soft(isolatedPagesWorkflow(clean), `clean ${run}`).toBe(true);
    for (const name of ['deploy']) {
      const changed = workflow.replace(new RegExp(`(  ${name}:[\\s\\S]*?    steps:\\n)`),
        `$1      - run: ${run}\n        env:\n          TOKEN: \u0024{{ secrets.CLOUDFLARE_API_TOKEN }}\n`);
      expect(changed).not.toBe(workflow);
      expect.soft(isolatedPagesWorkflow(changed), `${name} ${run}`).toBe(false);
    }
  }
});

it('preserves r5 f6a59fae whole-step rejection across Pages installer layouts', () => {
  const text = readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  expect(isolatedPagesWorkflow(text)).toBe(true);
  const layouts = [
    '{\n          run: npm ci,\n          env: { T: "TOKEN" } }',
    '{ name: x,\n          run: npm ci, env: { T: "TOKEN" } }',
    '{ env: { T: "TOKEN" },\n          run: npm ci }',
    '  run: npm ci\n          env:\n            T: "TOKEN"',
    '{ env: { run: harmless, T: "TOKEN" }, run: npm ci }',
  ];
  for (const layout of layouts) {
    const clean = text.replace(/( {2}deploy:[\s\S]*? {4}steps:\n)/, `$1      - ${layout}\n`);
    expect(clean).not.toBe(text);
    expect.soft(isolatedPagesWorkflow(clean), `clean ${layout}`).toBe(true);
    const changed = clean.replace('"TOKEN"', '"${{ secrets.X }}"');
    // Exact f6a59fae whole-step install/secret predicate and step boundary.
    const baseRejects = changed.split(/^ {6}- /m).slice(1).some(step =>
      /run: npm (?:install|ci)\b/.test(step) && /\bsecrets\s*(?:\.|\[)/.test(step));
    expect(baseRejects, layout).toBe(true);
    const currentAccepts = isolatedPagesWorkflow(changed);
    expect.soft(currentAccepts, layout).toBe(false);
    expect.soft(baseRejects && currentAccepts, `new rejection must contain base: ${layout}`).toBe(false);
  }
});

it('rejects r4 secret-bearing Pages flow-mapping installers', () => {
  const text = readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  expect(isolatedPagesWorkflow(text)).toBe(true);
  for (const run of ['run: npm ci', '"run" : "npm install"', "'run': 'npm i'"]) {
    for (const fields of [`${run}, env: { T: "TOKEN" }`, `env: { T: "TOKEN" }, ${run}`]) {
      const clean = text.replace(/( {2}deploy:[\s\S]*? {4}steps:\n)/, `$1      - { ${fields} }\n`);
      expect(clean).not.toBe(text);
      expect.soft(isolatedPagesWorkflow(clean), `clean ${fields}`).toBe(true);
      expect.soft(isolatedPagesWorkflow(clean.replace('"TOKEN"', '"${{ secrets.X }}"')), fields).toBe(false);
    }
  }
});

it('rejects YAML anchors and aliases in both owned deploy workflows', () => {
  const assertNoReferences = (text) => expect(text).not.toMatch(/(?:^[ \t]*|:[ \t]+|[[{,][ \t]*|^[ \t]*-[ \t]+)[&*][^\s[\]{},]+/m);
  for (const name of ['deploy.yml', 'api-deploy.yml']) {
    const text = readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8');
    assertNoReferences(text);
    for (const token of ['&tok ${{ secrets.X }}', '*tok', '&.tok ${{ secrets.X }}', '*.tok', '&:tok value', '*?tok', '&@tok value']) {
      expect(() => assertNoReferences(`${text}\nenv:\n  TOKEN: ${token}\n`)).toThrow();
    }
    for (const anchor of ['.tok', ':tok', '?tok', '@tok', '\u96ea']) {
      const anchored = text.replace('CLOUDFLARE_API_TOKEN: $', `CLOUDFLARE_API_TOKEN: &${anchor} $`);
      expect(anchored).not.toBe(text);
      expect(() => assertNoReferences(anchored)).toThrow();
      if (name === 'deploy.yml') {
        expect(isolatedPagesWorkflow(anchored)).toBe(false);
        expect(isolatedPagesWorkflow(anchored.replace('  deploy:', `  deploy:\n    env:\n      TOKEN: *${anchor}`))).toBe(false);
        expect(isolatedPagesWorkflow(text.replace('  deploy:', `  deploy:\n    env:\n      TOKEN: *${anchor}`))).toBe(false);
      }
    }
  }
});

describe('deploy.yml — pull requests get the gate, only main deploys', () => {
  it('runs on a pull request into main, as on a push to it', () => {
    expect(value(path(DEPLOY, 'on', 'pull_request'), 'branches')).toBe('[main]');
    expect(value(path(DEPLOY, 'on', 'push'), 'branches')).toBe('[main]');
  });

  it('SL-g5/SL-g7: checks every workflow with a verified actionlint before npm ci', () => {
    const build = steps(DEPLOY, 'build');
    expect(value(path(DEPLOY, 'jobs', 'build'), 'continue-on-error')).toBeUndefined();
    const lint = build.filter((step) => step.some((line) => isContent(line) && /\bactionlint\b/i.test(line)));
    expect(lint).toHaveLength(1);
    const [step] = lint;
    const checkout = build.findIndex((s) => value(s, 'uses')?.startsWith('actions/checkout@'));
    expect(checkout).toBeGreaterThanOrEqual(0);
    expect(build.indexOf(step)).toBeGreaterThan(checkout);
    const firstInstall = build.findIndex((s) => {
      const commands = [value(s, 'run') ?? '', ...(child(s, 'run') ?? [])];
      return commands.some((line) => /^\s*['"]?npm[ \t]+ci\b/.test(line));
    });
    expect(build.indexOf(step)).toBeLessThan(firstInstall);
    expect(value(step, 'shell')).toBe('bash');
    expect(value(step, 'working-directory')).toBeUndefined();
    expect(value(step, 'if')).toBeUndefined();
    expect(value(step, 'continue-on-error')).toBeUndefined();
    expect(step.filter(isContent).join('\n')).not.toMatch(/\bsecrets\b/i);
    expect(child(step, 'env')?.filter(isContent).map((line) => line.trim())).toEqual([
      'ACTIONLINT_VERSION: "1.7.12"',
      'ACTIONLINT_SHA256: "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8"',
    ]);
    // Pin the order and the final argument-free invocation as well as the commands.
    expect(value(step, 'run')).toBe('|');
    expect(child(step, 'run')?.filter(isContent).map((line) => line.trim())).toEqual([
      'asset="actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz"',
      'archive="$RUNNER_TEMP/$asset"',
      'curl -fsSL --retry 5 --retry-delay 5 --retry-all-errors --output "$archive" "https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/$asset"',
      'echo "$ACTIONLINT_SHA256  $archive" | sha256sum --check --strict',
      'tar -xzf "$archive" -C "$RUNNER_TEMP" actionlint',
      'shellcheck --version',
      '"$RUNNER_TEMP/actionlint"',
    ]);
  });

  it('deploys a push to main or a Run workflow from main, and never a pull request', () => {
    const when = value(path(DEPLOY, 'jobs', 'preflight'), 'if');
    expect(evaluate(when, PUSH_MAIN)).toBe(true);
    expect(evaluate(when, RUN_MAIN)).toBe(true);
    expect(evaluate(when, PR(7))).toBe(false);
    // pull_request_target's github.ref is the base branch, and its runs hold
    // the secrets: refused by the event, not by the ref.
    expect(evaluate(when, { event: 'pull_request_target', ref: 'refs/heads/main' })).toBe(false);
    expect(evaluate(when, { event: 'workflow_dispatch', ref: 'refs/heads/feature' })).toBe(false);
    // The build job has no `if`: a pull request runs the whole gate.
    expect(value(path(DEPLOY, 'jobs', 'build'), 'if')).toBeUndefined();
  });

  it('keeps pull requests and non-main dispatches out of production concurrency groups', () => {
    const group = (ctx) => interpolate(value(path(DEPLOY, 'concurrency'), 'group'), ctx);
    const apiGroup = (ctx) => interpolate(value(path(API_DEPLOY, 'concurrency'), 'group'), ctx);
    const cancel = (ctx) => interpolate(value(path(DEPLOY, 'concurrency'), 'cancel-in-progress'), ctx);
    expect(group(PUSH_MAIN)).toBe('deploy-check-1');
    expect(group({ ...RUN_MAIN, runId: '2' })).toBe('deploy-check-2');
    expect(apiGroup(RUN_MAIN)).toBe('api-check-1');
    expect(apiGroup({ ...RUN_MAIN, runId: '2' })).toBe('api-check-2');
    expect(group(PR(7))).toBe('deploy-check-refs/pull/7/merge');
    expect(group(PR(7))).not.toBe(group(PR(8)));
    for (const forWorkflow of [group, apiGroup]) {
      const dispatch = (ref) => ({ ...RUN_MAIN, ref });
      const branch = dispatch('refs/heads/feature');
      expect(forWorkflow(branch)).not.toBe(forWorkflow(RUN_MAIN));
      expect(forWorkflow(branch)).not.toBe(forWorkflow(dispatch('refs/heads/hotfix')));
      expect(forWorkflow(branch)).not.toBe(forWorkflow(dispatch('refs/tags/feature')));
    }
    // A newer push to the same PR replaces its check run.
    expect(cancel(PUSH_MAIN)).toBe('false');
    expect(cancel(PR(7))).toBe('true');
  });

  it('leaves no git credential in any checkout of either workflow', () => {
    const assertCheckouts = (suites) => {
      const checkouts = [[DEPLOY, 'build'], [DEPLOY, 'deploy'], [API_DEPLOY, 'build'], [API_DEPLOY, 'deploy'], [API_DEPLOY, 'delete'], [REFRESH, 'refresh'], [REFRESH, 'publish'], [CATALOGUE, 'validate'], [CATALOGUE, 'plan'], [CATALOGUE, 'catalogue'], [suites, 'suite'], [suites, 'stability-worker']]
        .flatMap(([lines, job]) => steps(lines, job).filter((s) => value(s, 'uses')?.startsWith('actions/checkout@'))
          .map((s) => [job, value(child(s, 'with') ?? [''], 'persist-credentials')]));
      expect(checkouts).toEqual([['build', 'false'], ['deploy', 'false'], ['build', 'false'], ['deploy', 'false'], ['delete', 'false'], ['refresh', 'false'], ['publish', 'false'], ['validate', 'false'], ['plan', 'false'], ['catalogue', 'false'], ['suite', 'false'], ['stability-worker', 'false']]);
    };
    assertCheckouts(SUITES);
    expect(() => assertCheckouts(SUITES.map((l) => l.replace('persist-credentials: false', 'persist-credentials: true')))).toThrow();
  });

  it('runs the deploy build npm scripts in order on a motor refresh, along with npm test', () => {
    // npm ci installs; everything after it that is `npm run …` or `npm test` is the gate.
    const assertGates = (deploy, refresh) => {
      const gate = runs(deploy, 'build').filter((r) => /^npm (run |test\b)/.test(r));
      expect(gate).toEqual(['npm run typecheck', 'npm run lint -- --max-warnings 0', 'npm run build']);
      expect(runs(refresh, 'refresh').filter((r) => /^npm (run |test\b)/.test(r)))
        .toEqual(['npm run typecheck', 'npm run lint -- --max-warnings 0', 'npm test', 'npm run build']);
    };
    assertGates(DEPLOY, REFRESH);
    expect(() => assertGates(DEPLOY.map((l) => l.replace('run: npm run build', 'run: npm test')), REFRESH)).toThrow();
    expect(() => assertGates(DEPLOY, REFRESH.filter((l) => !l.includes('run: npm test')))).toThrow();
    const gate = runs(DEPLOY, 'build').filter((r) => /^npm (run |test\b)/.test(r));
    const refresh = runs(REFRESH, 'refresh');
    expect(refresh.filter((r) => gate.includes(r))).toEqual(gate);
    // ...on the refreshed data: after the refresh step, not before it.
    const refreshSteps = steps(REFRESH, 'refresh');
    const fetching = refreshSteps.findIndex((s) => s.some((l) => l.includes('node packages/app/scripts/fetch-motor-db.mjs --full-out')));
    expect(fetching).toBeGreaterThanOrEqual(0);
    expect(refreshSteps.findIndex((s) => value(s, 'run') === gate[0])).toBeGreaterThan(fetching);
    const body = refreshSteps[fetching].join('\n');
    expect(body.indexOf('fetch-motor-curves.mjs')).toBeGreaterThan(body.indexOf('fetch-motor-db.mjs'));
    expect(body.indexOf('scripts/build-user-guide.mjs')).toBeGreaterThan(body.indexOf('fetch-motor-curves.mjs'));
    // The optional superset must be the ONLY divergence from the hand-run command.
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
    const commands = child(refreshSteps[fetching], 'run').filter(isContent).map((l) => l.trim()
      .replace(/ --full-out "[^"]+"/, ''));
    expect(commands).toEqual(pkg.scripts['motors:refresh'].split('&&').map((s) => s.trim()));
  });
});

const productionWrites = [
  [DEPLOY, 'deploy', 'pages deploy packages/app/dist --project-name=online-open-rocket --branch=main'],
  [API_DEPLOY, 'deploy', 'deploy dist/index.js --no-bundle --minify=false'],
  [API_DEPLOY, 'delete', 'delete --force'],
];

const productionJobs = productionWrites.map(([workflow, job]) => ({
  workflow, job, writer: `${workflow === API_DEPLOY ? 'Worker' : 'Pages'} ${job}`,
}));

const apiAutomaticEligibility = [
  "github.event_name == 'workflow_run'",
  "github.event.workflow_run.conclusion == 'success'",
  "github.event.workflow_run.head_branch == 'main'",
  'github.event.workflow_run.head_repository.full_name == github.repository',
  "(github.event.workflow_run.event == 'push' || github.event.workflow_run.event == 'workflow_dispatch')",
  'github.event.workflow_run.head_sha == github.sha',
].join(' && ');
const apiDeployAction = `((github.event_name == 'workflow_dispatch' && inputs.action == 'deploy') || (${apiAutomaticEligibility}))`;

/** Steps up to and including the one that writes to Cloudflare; the API deploy checks the live answer after it. */
const untilWrite = (workflow, job) => {
  const list = steps(workflow, job);
  const after = list.findIndex(step => value(step, 'name') === 'Ask the live API');
  return after < 0 ? list : list.slice(0, after);
};

it('retains the API Worker artifact for 35 days to cover the approval window', () => {
  const assertRetention = (workflow) => {
    const upload = steps(workflow, 'build').find(step => value(step, 'uses')?.startsWith('actions/upload-artifact@')
      && value(child(step, 'with'), 'name') === 'api-worker');
    expect(upload).toBeDefined();
    expect(value(child(upload, 'with'), 'retention-days')).toBe('35');
  };
  assertRetention(API_DEPLOY);
  const changed = API_DEPLOY.map(line => line.replace('retention-days: 35', 'retention-days: 3'));
  expect(changed).not.toEqual(API_DEPLOY);
  expect(() => assertRetention(changed)).toThrow();
});

it.each(productionJobs)('lets $writer reuse successful preflight on retry', ({ workflow, job }) => {
  const preflight = path(workflow, 'jobs', 'preflight');
  const write = path(workflow, 'jobs', job);
  const api = workflow === API_DEPLOY;
  const expectedCondition = api
    ? `${job === 'delete' ? "inputs.action == 'delete'" : apiDeployAction} && github.ref == 'refs/heads/main'`
    : "(github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main'";
  expect(value(write, 'needs')).toBe(job === 'delete' ? '[preflight, approve]' : api ? '[build, test, preflight, approve]' : '[build, test, oldest-browser, preflight]');
  // A delete dispatch skips build and test. The delete job's only dependency is preflight, but GitHub's implicit
  // success() also fails on a skipped ancestor, so without an explicit status function the delete would skip and the
  // run would end green with nothing deleted (W4A round-3 review). The deploy writers' ancestors all run.
  // The API deploy asks for each ancestor by name: approve is skipped when nothing needs the owner.
  expect(value(write, 'if')).toBe(job === 'delete'
    ? `\${{ !cancelled() && ${expectedCondition} && needs.preflight.result == 'success' && needs.approve.result == 'success' }}`
    : api ? `\${{ !cancelled() && ${expectedCondition} && needs.preflight.result == 'success' && needs.build.result == 'success' && needs.test.result == 'success' && (needs.approve.result == 'success' || (needs.approve.result == 'skipped' && needs.preflight.outputs.review == 'false')) }}`
      : `${expectedCondition} && needs.preflight.result == 'success'`);
  expect(preflight, job).not.toBeNull();
  expect(child(preflight, 'concurrency')).toBeNull();
  expect(value(preflight, 'needs')).toBe('[build, test]');
  expect(value(preflight, 'if')).toBe(api
    ? `\${{ github.ref == 'refs/heads/main' && !cancelled() && (inputs.action == 'delete' || (${apiDeployAction} && needs.build.result == 'success' && needs.test.result == 'success')) }}`
    : expectedCondition);
  expect(preflight.filter(isContent).join('\n')).not.toMatch(/\bsecrets\b|environment:|continue-on-error/);
  const [check] = steps(workflow, 'preflight');
  expect(value(check, 'shell')).toBe('bash');
  expect(value(check, 'if')).toBeUndefined();
  expect(child(check, 'run').filter(isContent).map(l => l.trim())).toEqual([
    'tip=$(git ls-remote --exit-code "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" refs/heads/main | cut -f1)',
    'if [[ "$tip" != "$GITHUB_SHA" ]]; then',
    'echo "::error::This run is no longer at the tip of main. Start a new run from main."',
    'exit 1',
    'fi',
  ]);
});

// The automatic API trigger follows a successful Deploy from main. Verification of a new `queue:` key in the
// production writer would still require a main run (W4A round 3; board row W4-r10).
it.each(productionJobs)('serialises $writer in its production group without cancelling', ({ workflow, job }) => {
  const concurrency = path(workflow, 'jobs', job, 'concurrency');
  expect(value(concurrency, 'group')).toBe(workflow === API_DEPLOY ? 'api-deploy' : 'deploy-online-open-rocket');
  expect(value(concurrency, 'cancel-in-progress')).toBe('false');
  expect(value(concurrency, 'queue')).toBeUndefined();
  expect(value(path(workflow, 'concurrency'), 'queue')).toBeUndefined();
});

it('installs and starts the locked Wrangler on the credential-free Node 22 build runner', () => {
  const build = path(DEPLOY, 'jobs', 'build');
  expect(value(build, 'if')).toBeUndefined();
  expect(value(build, 'runs-on')).toMatch(/^ubuntu-\d+\.\d+$/);
  expect(build.filter(isContent).join('\n')).not.toMatch(/\bsecrets\b|environment:/);
  const list = steps(DEPLOY, 'build');
  const setup = list.find(s => value(s, 'uses')?.startsWith('actions/setup-node@'));
  const smoke = list.find(s => value(s, 'name') === 'Verify the locked Wrangler install');
  expect(value(child(setup, 'with'), 'node-version')).toBe('22');
  expect(smoke).toBeDefined();
  expect(list.indexOf(smoke)).toBeGreaterThan(list.indexOf(setup));
  expect(value(smoke, 'if')).toBeUndefined();
  expect(value(smoke, 'continue-on-error')).toBeUndefined();
  expect(value(smoke, 'shell')).toBe('bash');
  expect(value(child(smoke, 'env'), 'WRANGLER_SEND_METRICS')).toBe('"false"');
  const commands = child(smoke, 'run').filter(isContent).map(l => l.trim());
  expect(commands).toEqual([
    expect.stringMatching(/^pin=wrangler@\d+\.\d+\.\d+$/),
    'stage="$RUNNER_TEMP/deploy-wrangler"',
    'node scripts/stage-deploy-wrangler.mjs "$stage" "$pin"',
    'npm ci --prefix "$stage" --ignore-scripts --no-audit',
    'version=$("$stage/node_modules/.bin/wrangler" --version)',
    'echo "Wrangler $version"',
    '[[ "$version" == "${pin#wrangler@}" ]]',
  ]);
});

it('rejects stale or unverified main commits immediately before each Cloudflare write', () => {
  for (const [workflow, job] of productionWrites) {
    const list = untilWrite(workflow, job);
    const guard = list.at(-2);
    expect(value(guard, 'name'), job).toBe('Require the current main commit');
    expect(value(guard, 'shell')).toBe('bash');
    expect(value(guard, 'if')).toBeUndefined();
    expect(value(guard, 'continue-on-error')).toBeUndefined();
    expect(child(guard, 'run').filter(isContent).map(l => l.trim())).toEqual([
      'tip=$(git ls-remote --exit-code origin refs/heads/main | cut -f1)',
      'if [[ "$tip" != "$GITHUB_SHA" ]]; then',
      'echo "::error::This run is no longer at the tip of main. Start a new run from main."',
      'exit 1',
      'fi',
    ]);
  }
});

it('S11-g4 disables Wrangler telemetry in the production Pages publish step', () => {
  const publish = steps(DEPLOY, 'deploy').find(s => value(s, 'name') === 'Publish the Pages build');
  expect(value(child(publish, 'env'), 'WRANGLER_SEND_METRICS')).toBe('"false"');
});

const lockedInstall = 'npm ci --prefix "$RUNNER_TEMP/deploy-wrangler" --ignore-scripts --no-audit';
function assertLockedInstall(list, job) {
  const installers = list.flatMap(step => {
    const run = value(step, 'run');
    const commands = /^[|>]/.test(run ?? '') ? child(step, 'run').filter(isContent).join('\n') : run ?? '';
    return [...commands.matchAll(/(?:^|[;&|\n])[ \t]*npm[ \t]+(?:ci|clean-install|install-clean|ic|install|i|add)\b/g)]
      .map(() => step);
  });
  expect(installers.map(step => value(step, 'run')), job).toEqual([lockedInstall]);
  return installers[0];
}

it.each([
  ['second staged npm ci', ['        run: npm ci --prefix "$RUNNER_TEMP/deploy-wrangler" --no-audit']],
  ['second npm install in a block', ['        run: |', '          npm install wrangler']],
])('rejects a %s in a production write job', (_name, added) => {
  for (const [workflow, job] of productionWrites) {
    const list = untilWrite(workflow, job);
    const pinned = list.findIndex(step => value(step, 'run') === lockedInstall);
    expect(pinned).toBeGreaterThanOrEqual(0);
    expect(() => assertLockedInstall(list.toSpliced(pinned + 1, 0, added), job)).toThrow();
  }
});

it('installs and executes only locked Wrangler for each Cloudflare write', () => {
  for (const [workflow, job, command] of productionWrites) {
    const list = untilWrite(workflow, job);
    const allSteps = steps(workflow, job);
    const install = assertLockedInstall(allSteps, job);
    const stage = allSteps[allSteps.indexOf(install) - 1];
    for (const step of [stage, install, list.at(-2), list.at(-1)]) {
      expect(value(step, 'if')).toBeUndefined();
      expect(value(step, 'continue-on-error')).toBeUndefined();
    }
    const checkout = child(list[0], 'with');
    expect(value(checkout, 'sparse-checkout-cone-mode')).toBe('false');
    expect(child(checkout, 'sparse-checkout').filter(isContent).map(l => l.trim())).toEqual([
      '/.gitignore', '/package.json', '/package-lock.json',
      ...(workflow === API_DEPLOY ? ['/packages/api/wrangler.toml'] : []),
      ...(workflow === API_DEPLOY && job === 'deploy' ? ['/scripts/api-release.mjs'] : []), '/scripts/is-main.mjs', '/scripts/stage-deploy-wrangler.mjs',
      ...(workflow === API_DEPLOY && job === 'deploy' ? ['/version.json'] : []),
    ]);
    expect(value(stage, 'run')).toMatch(/^node scripts\/stage-deploy-wrangler\.mjs "\$RUNNER_TEMP\/deploy-wrangler" wrangler@\d+\.\d+\.\d+$/);
    const write = list.at(-1);
    expect(value(write, 'run')).toBe(`'"$RUNNER_TEMP/deploy-wrangler/node_modules/.bin/wrangler" ${command}'`);
    expect(value(write, 'working-directory')).toBe(workflow === API_DEPLOY ? 'packages/api' : undefined);
    expect(value(child(write, 'env'), 'CLOUDFLARE_API_TOKEN')).toBe('${{ secrets.CLOUDFLARE_API_TOKEN }}');
    expect(value(child(write, 'env'), 'CLOUDFLARE_ACCOUNT_ID')).toBe('${{ secrets.CLOUDFLARE_ACCOUNT_ID }}');
    expect(list.filter(s => value(s, 'uses')?.startsWith('cloudflare/wrangler-action@'))).toEqual([]);
  }
});

it('checks the live API after the upload and brings the version before back if it is wrong', () => {
  const list = steps(API_DEPLOY, 'deploy');
  const at = name => list.findIndex(step => value(step, 'name') === name);
  const [before, regate, tip, upload, live, back] = ['Note the version that serves now', 'Does it still need no approval?', 'Require the current main commit',
    'Upload the built Worker', 'Ask the live API', 'Bring the version before back'].map(at);
  expect([before, regate, tip, upload, live, back]).toEqual([0, 1, 2, 3, 4, 5].map(i => before + i));
  expect(value(list[regate], 'if')).toBe("${{ needs.approve.result != 'success' }}");
  expect(value(list[regate], 'run')).toBe('node scripts/api-release.mjs regate');
  expect(value(list[upload], 'name')).toBe(API_UPLOAD_STEP);
  // Its own limit, well inside the job's: a job that runs out of time would never reach the way back.
  expect(Number(value(list[live], 'timeout-minutes'))).toBeLessThan(Number(value(path(API_DEPLOY, 'jobs', 'deploy'), 'timeout-minutes')) / 2);
  expect(back).toBe(list.length - 1);
  expect(['before', 'upload', 'live'].map(id => list.findIndex(step => value(step, 'id') === id))).toEqual([before, upload, live]);
  expect(value(list[live], 'run')).toBe('node scripts/api-release.mjs live');
  for (const name of ['if', 'continue-on-error']) expect(value(list[live], name)).toBeUndefined();
  expect(value(list[back], 'if')).toBe("${{ (failure() || cancelled()) && steps.upload.outcome != 'skipped' && steps.live.outcome != 'success' && steps.before.outputs.version != '' }}");
  // The step must outlast the wait and one more round of questions; the job must outlast the step.
  expect(Number(value(list[live], 'timeout-minutes')) * 60_000).toBeGreaterThan(LIVE_LIMIT_MS + SAME_VERSION_MS + 30_000);
  expect(SAME_VERSION_MS).toBeGreaterThanOrEqual(60_000);
  expect(value(child(list[live], 'env'), 'BEFORE')).toBe('${{ steps.before.outputs.app }}');
  for (const step of list) expect(value(step, 'continue-on-error'), value(step, 'name')).toBeUndefined();
  expect(value(child(list[before], 'env'), 'APPROVED')).toBe('${{ needs.approve.result }}');
  // The version reaches the shell through the environment, never through text in the command.
  expect(value(list[back], 'run')).toContain('/node_modules/.bin/wrangler" rollback "$VERSION" --config packages/api/wrangler.toml');
  expect(value(child(list[back], 'env'), 'VERSION')).toBe('${{ steps.before.outputs.version }}');
});

it.skipIf(!BASH)('goes on without a version to go back to only when the owner approved', () => {
  const step = steps(API_DEPLOY, 'deploy').find(s => value(s, 'name') === 'Note the version that serves now');
  // The two programs become functions: Wrangler answers or fails, and api-release.mjs passes its input on.
  const script = child(step, 'run').filter(isContent).map(l => l.trim()).join('\n')
    .replace('"$RUNNER_TEMP/deploy-wrangler/node_modules/.bin/wrangler"', 'wrangler').replace('node scripts/api-release.mjs current', 'current');
  const run = (known, approved) => spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', '-c',
    `wrangler() { return ${known ? 0 : 1}; }\ncurrent() { cat; }\n${script}`], { encoding: 'utf8', env: { ...process.env, APPROVED: approved } }).status;
  expect([run(true, 'success'), run(true, 'skipped'), run(false, 'success'), run(false, 'skipped')]).toEqual([0, 0, 0, 1]);
});

describe('branch-tests.yml — the same gate for a ci/ branch, under its own name', () => {
  const BRANCH = workflow('branch-tests.yml');

  it('starts only for a pushed ci/ branch and never bears the name of the deploy', () => {
    expect(value(BRANCH, 'name')).toBe('Branch tests');
    expect(value(DEPLOY, 'name')).toBe('Deploy');
    expect(child(BRANCH, 'on').filter(isContent).map((l) => l.trim())).toEqual(['push:', "branches: ['ci/**']"]);
  });

  it('runs deploy.yml itself, read-only, and passes no secret on', () => {
    const jobs = child(BRANCH, 'jobs').filter(isContent).map((l) => l.trim());
    expect(jobs).toEqual(['gate:', 'uses: ./.github/workflows/deploy.yml', 'permissions:', 'contents: read']);
    expect(child(BRANCH, 'permissions').filter(isContent).map((l) => l.trim())).toEqual(['contents: read']);
    expect(BRANCH.filter(isContent).join('\n')).not.toMatch(/secret/i);
    // Callable without inputs, so the called gate cannot be thinned out.
    expect((child(path(DEPLOY, 'on'), 'workflow_call') ?? []).filter(isContent)).toEqual([]);
  });

  it('cannot reach production: a called run keeps the branch as its ref', () => {
    for (const job of ['preflight', 'deploy']) {
      const when = value(path(DEPLOY, 'jobs', job), 'if');
      expect(when).toContain("github.ref == 'refs/heads/main'");
    }
    expect(evaluate(value(path(DEPLOY, 'jobs', 'preflight'), 'if'), { event: 'push', ref: 'refs/heads/ci/M5B-r3' })).toBe(false);
  });
});

describe('both workflows — one pinned runner image', () => {
  // ubuntu-latest moves on GitHub's date, not on a commit here. The image moves
  // only by a commit that changes all jobs, including the catalogue publisher.
  it('runs all seven jobs on the same explicit image, never a -latest label', () => {
    const assertImages = (suites) => {
      const images = [[DEPLOY, 'build'], [DEPLOY, 'deploy'], [API_DEPLOY, 'build'], [API_DEPLOY, 'deploy'], [API_DEPLOY, 'delete'], [REFRESH, 'week'], [REFRESH, 'refresh'], [REFRESH, 'publish'], [CATALOGUE, 'validate'], [CATALOGUE, 'plan'], [CATALOGUE, 'catalogue'], [suites, 'suite'], [suites, 'stability-worker']]
        .map(([lines, job]) => value(path(lines, 'jobs', job), 'runs-on'));
      expect(images).toHaveLength(13);
      for (const image of images) expect(image).toMatch(/^ubuntu-\d\d\.\d\d$/);
      expect(new Set(images).size).toBe(1);
    };
    assertImages(SUITES);
    for (const image of ['ubuntu-latest', 'ubuntu-26.04']) {
      expect(() => assertImages(SUITES.map((l) => l.replace('ubuntu-24.04', image)))).toThrow();
    }
  });
});

/** Static include entries, using the same one-key-per-line format as steps. */
function matrixEntries(lines) {
  const entries = [];
  for (const line of path(lines, 'jobs', 'suite', 'strategy', 'matrix', 'include') ?? []) {
    if (!isContent(line)) continue;
    if (line.trim().startsWith('- ')) entries.push([line.replace('- ', '  ')]);
    else entries.at(-1)?.push(line);
  }
  const scalar = (entry, key) => value(entry, key)?.replace(/^(['"])(.*)\1$/, '$2');
  return entries.map((entry) => ({ name: scalar(entry, 'name'), workspace: scalar(entry, 'workspace'), shard: scalar(entry, 'shard') }));
}

describe('test-suites.yml — the sharded suite', () => {
  const rootTest = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).scripts.test;
  const replace = (lines, from, to) => lines.flatMap((l) => l.replace(from, to).split('\n'));

  it('keeps the app project-aware sequencer wired and single-project suites explicit', () => {
    const config = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
    // Code only: a commented-out setting must not satisfy the guard (Codex
    // review, round 2). Only comments that START a line are stripped: the
    // config's glob strings ('**/node_modules/**') hold `/*` and `*/` too.
    const code = (text) => text.replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/[^\n]*/gm, '');
    const assertSequencer = (text) => {
      expect(code(text)).toMatch(/^\s*import \{ ProjectShardSequencer \} from '\.\/scripts\/project-shard-sequencer\.mjs';$/m);
      expect(code(text)).toMatch(/^\s*sequence: \{ sequencer: ProjectShardSequencer \},$/m);
    };
    assertSequencer(config);
    const line = '    sequence: { sequencer: ProjectShardSequencer },';
    expect(config.includes(line)).toBe(true);
    for (const to of ['    sequence: { sequencer: OtherSequencer },', `    // ${line.trim()}`, `    /* ${line.trim()} */`, '']) {
      expect(() => assertSequencer(config.replace(line, to))).toThrow();
    }
    expect(() => assertSequencer(config.replace("import { ProjectShardSequencer }", "// import { ProjectShardSequencer }"))).toThrow();
    for (const file of ['../../engine/vitest.config.ts', '../../api/vitest.config.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      const assertSingleProject = (text) => expect(text).not.toMatch(/\bprojects\s*:/);
      assertSingleProject(source);
      expect(() => assertSingleProject(source + '\nprojects: []')).toThrow();
    }
  });

  it('pins every suite action to a release commit', () => {
    const source = readFileSync(new URL('../../../.github/workflows/test-suites.yml', import.meta.url), 'utf8');
    const count = ['suite', 'stability-worker'].flatMap(job => steps(SUITES, job)).filter((s) => value(s, 'uses')).length;
    assertPinnedActions(source, count);
    const unpinned = source.replace(/actions\/checkout@[a-f0-9]{40}/, 'actions/checkout@main');
    expect(unpinned).not.toBe(source);
    expect(() => assertPinnedActions(unpinned, count)).toThrow();
  });

  it('covers exactly the workspaces in the local serial test command', () => {
    const assertWorkspaces = (lines, script) => {
      const local = [...script.matchAll(/npm run test -w (\S+)/g)].map((m) => m[1]);
      expect([...new Set(matrixEntries(lines).map((e) => e.workspace))].sort()).toEqual([...new Set(local)].sort());
    };
    assertWorkspaces(SUITES, rootTest);
    expect(() => assertWorkspaces(SUITES, rootTest + ' && npm run test -w @online-openrocket/new')).toThrow();
    expect(() => assertWorkspaces(replace(SUITES, '@online-openrocket/engine', '@online-openrocket/extra'), rootTest)).toThrow();
  });

  it('has complete, unique shard partitions for each workspace', () => {
    const assertShards = (lines) => {
      const entries = matrixEntries(lines);
      expect(entries.length).toBeGreaterThan(0);
      for (const ws of new Set(entries.map((e) => e.workspace))) {
        const shards = entries.filter((e) => e.workspace === ws).map((e) => e.shard);
        if (shards.length === 1 && shards[0] === '') continue;
        const parsed = shards.map((s) => s?.match(/^--shard=([1-9]\d*)\/([1-9]\d*)$/));
        for (const shard of parsed) expect(shard).not.toBeNull();
        const n = Number(parsed[0][2]);
        expect(new Set(parsed.map((m) => Number(m[2])))).toEqual(new Set([n]));
        expect(shards.length).toBe(n);
        expect(parsed.map((m) => Number(m[1])).sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
      }
    };
    assertShards(SUITES);
    const dropped = SUITES.filter((_, i) => {
      const at = SUITES.findIndex((l) => l.includes('- name: app 3/4'));
      return i < at || i > at + 2;
    });
    expect(() => assertShards(dropped)).toThrow();
    const at = SUITES.findIndex((l) => l.includes('- name: app 3/4'));
    expect(() => assertShards([...SUITES.slice(0, at), ...SUITES.slice(at, at + 3), ...SUITES.slice(at)])).toThrow();
    for (const [from, to] of [['--shard=3/4', '--shard=2/4'], ['--shard=3/4', '--shard=3/5'], ['--shard=3/4', ''], ["shard: ''", "shard: '--shard=1/2'"]]) {
      expect(() => assertShards(replace(SUITES, from, to))).toThrow();
    }
  });

  it('installs, checks workspace links and builds the engine before the exact suite command', () => {
    const commands = ['npm ci', 'node scripts/check-workspace-links.mjs', 'npm run build -w @online-openrocket/engine',
      'npm run test -w ${{ matrix.workspace }} -- ${{ matrix.shard }}'];
    const assertCommands = (lines) => expect(runs(lines, 'suite')).toEqual(commands);
    assertCommands(SUITES);
    for (const command of commands) {
      expect(() => assertCommands(replace(SUITES, `run: ${command}`, `run: ${command} --wrong`))).toThrow();
    }
    const reversed = [...SUITES];
    const ci = reversed.findIndex((l) => l.includes('run: npm ci'));
    const build = reversed.findIndex((l) => l.includes('run: npm run build'));
    [reversed[ci], reversed[build]] = [reversed[build], reversed[ci]];
    expect(() => assertCommands(reversed)).toThrow();
  });

  it('is callable only, read-only and independent, and lets all shards finish', () => {
    const assertBoundary = (lines) => {
      expect(path(lines, 'on').filter(isContent).map((l) => l.trim())).toEqual(['workflow_call:']);
      expect(value(path(lines, 'jobs', 'suite', 'strategy'), 'fail-fast')).toBe('false');
      expect(lines.filter(isContent).join('\n')).not.toMatch(/\bsecrets\b|^\s*concurrency:/m);
      for (const permissions of [path(lines, 'permissions'), path(lines, 'jobs', 'suite', 'permissions')]) {
        expect(permissions.filter(isContent).map((l) => l.trim())).toEqual(['contents: read']);
      }
    };
    assertBoundary(SUITES);
    for (const [from, to] of [['workflow_call:', 'push:'], ['workflow_call:', 'workflow_call:\n  push:'],
      ['workflow_call:', 'workflow_call:\n    inputs:\n      unused: {}'], ['fail-fast: false', 'fail-fast: true'],
      ['contents: read', 'contents: write']]) {
      expect(() => assertBoundary(replace(SUITES, from, to))).toThrow();
    }
    for (const line of ['secrets: inherit', 'concurrency: tests', '    concurrency: tests']) {
      expect(() => assertBoundary([...SUITES, line])).toThrow();
    }
  });

  it('can neither skip a shard nor let a failing one through to deploy', () => {
    // A step or job `if` can run zero tests; `continue-on-error` lets deploy
    // proceed after a red shard. Neither has a place in this workflow (Codex
    // review of a80752a3, 2 Nov 2026).
    const assertBlocking = (lines) => expect(lines.filter(isContent).join('\n')).not.toMatch(/^\s*(?:- )?(?:if|continue-on-error):/m);
    assertBlocking(SUITES);
    const suite = 'run: npm run test -w ${{ matrix.workspace }} -- ${{ matrix.shard }}';
    expect(SUITES.some((l) => l.includes(suite))).toBe(true);
    for (const to of [`${suite}\n        if: false`, `${suite}\n        continue-on-error: true`]) {
      expect(() => assertBlocking(replace(SUITES, suite, to))).toThrow();
    }
    // Both limits: the suite matrix (20) and the stability worker (15). A limit
    // that is no longer in the file makes its mutation a no-op, and this fails.
    for (const limit of ['timeout-minutes: 20', 'timeout-minutes: 15']) {
      for (const to of [`${limit}\n    continue-on-error: true`, `${limit}\n    if: false`]) {
        expect(() => assertBlocking(replace(SUITES, limit, to))).toThrow();
      }
    }
  });

  it('makes deployment depend on the unconditional reusable test gate exactly once', () => {
    const assertGate = (lines) => {
      const test = path(lines, 'jobs', 'test');
      expect(value(test, 'uses')).toBe('./.github/workflows/test-suites.yml');
      expect(value(test, 'if')).toBeUndefined();
      expect(child(test, 'secrets')).toBeNull();
      expect(child(test, 'permissions')?.filter(isContent).map((l) => l.trim())).toEqual(['contents: read']);
      expect(value(path(lines, 'jobs', 'deploy'), 'needs')).toBe('[build, test, oldest-browser, preflight]');
      expect(runs(lines, 'build')).not.toContain('npm test');
    };
    assertGate(DEPLOY);
    for (const [from, to] of [['uses: ./.github/workflows/test-suites.yml', 'uses: ./wrong.yml'],
      ['  test:', '  test:\n    if: false'], ['needs: [build, test, oldest-browser, preflight]', 'needs: [build, oldest-browser, preflight]'],
      ['  test:', '  test:\n    secrets: inherit'],
      ...['"secrets":', "'secrets' :", 'secrets :'].map((key) => ['  test:', `  test:\n    ${key} inherit`]),
      ['contents: read', 'contents: write'],
      ['needs: [build, test, oldest-browser, preflight]', 'needs: [test, oldest-browser, preflight]'], ['run: npm run build', 'run: npm test']]) {
      expect(() => assertGate(replace(DEPLOY, from, to)), from).toThrow();
    }
  });
});

// Include both '- uses:' and named steps with a separate indented 'uses:'.
function assertPinnedActions(text, expectedCount, deploy = false) {
  const uses = text.split(/\r?\n/).filter((l) => /^\s*(?:- )?uses:/.test(l));
  expect(uses).toHaveLength(expectedCount);
  for (const use of uses) {
    if (deploy && use.trim() === 'uses: ./.github/workflows/test-suites.yml') continue;
    expect(use).toMatch(/uses: actions\/[\w-]+@[a-f0-9]{40} # v\d/);
  }
}

it('rejects SHA-pinned third-party actions in suite, refresh and credentialed catalogue jobs', () => {
  for (const name of ['test-suites.yml', 'motors-refresh.yml', 'catalogue-publish.yml']) {
    const source = readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8');
    const count = source.split('\n').filter(l => /^\s*(?:- )?uses:/.test(l)).length;
    const changed = source.replace('actions/checkout@', 'other-owner/checkout@');
    expect(changed).not.toBe(source);
    expect(() => assertPinnedActions(changed, count)).toThrow();
  }
});

it('pins Pages and API deploy actions and keeps runner images together', () => {
  for (const name of ['deploy.yml', 'api-deploy.yml']) {
    const source = readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8');
    const count = source.split('\n').filter(l => /^\s*(?:- )?uses:/.test(l)).length;
    assertPinnedActions(source, count, true);
    const changed = source.replace(/actions\/checkout@[a-f0-9]{40}/, 'actions/checkout@v4');
    expect(changed).not.toBe(source);
    expect(() => assertPinnedActions(changed, count, true)).toThrow();
  }
  const images = lines => lines.filter(l => /^\s*runs-on:/.test(l)).map(l => l.trim());
  const lockstep = deploy => expect(new Set([...images(deploy), ...images(API_DEPLOY)]).size).toBe(1);
  lockstep(DEPLOY);
  expect(() => lockstep(DEPLOY.map(l => l.replaceAll('ubuntu-24.04', 'ubuntu-26.04')))).toThrow();
});

it('starts the built app in WebKit 15.4 before every deploy', () => {
  const assertStart = (lines) => {
    const job = path(lines, 'jobs', 'oldest-browser');
    expect(value(job, 'needs')).toBe('build');
    // A condition or continue-on-error would let deploy go on without the check.
    expect(job.filter(isContent).join('\n')).not.toMatch(/^\s*(?:- )?(?:if|continue-on-error):/m);
    const list = steps(lines, 'oldest-browser');
    const artifact = list.find(step => value(step, 'uses')?.startsWith('actions/download-artifact@'));
    expect(value(child(artifact, 'with'), 'name')).toBe('app-dist');
    const command = list.at(-1).filter(isContent).map(line => line.trim()).join(' ');
    // Playwright 1.20.2 is the version that carries WebKit 15.4; the digest keeps the image the one that was tested.
    expect(command).toMatch(/docker run --rm --network none .*mcr\.microsoft\.com\/playwright:v1\.20\.2-focal@sha256:[a-f0-9]{64} node start-and-fly\.mjs \.\.\/\.\.\/packages\/app\/dist$/);
    expect(value(path(lines, 'jobs', 'deploy'), 'needs')).toContain('oldest-browser');
  };
  assertStart(DEPLOY);
  expect(DEPLOY.join('\n')).toMatch(/--ignore-scripts --no-audit --before=2022-04-02 playwright-core@1\.20\.2$/m);
  for (const [from, to] of [['  oldest-browser:', '  oldest-browser:\n    if: false'], ['  oldest-browser:', '  oldest-browser:\n    continue-on-error: true'],
    ['node start-and-fly.mjs ../../packages/app/dist', 'node start-and-fly.mjs ../../packages/app/dist || true'],
    ['needs: [build, test, oldest-browser, preflight]', 'needs: [build, test, preflight]'], [/@sha256:[a-f0-9]{64}/, '']]) {
    const changed = DEPLOY.join('\n').replace(from, to);
    expect(changed, String(from)).not.toBe(DEPLOY.join('\n'));
    expect(() => assertStart(changed.split('\n')), String(from)).toThrow();
  }
});

it('builds the stability worker immediately before a required artifact test', () => {
  const assertIntegration = lines => {
    const list = steps(lines, 'stability-worker');
    const at = list.findIndex(s => value(s, 'run') === 'npm run build -w @online-openrocket/engine');
    expect(at).toBeGreaterThan(0);
    const test = list[at + 1];
    expect(value(test, 'run')).toBe('npx vitest run --project app src/services/configStabilityRange.worker.test.ts');
    expect(value(child(test, 'env'), 'REQUIRE_STABILITY_WORKER')).toBe("'1'");
    expect(value(test, 'working-directory')).toBe('packages/app');
    for (const step of list) {
      expect(value(step, 'if')).toBeUndefined();
      expect(value(step, 'continue-on-error')).toBeUndefined();
    }
  };
  assertIntegration(SUITES);
  expect(() => assertIntegration(SUITES.filter(l => !l.includes('- run: npm run build')))).toThrow();
  expect(() => assertIntegration(SUITES.filter(l => !l.includes('REQUIRE_STABILITY_WORKER:')))).toThrow();
});

it('requires the stability worker during the standalone refresh gate', () => {
  const fullSuite = steps(REFRESH, 'refresh').find(step => value(step, 'run') === 'npm test');
  expect(value(child(fullSuite, 'env') ?? [], 'REQUIRE_STABILITY_WORKER')).toBe("'1'");
});

const publisherTests = 'npx vitest run --project app scripts/catalogue-source.test.mjs scripts/catalogue-limits.test.mjs scripts/catalogue-publish.test.mjs scripts/deploy-workflow.test.mjs';

it('validates one immutable publisher checkout without write credentials before planning or upload', () => {
  const assertPublisher = lines => {
    const validator = path(lines, 'jobs', 'validate');
    expect(validator.join('\n')).not.toMatch(/secrets\b|environment:|continue-on-error/);
    expect(path(lines, 'jobs', 'validate', 'permissions').filter(isContent).map(l => l.trim())).toEqual(['contents: read']);
    expect(runs(lines, 'validate').slice(-4)).toEqual(['npm ci', 'npm run typecheck', 'npm run lint -- --max-warnings 0', publisherTests]);
    const test = steps(lines, 'validate').find(step => value(step, 'run') === publisherTests);
    expect(value(test, 'if')).toBeUndefined();
    expect(value(test, 'working-directory')).toBe('packages/app');
    expect(value(child(steps(lines, 'validate')[0], 'with'), 'ref')).toBe('${{ github.sha }}');
    expect(value(path(lines, 'jobs', 'plan'), 'needs')).toBe('validate');
    expect(child(path(lines, 'jobs', 'plan'), 'if').join(' ')).toContain("needs.validate.result == 'success'");
    expect(value(path(lines, 'jobs', 'validate', 'outputs'), 'publisher_sha')).toBe('${{ steps.publisher.outputs.sha }}');
    expect(steps(lines, 'validate').find(s => value(s, 'id') === 'publisher').join('\n')).toContain('git rev-parse HEAD');
    expect(value(path(lines, 'jobs', 'plan', 'outputs'), 'publisher_sha')).toBe('${{ needs.validate.outputs.publisher_sha }}');
    for (const [job, ref] of [['plan', '${{ needs.validate.outputs.publisher_sha }}'], ['catalogue', '${{ needs.plan.outputs.publisher_sha }}']]) {
      expect(value(child(steps(lines, job)[0], 'with'), 'ref')).toBe(ref);
    }
  };
  assertPublisher(CATALOGUE);
  for (const from of ['npm run typecheck', 'npm run lint -- --max-warnings 0', publisherTests, "needs.validate.result == 'success'", '${{ needs.validate.outputs.publisher_sha }}', '${{ needs.plan.outputs.publisher_sha }}']) {
    expect(() => assertPublisher(CATALOGUE.map(l => l.replaceAll(from, 'main')))).toThrow();
  }
  expect(() => assertPublisher(CATALOGUE.filter(l => !/^\s+needs: validate$/.test(l)))).toThrow();
});

// Dynamic imports and CommonJS entry points must not bypass the pre-install
// dependency boundary. Ban computed imports and createRequire outright here.
function importsOf(source, filename = 'dependency.js') {
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const imports = [];
  function literal(node) {
    expect(node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))).toBe(true);
    imports.push(node.text);
  }
  function unwrapped(node) {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    return node;
  }
  function staticName(node) {
    node = unwrapped(node);
    return ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : null;
  }
  function loaderReference(node) {
    let ref = node;
    while ((ts.isParenthesizedExpression(ref.parent) || ts.isComputedPropertyName(ref.parent))
      && ref.parent.expression === ref) ref = ref.parent;
    const parent = ref.parent;
    if ((ts.isPropertyAccessExpression(parent) && parent.name === ref)
      || (ts.isElementAccessExpression(parent) && parent.argumentExpression === ref)) return parent;
    if (ts.isIdentifier(node)
      || (ts.isBindingElement(parent) && parent.propertyName === ref)
      || (ts.isPropertyAssignment(parent) && parent.name === ref)
      || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return ref;
    return null;
  }
  function loaderName(node) {
    node = unwrapped(node);
    if (ts.isIdentifier(node)) return node.text;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node)) return staticName(node.argumentExpression);
    return null;
  }
  function visit(node) {
    // A loader may only be called in place: capturing/renaming it hides later
    // calls from this dependency walk. Plain string values are inert.
    const name = staticName(node);
    const ref = (name === 'require' || name === 'createRequire') ? loaderReference(node) : null;
    if (ref && name === 'createRequire') throw new Error('createRequire bypasses the pre-install dependency boundary');
    if (ref && name === 'require') {
      let callee = ref;
      while (ts.isParenthesizedExpression(callee.parent)) callee = callee.parent;
      expect(ts.isCallExpression(callee.parent) && callee.parent.expression === callee).toBe(true);
    }
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) literal(node.moduleSpecifier);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || loaderName(node.expression) === 'require')) {
      expect(node.arguments.length).toBe(1);
      literal(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  for (const spec of imports) expect(spec.startsWith('node:') || spec.startsWith('.')).toBe(true);
  return imports;
}


const normalize = (lines) => lines.filter(isContent).map((l) => l.trim().replace(/(uses: actions\/[a-z-]+)@[a-f0-9]{40}/, '$1@<pin>'));
function stepStructure(step) {
  return { name: value(step, 'name') ?? null, run: value(step, 'run') === '|' ? normalize(child(step, 'run')) : value(step, 'run') ?? null,
    if: value(step, 'if') ?? null, envKeys: (child(step, 'env') ?? []).filter(isContent).map((l) => l.trim().split(':')[0]),
    configuration: normalize(step) };
}
function jobStructure(lines, job) {
  const body = path(lines, 'jobs', job);
  return { header: normalize(body.slice(0, body.findIndex((l) => l.trim() === 'steps:'))),
    permissions: normalize(path(lines, 'jobs', job, 'permissions')), steps: steps(lines, job).map(stepStructure) };
}

const ORIGINAL_REFRESH = JSON.parse(readFileSync(new URL('./fixtures/motors-refresh-original.json', import.meta.url), 'utf8'));

describe('catalogue workflow isolation and approval boundary', () => {
  it('R1: restores original workflow structure across Dependabot SHA and comment edits', () => {
    const assertRestored = (lines) => {
      expect(jobStructure(lines, 'publish')).toEqual(ORIGINAL_REFRESH.publish);
      const after = steps(lines, 'refresh').filter((step) => !['freeze', 'inputs'].includes(value(step, 'id'))
        && value(step, 'name') !== 'Seal frozen artifact time window');
      const fetch = after.find((step) => value(step, 'name') === 'Refresh the catalogue, the curve bundle and the user guide');
      after.splice(after.indexOf(fetch), 1, ['        name: Refresh the catalogue, the curve bundle and the user guide', '        run: npm run motors:refresh']);
      const install = after.find((step) => value(step, 'run') === 'npm ci');
      expect(install, 'the original npm ci command must remain').toBeDefined();
      after.splice(after.indexOf(install), 1);
      after.splice(after.findIndex((step) => value(step, 'name') === 'Refresh the catalogue, the curve bundle and the user guide'), 0, install);
      expect(after.map(stepStructure)).toEqual(ORIGINAL_REFRESH.refresh.steps);
      const header = jobStructure(lines, 'refresh'); delete header.steps;
      const original = { ...ORIGINAL_REFRESH.refresh }; delete original.steps;
      expect(header).toEqual(original);
    };
    assertRestored(REFRESH);
    assertRestored(REFRESH.map((l) => l.replace(/@[a-f0-9]{40}/g, '@' + 'f'.repeat(40))).concat('  # routine comment'));
    expect(() => assertRestored(REFRESH.map((l) => l.replace('run: npm ci', 'run: npm ci --ignore-scripts')))).toThrow();
    expect(path(REFRESH, 'concurrency').filter(isContent)).toEqual(['  group: motors-refresh', '  cancel-in-progress: false']);
    expect(path(CATALOGUE, 'concurrency')).toBeNull();
    expect(path(CATALOGUE, 'jobs', 'catalogue', 'concurrency').filter(isContent).map((l) => l.trim())).toEqual(['group: catalogue-publish', 'cancel-in-progress: false']);
    expect(path(REFRESH, 'jobs').filter((l) => indentOf(l) === 2 && isContent(l)).map((l) => l.trim())).toEqual(['week:', 'refresh:', 'publish:']);
    expect(path(REFRESH, 'jobs', 'refresh', 'concurrency')).toBeNull();
    expect(path(REFRESH, 'jobs', 'refresh').join('\n')).not.toMatch(/curl|catalogue-publish\.mjs plan/);
  });

  it('passes every catalogue plan argument as a quoted shell word', () => {
    const planning = steps(CATALOGUE, 'plan').find(s => value(s, 'id') === 'catalogue');
    expect(value(planning, 'shell')).toBe('bash');
    const block = child(planning, 'run').filter(isContent).map(l => l.trim());
    const command = block.indexOf('node packages/app/scripts/catalogue-publish.mjs plan \\');
    expect(command).toBeGreaterThanOrEqual(0);
    const args = block.slice(command + 1);
    const assertQuoted = lines => expect(lines).toEqual([
      '--motors "$RUNNER_TEMP/catalogue-input/motors-full.json" \\',
      '--curves "$RUNNER_TEMP/catalogue-input/motorCurves.json" \\',
      '--inputs "$RUNNER_TEMP/catalogue-input/inputs.json" --previous "$previous" \\',
      '--source-run-id "$SOURCE_RUN_ID" --fetched-at "$FETCHED_AT" \\',
      '--commit "$SOURCE_COMMIT" --source-attempt "$SOURCE_ATTEMPT" \\',
      '--out "$RUNNER_TEMP/catalogue-plan" --summary "$RUNNER_TEMP/catalogue-summary.md" >> "$GITHUB_OUTPUT"',
      'cat "$RUNNER_TEMP/catalogue-summary.md" >> "$GITHUB_STEP_SUMMARY"',
    ]);
    assertQuoted(args);
    expect(() => assertQuoted(args.map(l => l.replace('"$RUNNER_TEMP/catalogue-input/motors-full.json"',
      '$RUNNER_TEMP/catalogue-input/motors-full.json')))).toThrow();
    // W4R (S10a-15) reads the previous manifest through the capped fetch-previous reader.
    const assertManifestFetch = (lines) => {
      const at = lines.indexOf('previous=$(node packages/app/scripts/catalogue-publish.mjs fetch-previous \\');
      expect(at).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toBe('--base "$CATALOGUE_BASE" --out "$RUNNER_TEMP/catalogue-previous.json")');
    };
    assertManifestFetch(block);
    expect(() => assertManifestFetch(block.map(l => l.replace('"$CATALOGUE_BASE"', '$CATALOGUE_BASE')))).toThrow();
    expect(block.some(l => l.startsWith('status=$(curl '))).toBe(false);
  });

  it('R1: pins both triggers, repository/main/event guards and the refresh attempt gate', () => {
    expect(value(path(CATALOGUE, 'on', 'workflow_run'), 'workflows')).toBe('[Weekly motor catalogue refresh]');
    expect(value(path(CATALOGUE, 'on', 'workflow_run'), 'types')).toBe('[completed]');
    expect(value(path(CATALOGUE, 'on', 'workflow_dispatch', 'inputs', 'run_id'), 'required')).toBe('true');
    expect(value(path(CATALOGUE, 'on', 'workflow_dispatch', 'inputs', 'run_id'), 'type')).toBe('string');
    const condition = child(path(CATALOGUE, 'jobs', 'plan'), 'if').filter(isContent).map((l) => l.trim()).join(' ');
    expect(condition).toBe("!cancelled() && needs.validate.result == 'success' && github.repository == 'mtnmanak/mmrocket-sim' && github.ref == 'refs/heads/main'");
    const input = steps(CATALOGUE, 'plan').find((s) => value(s, 'id') === 'input').join('\n');
    for (const line of ['gh api "$api/runs/$RUN_ID"', 'gh api --paginate --slurp "$api/runs/$RUN_ID/attempts/$attempt/jobs?per_page=100"',
      'node packages/app/scripts/catalogue-source.mjs attempts --run "$RUNNER_TEMP/source-run.json" --summary "$GITHUB_STEP_SUMMARY" > "$RUNNER_TEMP/attempts.txt"',
      'catalogue-source.mjs select', '--run "$RUNNER_TEMP/source-run.json" --jobs "$jobs" --artifacts "$RUNNER_TEMP/artifacts.json"',
      '--out "$RUNNER_TEMP/source-output" --summary "$GITHUB_STEP_SUMMARY"']) expect(input).toContain(line);
    expect(path(CATALOGUE, 'jobs', 'plan', 'permissions').filter(isContent).map((l) => l.trim())).toEqual(['contents: read', 'actions: read']);
    expect(path(CATALOGUE, 'jobs', 'plan').join('\n')).not.toMatch(/\bsecrets\b|^\s*(?:run: )?npm ci|cache: npm|environment:/im);
    expect(CATALOGUE.join('\n')).not.toContain('always()');
  });

  it('R1/R4: pins immutable artifact ID/digest, pre-install provenance and fail-loud missing/expired input', () => {
    const refresh = steps(REFRESH, 'refresh'), freeze = refresh.find((s) => value(s, 'id') === 'freeze');
    const upload = refresh.find((s) => value(s, 'id') === 'inputs');
    const install = refresh.findIndex((s) => value(s, 'run') === 'npm ci');
    expect(refresh.indexOf(freeze)).toBeLessThan(refresh.indexOf(upload)); expect(refresh.indexOf(upload)).toBeLessThan(install);
    expect(value(freeze, 'continue-on-error')).toBe('true'); expect(value(upload, 'continue-on-error')).toBe('true');
    expect(value(upload, 'if')).toBe("steps.freeze.outcome == 'success'");
    expect(child(freeze, 'run').filter(isContent).map((l) => l.trim())).toEqual([
      'node packages/app/scripts/catalogue-publish.mjs freeze \\', '--motors "$RUNNER_TEMP/catalogue-input/motors-full.json" \\',
      '--curves "$DATA/motorCurves.json" --out "$RUNNER_TEMP/catalogue-input"']);
    expect(value(child(upload, 'with'), 'retention-days')).toBe('35');
    expect(runs(REFRESH, 'refresh')).toContain('sleep 2');
    const input = steps(CATALOGUE, 'plan').find((s) => value(s, 'id') === 'input').join('\n');
    for (const line of ['gh api "$api/artifacts/$artifact_id/zip"', 'sha256sum --check --status', 'Catalogue artifact ZIP digest mismatch']) expect(input).toContain(line);
    const planning = steps(CATALOGUE, 'plan').find((s) => value(s, 'id') === 'catalogue');
    expect(value(planning, 'if')).toBe("steps.input.outputs.eligible == 'true'");
    // The join reads nozzles.json at the REFRESH run's commit, never the publisher's (W3L r2).
    expect(value(child(planning, 'env'), 'SOURCE_COMMIT')).toBe('${{ steps.input.outputs.commit }}');
    const block = child(planning, 'run').filter(isContent).map((l) => l.trim());
    const commitGuard = block.indexOf('git cat-file -e "$SOURCE_COMMIT^{commit}" || git fetch --no-tags --depth=1 origin "$SOURCE_COMMIT"');
    const planCommand = block.findIndex(line => line.startsWith('node packages/app/scripts/catalogue-publish.mjs plan '));
    expect(commitGuard).toBeGreaterThanOrEqual(0);
    expect(commitGuard).toBeLessThan(planCommand);
    expect(block.slice(1, 3)).toEqual([
      'previous=$(node packages/app/scripts/catalogue-publish.mjs fetch-previous \\',
      '--base "$CATALOGUE_BASE" --out "$RUNNER_TEMP/catalogue-previous.json")',
    ]);
    expect(block.join('\n')).toContain('--previous "$previous"');
    for (const text of ['--source-run-id "$SOURCE_RUN_ID" --fetched-at "$FETCHED_AT"',
      '--inputs "$RUNNER_TEMP/catalogue-input/inputs.json"', '>> "$GITHUB_STEP_SUMMARY"', '--commit "$SOURCE_COMMIT" --source-attempt "$SOURCE_ATTEMPT"']) {
      expect(CATALOGUE.join('\n')).toContain(text);
    }
  });

  it('R4 #3: ties catalogue-source.mjs names to the refresh workflow it reads through the API', () => {
    const assertTied = (refresh, catalogue) => {
      // No `name:` key: the API reports the job key as the job name.
      const job = path(refresh, 'jobs', REFRESH_JOB);
      expect(job, `job ${REFRESH_JOB}`).not.toBeNull();
      expect([undefined, REFRESH_JOB]).toContain(value(job, 'name'));
      const list = steps(refresh, REFRESH_JOB);
      const seal = list.filter((s) => value(s, 'name') === SEAL_STEP);
      expect(seal).toHaveLength(1);
      const uploads = list.filter((s) => value(s, 'uses')?.startsWith('actions/upload-artifact@') && value(child(s, 'with') ?? [''], 'name') === INPUT_ARTIFACT);
      expect(uploads).toHaveLength(1);
      // The red "no upload" reason names these two steps to the reader.
      expect(value(uploads[0], 'name')).toBe(UPLOAD_STEP);
      expect(list.filter((s) => value(s, 'name') === FREEZE_STEP)).toHaveLength(1);
      // The window: the upload lands before the seal, and both before npm ci.
      expect(list.indexOf(uploads[0])).toBeLessThan(list.indexOf(seal[0]));
      expect(list.indexOf(seal[0])).toBeLessThan(list.findIndex((s) => value(s, 'run') === 'npm ci'));
      expect(value(refresh, 'name')).toBe(SOURCE_WORKFLOW_NAME);
      expect(value(path(catalogue, 'on', 'workflow_run'), 'workflows')).toBe(`[${SOURCE_WORKFLOW_NAME}]`);
      expect(value(job, 'if')).toBe(`github.repository == '${SOURCE_REPO}' && github.ref == 'refs/heads/main' && needs.week.outputs.run == 'true'`);
      expect(child(path(catalogue, 'jobs', 'plan'), 'if').join(' ')).toContain(`github.repository == '${SOURCE_REPO}'`);
    };
    expect(existsSync(new URL(`../../../.github/workflows/${SOURCE_WORKFLOW_FILE}`, import.meta.url))).toBe(true);
    assertTied(REFRESH, CATALOGUE);
    for (const [from, to] of [[`name: ${SEAL_STEP}`, 'name: Seal the window'], [`name: ${INPUT_ARTIFACT}`, 'name: catalogue-inputs'],
      [`name: ${FREEZE_STEP}`, 'name: Freeze inputs'], [`name: ${UPLOAD_STEP}`, 'name: Upload inputs'],
      ['  refresh:', '  fetch:'], [`name: ${SOURCE_WORKFLOW_NAME}`, 'name: Weekly refresh']]) {
      expect(REFRESH.some((l) => l.includes(from)), from).toBe(true);
      expect(() => assertTied(REFRESH.map((l) => l.replace(from, to)), CATALOGUE), from).toThrow();
    }
    const named = [...REFRESH]; named.splice(REFRESH.indexOf('  refresh:') + 1, 0, '    name: Refresh');
    expect(() => assertTied(named, CATALOGUE)).toThrow();
    expect(() => assertTied(REFRESH, CATALOGUE.map((l) => l.replace(SOURCE_WORKFLOW_NAME, 'Weekly refresh')))).toThrow();
  });

  it('ci-1: replaces a same-name catalogue-input artifact on a re-run', () => {
    const upload = steps(REFRESH, 'refresh').find((s) => value(s, 'id') === 'inputs');
    expect(value(child(upload, 'with'), 'name')).toBe(INPUT_ARTIFACT);
    expect(value(child(upload, 'with'), 'overwrite')).toBe('true');
  });

  it('row 112 (c): catalogue-plan upload replaces a same-name artifact on a re-run', () => {
    const upload = steps(CATALOGUE, 'plan').find((s) => value(child(s, 'with'), 'name') === 'catalogue-plan');
    expect(upload).toBeDefined();
    expect(value(upload, 'uses')).toMatch(/^actions\/upload-artifact@/);
    expect(value(child(upload, 'with'), 'overwrite')).toBe('true');
  });

  it('asks the owner in a job of its own, for every answer of the plan but a clear false', () => {
    const jobs = path(CATALOGUE, 'jobs').filter((l) => indentOf(l) === 2 && isContent(l)).map((l) => l.trim());
    expect(jobs).toEqual(['validate:', 'plan:', 'approve:', 'catalogue:']);
    const approve = path(CATALOGUE, 'jobs', 'approve');
    expect(value(approve, 'needs')).toBe('plan');
    expect(value(approve, 'if')).toBe("${{ !cancelled() && needs.plan.result == 'success' && github.repository == 'mtnmanak/mmrocket-sim' && github.ref == 'refs/heads/main' && needs.plan.outputs.update == 'true' && needs.plan.outputs.review != 'false' }}");
    expect(value(approve, 'environment')).toBe('catalogue-review');
    expect(value(approve, 'permissions')).toBe('{}');
    expect(approve.join('\n')).not.toMatch(/\bsecrets\b|uses:|continue-on-error/);
    expect(value(path(CATALOGUE, 'jobs', 'catalogue'), 'environment')).toBe('catalogue-publish');
    expect(value(path(CATALOGUE, 'jobs', 'plan', 'outputs'), 'review')).toBe('${{ steps.catalogue.outputs.review }}');
    // The last step of the plan: approval is due, and nobody would be asked.
    const list = steps(CATALOGUE, 'plan'), stop = list.at(-1);
    expect(value(stop, 'name')).toBe('Stop if approval is due and nobody would be asked');
    expect(value(stop, 'if')).toBe("steps.catalogue.outputs.update == 'true' && steps.catalogue.outputs.review != 'false' && steps.protection.outputs.asks != 'true'");
    expect(child(stop, 'run').filter(isContent).map(l => l.trim()).at(-1)).toBe('exit 1');
    expect(value(list.find(s => value(s, 'name') === 'Check approval protection (informational)'), 'id')).toBe('protection');
    for (const step of list) expect(value(step, 'continue-on-error'), value(step, 'name')).toBeUndefined();
  });

  it('R4 #4/#5: classifies a 404 environment and records manifest/plan failures in the step summary', () => {
    const approval = child(steps(CATALOGUE, 'plan').find((s) => value(s, 'name') === 'Check approval protection (informational)'), 'run')
      .filter(isContent).map((l) => l.trim());
    expect(approval).toEqual([
      'if gh api "repos/$GITHUB_REPOSITORY/environments/catalogue-review" > "$RUNNER_TEMP/approval.json" 2> "$RUNNER_TEMP/approval-error.txt"; then',
      'node packages/app/scripts/catalogue-source.mjs approval --run "$RUNNER_TEMP/approval.json" --out "$GITHUB_OUTPUT" >> "$GITHUB_STEP_SUMMARY" ||',
      'echo \'could not confirm the approval rule\' >> "$GITHUB_STEP_SUMMARY"',
      'else',
      'cat "$RUNNER_TEMP/approval-error.txt" >&2 || true',
      'node packages/app/scripts/catalogue-source.mjs approval-error --error "$RUNNER_TEMP/approval-error.txt" >> "$GITHUB_STEP_SUMMARY" ||',
      'echo \'could not confirm the approval rule\' >> "$GITHUB_STEP_SUMMARY"',
      'fi']);
    const block = child(steps(CATALOGUE, 'plan').find((s) => value(s, 'id') === 'catalogue'), 'run').filter(isContent).map((l) => l.trim());
    expect(block[0]).toBe('trap \'echo "Catalogue manifest/plan step failed; see the step diagnostic" >> "$GITHUB_STEP_SUMMARY"\' ERR');
  });

  it('T1/T8: forbids reserved step env overrides and checks approval protection without failing on denied reads', () => {
    expect(reservedStepEnvOverrides()).toEqual([]);
    const approval = steps(CATALOGUE, 'plan').find((s) => value(s, 'name') === 'Check approval protection (informational)').join('\n');
    expect(approval).toContain('if gh api "repos/$GITHUB_REPOSITORY/environments/catalogue-review"');
    expect(approval).toContain('could not confirm the approval rule');
    expect(approval).toContain('catalogue-source.mjs approval');
  });

  it.each(['GITHUB_TOKEN', 'RUNNER_TEMP'])('T1/T8 catches reserved %s overrides in publisher validation', key => {
    const original = CATALOGUE.join('\n');
    const mutated = original.replace(/( {2}validate:[\s\S]*? {4}steps:\n)/,
      `$1      - name: reserved override\n        run: echo invalid\n        env:\n          ${key}: invalid\n`);
    expect(mutated).not.toBe(original);
    expect(reservedStepEnvOverrides(mutated.split('\n'))).toContain(key);
  });

  it('R8: catches static/dynamic/require dependencies and createRequire before npm ci', () => {
    const seen = new Set();
    function builtinOnly(url) {
      if (seen.has(url.href)) return;
      seen.add(url.href);
      for (const spec of importsOf(readFileSync(url, 'utf8'), url.pathname)) if (spec.startsWith('.')) builtinOnly(new URL(spec, url));
    }
    for (const file of ['fetch-motor-db.mjs', 'fetch-motor-curves.mjs', 'catalogue-publish.mjs', 'catalogue-limits.mjs', 'catalogue-source.mjs', '../../../scripts/build-user-guide.mjs']) builtinOnly(new URL(file, import.meta.url));
    expect(seen.size).toBeGreaterThanOrEqual(6);
    expect(seen.has(new URL('../src/services/net.ts', import.meta.url).href)).toBe(true);
    for (const bad of ["await import('marked')", "import ( 'marked' )", "require('marked')", 'createRequire(import.meta.url)', 'import(variable)']) {
      expect(() => importsOf(bad)).toThrow();
    }
    expect(importsOf("await import('node:fs'); require('./local.mjs')")).toEqual(['node:fs', './local.mjs']);
  });

  it.each(["import{x}from'marked'", "import /*c*/ ('marked')", 'import(`marked`)',
    'import(`./${variable}.mjs`)', "export{x}from'marked'",
    "module.require('marked')", "globalThis.require('marked')", "module['require']('marked')",
    "const load = require; load('marked')", "const { require: load } = module; load('marked')",
    'import { "createRequire" as cr } from "node:module"; cr(import.meta.url)("marked")',
    'import * as m from "node:module"; m["createRequire"](import.meta.url)("marked")'])(
    'R8: refuses a dependency bypass in %s', source => {
      expect(() => importsOf(source)).toThrow();
    });

  it.each([
    'module[`require`]("marked")', 'module[("require")]("marked")',
    'const load = module[`require`]; load("marked")',
    'import * as m from "node:module"; m[`createRequire`](import.meta.url)("marked")',
    'import * as m from "node:module"; m[("createRequire")](import.meta.url)("marked")',
    'const { "createRequire": cr } = await import("node:module"); cr(import.meta.url)("marked")',
    'const { [(`createRequire`)]: cr } = await import("node:module"); cr(import.meta.url)("marked")',
    'const { "require": load } = module; load("marked")',
  ])('r4 refuses loader property bypass %s', source => {
    expect(() => importsOf(source)).toThrow();
  });

  it.each([
    { source: "const mode = 'require'; const other = 'createRequire';", imports: [] },
    { source: 'const mode = `require`; const other = `createRequire`;', imports: [] },
    { source: 'module[`require`]("node:fs"); module[("require")]("./local.mjs")', imports: ['node:fs', './local.mjs'] },
    { source: 'module[(`require`)]("./local.mjs")', imports: ['./local.mjs'] },
    { source: 'const { "readFile": read } = await import("node:fs"); const key = ("require");', imports: ['node:fs'] },
  ])('r4 accepts inert text and direct builtin/relative loaders in $source', ({ source, imports }) => {
    expect(importsOf(source)).toEqual(imports);
  });

  it.each([
    { source: "// import('marked')", imports: [] },
    { source: 'const s = "require(\'marked\')";', imports: [] },
    { source: '/* createRequire import(foo) */', imports: [] },
    { source: 'import(`./local.mjs`)', imports: ['./local.mjs'] },
    { source: "module.require('node:fs'); globalThis.require('./local.mjs'); module['require']('./other.mjs')",
      imports: ['node:fs', './local.mjs', './other.mjs'] },
    { source: 'import { "readFile" as read } from "node:fs"', imports: ['node:fs'] },
    { source: "import{x}from'./local.mjs'; export{x}from'./other.mjs'; import /*c*/ ('node:fs')",
      imports: ['./local.mjs', './other.mjs', 'node:fs'] },
  ])('R8: reads syntax without false dependencies in $source', ({ source, imports }) => {
    expect(importsOf(source)).toEqual(imports);
  });

  it('R8: confines ALL secret references and the environment to upload; pins commands and every action', () => {
    expect(value(path(CATALOGUE, 'jobs', 'catalogue'), 'needs')).toBe('[plan, approve]');
    expect(value(path(CATALOGUE, 'jobs', 'catalogue'), 'if')).toBe("${{ !cancelled() && needs.plan.result == 'success' && github.repository == 'mtnmanak/mmrocket-sim' && github.ref == 'refs/heads/main' && needs.plan.outputs.update == 'true' && (needs.approve.result == 'success' || (needs.approve.result == 'skipped' && needs.plan.outputs.review == 'false')) }}");
    expect(value(path(CATALOGUE, 'jobs', 'plan', 'outputs'), 'update')).toBe('${{ steps.catalogue.outputs.update }}');
    const artifact = steps(CATALOGUE, 'plan').find(s => value(s, 'uses')?.startsWith('actions/upload-artifact@'));
    expect(value(artifact, 'if')).toBe("steps.catalogue.outputs.update == 'true'");
    const assertRequiredUpload = (step) => {
      expect(value(step, 'continue-on-error')).toBeUndefined();
      expect(value(child(step, 'with'), 'if-no-files-found')).toBe('error');
    };
    assertRequiredUpload(artifact);
    const indent = ' '.repeat(indentOf(artifact[0]));
    expect(() => assertRequiredUpload([...artifact, `${indent}continue-on-error: true`])).toThrow();
    expect(() => assertRequiredUpload(artifact.map(l => l.replace('if-no-files-found: error', 'if-no-files-found: warn')))).toThrow();
    expect(value(path(CATALOGUE, 'jobs', 'catalogue'), 'environment')).toBe('catalogue-publish');
    expect(value(path(CATALOGUE, 'jobs', 'plan', 'outputs'), 'changed')).toBe('${{ steps.catalogue.outputs.changed }}');
    const list = steps(CATALOGUE, 'catalogue'), upload = list.find((s) => value(s, 'name') === 'Upload snapshots, then manifest');
    const expected = ['AWS_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}', 'AWS_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}',
      'CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}'];
    const secretLines = (lines) => lines.filter((l) => isContent(l) && /\bsecrets\b/i.test(l)).map((l) => l.trim());
    expect(secretLines(CATALOGUE)).toEqual(expected); expect(secretLines(upload)).toEqual(expected);
    expect(CATALOGUE.filter((l) => /^\s*environment:/.test(l)).map((l) => l.trim())).toEqual(['environment: catalogue-review', 'environment: catalogue-publish']);
    expect(path(CATALOGUE, 'jobs', 'catalogue', 'env')).toBeNull();
    expect(path(CATALOGUE, 'jobs', 'catalogue', 'permissions').filter(isContent).map((l) => l.trim())).toEqual(['contents: read']);
    for (const step of list) expect(value(step, 'continue-on-error')).toBeUndefined();
    expect(value(upload, 'run')).toBe('node packages/app/scripts/catalogue-publish.mjs upload --plan "$RUNNER_TEMP/catalogue-plan"');
    const verify = list.find((s) => value(s, 'name') === 'Verify the public catalogue');
    expect(value(verify, 'run')).toBe('node packages/app/scripts/catalogue-publish.mjs verify --base https://catalogue.mountainmanrockets.com --plan "$RUNNER_TEMP/catalogue-plan"');
    expect(list.indexOf(verify)).toBe(list.indexOf(upload) + 1); expect(value(verify, 'env')).toBeUndefined();
    for (const [name, lines, jobs] of [['motors-refresh.yml', REFRESH, ['week', 'refresh', 'publish']], ['catalogue-publish.yml', CATALOGUE, ['validate', 'plan', 'catalogue']]]) {
      const original = readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8');
      assertPinnedActions(original, jobs.flatMap((job) => steps(lines, job)).filter((s) => value(s, 'uses')).length);
    }
    expect(() => assertPinnedActions('  - name: Bad\n    uses: actions/checkout@main', 1)).toThrow();
  });
});
