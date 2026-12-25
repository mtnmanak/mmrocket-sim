/**
 * One motor refresh a week (Eric, 21 Dec 2026). GitHub has started scheduled
 * runs hours late since late August 2026 and sometimes drops a slot, so
 * motors-refresh.yml has a Tuesday backup cron, and its `week` job lets a
 * SCHEDULED first attempt go ahead only when no `refresh` job on main has
 * succeeded since Monday 00:00 UTC. A hand-run dispatch and a hand re-run always
 * refresh. If the run history cannot be read the check fails OPEN (refreshes):
 * a missed week is worse than ~50 repeated requests to thrustcurve.org.
 *
 * The structure checks pin the job's wiring and isolation (read-only run
 * history, no checkout, no npm, no secrets). The behaviour checks run the
 * step's own bash script with stub `gh`, `timeout` and `date`, so a change to
 * the script is tested, not a copy.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const YAML = readFileSync(new URL('../../../.github/workflows/motors-refresh.yml', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n');
const LINES = YAML.split('\n');
const indentOf = (l) => l.length - l.trimStart().length;
const content = (lines) => lines.filter((l) => l.trim() && !l.trim().startsWith('#')).map((l) => l.trim());

/** The lines of a block that starts at `start` (exclusive), by indentation. */
function block(start) {
  const base = indentOf(LINES[start]);
  const out = [];
  for (let i = start + 1; i < LINES.length; i++) {
    const l = LINES[i];
    if (l.trim() !== '' && indentOf(l) <= base) break;
    out.push(l);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  return out;
}

const jobsAt = LINES.indexOf('jobs:');
const jobAt = (name) => LINES.findIndex((l, i) => i > jobsAt && l === `  ${name}:`);
const WEEK = block(jobAt('week'));
const REFRESH = block(jobAt('refresh'));
const stepAt = LINES.findIndex((l, i) => i > jobAt('week') && i < jobAt('refresh') && l.trim() === '- name: Skip a refresh this week already has');
const STEP = block(stepAt);
const runAt = LINES.findIndex((l, i) => i > stepAt && i < jobAt('refresh') && l.trim() === 'run: |');
const SCRIPT = block(runAt).map((l) => l.slice(indentOf(LINES[runAt]) + 2)).join('\n') + '\n';

describe('motors-refresh.yml: one refresh a week', () => {
  it('schedules Monday 09:17 UTC with a Tuesday 09:17 UTC backup, and keeps the hand-run trigger', () => {
    expect(LINES.filter((l) => /^\s*- cron:/.test(l)).map((l) => l.trim()))
      .toEqual(["- cron: '17 9 * * 1'", "- cron: '17 9 * * 2'"]);
    const on = LINES.indexOf('on:');
    expect(on).toBeGreaterThanOrEqual(0);
    expect(block(on).filter((l) => indentOf(l) === 2 && l.trim() && !l.trim().startsWith('#')).map((l) => l.trim()))
      .toEqual(['schedule:', 'workflow_dispatch:']);
  });

  it('runs the week check first, read-only, with nothing installed or checked out', () => {
    expect(jobAt('week')).toBeGreaterThan(jobsAt);
    expect(jobAt('week')).toBeLessThan(jobAt('refresh'));
    const job = content(WEEK);
    expect(job.slice(0, 7)).toEqual([
      "if: github.repository == 'mtnmanak/mmrocket-sim' && github.ref == 'refs/heads/main'",
      'runs-on: ubuntu-24.04',
      'timeout-minutes: 5',
      'permissions:',
      'actions: read',
      'outputs:',
      'run: ${{ steps.week.outputs.run }}',
    ]);
    expect(job[7]).toBe('steps:');
    expect(WEEK.filter((l) => /^ {6}- /.test(l))).toHaveLength(1);
    expect(content(WEEK).join('\n')).not.toMatch(/uses:|checkout|npm |secrets\.|curl|contents: write|pull-requests/);
    // The step's wiring: its id feeds the job output, and the script reads
    // the event and attempt from these names and nowhere else.
    const step = content(STEP);
    expect(step.slice(0, 6)).toEqual([
      'id: week',
      'shell: bash',
      'env:',
      'GH_TOKEN: ${{ github.token }}',
      'EVENT: ${{ github.event_name }}',
      'ATTEMPT: ${{ github.run_attempt }}',
    ]);
    expect(step[6]).toBe('run: |');
  });

  it('gates the refresh job (and so the publish job) on the week check', () => {
    expect(content(REFRESH).slice(0, 2)).toEqual([
      'needs: week',
      "if: github.repository == 'mtnmanak/mmrocket-sim' && github.ref == 'refs/heads/main' && needs.week.outputs.run == 'true'",
    ]);
  });
});

/** Git Bash on Windows (never WSL's System32\bash.exe, which is first on PATH); bash elsewhere. */
function findBash() {
  if (process.platform !== 'win32') return 'bash';
  const candidates = [];
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
    candidates.push(resolve(exec, '../../../bin/bash.exe'), resolve(exec, '../../../../bin/bash.exe'));
  } catch { /* no git on PATH */ }
  candidates.push('C:/Program Files/Git/bin/bash.exe');
  return candidates.find((c) => existsSync(c)) ?? null;
}
const BASH = findBash();

/** A UTC instant as epoch seconds. */
const at = (iso) => String(Date.parse(iso) / 1000);

/**
 * Run the step's script under bash -eo pipefail (as `shell: bash` does).
 * `runs` is the run list's answer (ids, one per line) or 'fail'; `jobs` maps a
 * run id to the jobs call's answer (a count) or 'fail'. `now` fixes the clock.
 */
function runWeek({ event, attempt = '1', now = at('2026-12-22T09:30:00Z'), runs = '', jobs = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'week-'));
  try {
    const f = (name) => join(dir, name).replace(/\\/g, '/');
    const answer = (v) => (v === 'fail' ? 'return 1' : `printf '%s\\n' ${v.split('\n').map((x) => JSON.stringify(x)).join(' ')}`);
    const jobCases = Object.entries(jobs).map(([id, v]) => `*/runs/${id}/jobs*) ${answer(v)} ;;`).join('\n      ');
    const stubs = [
      `date() { if [ "$*" = "-u +%s" ]; then echo ${now}; else command date "$@"; fi; }`,
      `timeout() { printf '%s\\n' "$1" >> "${f('limits')}"; shift; "$@"; }`,
      `gh() {
    printf '%s\\n' "$@" >> "${f('calls')}"; printf -- '--\\n' >> "${f('calls')}"
    case "$*" in
      */workflows/motors-refresh.yml/runs*) ${answer(runs)} ;;
      ${jobCases}
      *) echo "unexpected gh call: $*" >&2; return 7 ;;
    esac
  }`,
    ].join('\n');
    const r = spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', '-c', `${stubs}\n${SCRIPT}`], {
      env: { ...process.env, EVENT: event, ATTEMPT: attempt, GITHUB_OUTPUT: f('out'), GITHUB_REPOSITORY: 'mtnmanak/mmrocket-sim', GITHUB_RUN_ID: '4242' },
      encoding: 'utf8',
    });
    const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
    const calls = read(f('calls')).split('--\n').filter(Boolean).map((c) => c.split('\n').filter(Boolean));
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: read(f('out')), calls, limits: read(f('limits')).split('\n').filter(Boolean) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const RUNS_CALL = (lookback) => [
  'api', '-X', 'GET', 'repos/mtnmanak/mmrocket-sim/actions/workflows/motors-refresh.yml/runs',
  '-f', 'branch=main', '-f', `created=>=${lookback}`, '-F', 'per_page=100',
  '--jq', '.workflow_runs[] | select(.id != 4242) | .id',
];
const JOBS_CALL = (id, since) => [
  'api', '-X', 'GET', `repos/mtnmanak/mmrocket-sim/actions/runs/${id}/jobs`,
  '-f', 'filter=all', '-F', 'per_page=100',
  '--jq', `[.jobs[] | select(.name == "refresh" and .conclusion == "success" and .completed_at >= "${since}")] | length`,
];

describe.skipIf(!BASH)('motors-refresh.yml week check, run under bash', () => {
  it.each([['workflow_dispatch', '1'], ['schedule', '2'], ['workflow_dispatch', '3']])(
    'always refreshes a %s run, attempt %s, without reading run history', (event, attempt) => {
      const r = runWeek({ event, attempt, runs: '7', jobs: { 7: '1' } });
      expect(r.status).toBe(0);
      expect(r.output).toBe('run=true\n');
      expect(r.calls).toEqual([]);
    });

  it('stops a scheduled run when another run refreshed this week, asking exactly these questions', () => {
    const r = runWeek({ event: 'schedule', runs: '11\n12', jobs: { 11: '0', 12: '1' } });
    expect(r.status).toBe(0);
    expect(r.output).toBe('run=false\n');
    expect(r.calls).toEqual([
      RUNS_CALL('2026-11-16T00:00:00Z'),
      JOBS_CALL(11, '2026-12-21T00:00:00Z'),
      JOBS_CALL(12, '2026-12-21T00:00:00Z'),
    ]);
    expect(r.limits).toEqual(['60', '60', '60']);
  });

  it('refreshes when no other run has a refresh job that succeeded this week', () => {
    const r = runWeek({ event: 'schedule', runs: '11\n12', jobs: { 11: '0', 12: '0' } });
    expect(r.status).toBe(0);
    expect(r.output).toBe('run=true\n');
    expect(r.calls).toHaveLength(3);
  });

  it('refreshes when there are no other runs at all', () => {
    const r = runWeek({ event: 'schedule', runs: '' });
    expect(r.status).toBe(0);
    expect(r.output).toBe('run=true\n');
    expect(r.calls).toEqual([RUNS_CALL('2026-11-16T00:00:00Z')]);
    // A clean answer, not the fail-open path.
    expect(r.stdout).not.toMatch(/::warning::/);
    expect(r.stdout).toMatch(/No refresh has succeeded since 2026-12-21T00:00:00Z/);
  });

  // Every ISO weekday, across a month and a year boundary: the cutoff is the
  // Monday 00:00 UTC of that week, and the lookback five weeks before it
  // (GitHub allows re-runs for 30 days, and a re-run keeps its creation date).
  it.each([
    ['2026-12-28T00:00:00Z', '2026-12-28', '2026-11-23'], // Monday, first second
    ['2026-12-29T23:59:59Z', '2026-12-28', '2026-11-23'], // Tuesday
    ['2026-12-30T12:00:00Z', '2026-12-28', '2026-11-23'], // Wednesday
    ['2026-12-31T12:00:00Z', '2026-12-28', '2026-11-23'], // Thursday
    ['2027-01-01T12:00:00Z', '2026-12-28', '2026-11-23'], // Friday, new year
    ['2027-01-02T12:00:00Z', '2026-12-28', '2026-11-23'], // Saturday
    ['2027-01-03T23:59:59Z', '2026-12-28', '2026-11-23'], // Sunday, last second
    ['2027-03-01T09:17:00Z', '2027-03-01', '2027-01-25'], // Monday after February
  ])('at %s the week starts %s', (now, monday, previous) => {
    const r = runWeek({ event: 'schedule', now: at(now), runs: '9', jobs: { 9: '0' } });
    expect(r.output).toBe('run=true\n');
    expect(r.calls).toEqual([RUNS_CALL(`${previous}T00:00:00Z`), JOBS_CALL(9, `${monday}T00:00:00Z`)]);
  });

  it.each([
    ['the run list fails', { runs: 'fail' }],
    ['a run id is not a number', { runs: 'oops' }],
    ['a jobs call fails', { runs: '11\n12', jobs: { 11: 'fail', 12: '1' } }],
    ['a jobs call answers with something that is not a count', { runs: '11', jobs: { 11: 'null' } }],
    ['a jobs call answers with nothing', { runs: '11', jobs: { 11: '' } }],
  ])('fails open (refreshes, with a warning) when %s', (_, answers) => {
    const r = runWeek({ event: 'schedule', ...answers });
    expect(r.status).toBe(0);
    expect(r.output).toBe('run=true\n');
    expect(r.stdout).toMatch(/::warning::/);
  });

  it('puts a time limit on every history call', () => {
    const calls = SCRIPT.split('\n').filter((l) => /\bgh api\b/.test(l));
    expect(calls).toHaveLength(2);
    for (const l of calls) expect(l).toMatch(/\btimeout "\$t" gh api -X GET /);
    // One 240 s budget for the whole scan, inside the job's 5 minutes; each call gets at most 60 s of what is left.
    expect(SCRIPT).toContain('deadline=$(( SECONDS + 240 ))');
    expect(SCRIPT).toContain('echo $(( left < 60 ? left : 60 ))');
    expect(SCRIPT.match(/t=\$\(limit\) \|\| open "time budget"/g)).toHaveLength(2);
  });
});
