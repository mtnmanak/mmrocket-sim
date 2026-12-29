import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const normalizeKeys = (text: string) => text.replace(/\r\n/g, '\n').replace(/^[ \t]*#[^\n]*/gm, '')
  .replace(/^(\s*(?:- )?)(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))[ \t]*:/gm, '$1$2$3$4:');

// Workflow/job keys are unordered. Bound each value by the next peer key.
const properties = (block: string, indent = 4) => {
  const keys = [...block.matchAll(new RegExp(`^ {${indent}}["']?([\\w-]+)["']?:`, 'gm'))];
  return keys.map((key, i) => ({ name: key[1], text: block.slice(key.index, keys[i + 1]?.index) }));
};

function isolatedPinnedWorkflow(text: string): boolean {
  // These owned workflows need no YAML references; reject rather than resolve them.
  if (/(?:^[ \t]*|:[ \t]+|[[{,][ \t]*|^[ \t]*-[ \t]+)[&*][^\s[\]{},]+/m.test(text)) return false;
  const source = normalizeKeys(text);
  const uses = [...source.matchAll(/\buses:\s*(\S+)/g)].map(match => match[1]!);
  if (!uses.length || !uses.every(action => action.startsWith('./') || /^[\w-]+\/[\w-]+@[a-f0-9]{40}$/.test(action))) return false;
  // The context can be passed whole (toJSON(secrets)), not just indexed.
  const secretReference = /\bsecrets\b/i;
  const root = properties(source, 0);
  const jobs = productionJobs(root.find(field => field.name === 'jobs')?.text ?? '');
  if (!jobs) return false;
  const job = (name: string) => jobs.find(field => field.name === name)?.text ?? '';
  if (/^ {4}secrets:/m.test(job('test'))) return false;
  if (['build', 'preflight', 'approve', 'deploy', 'delete'].some(name => !/^ {4}runs-on: ubuntu-24\.04(?:\s*#.*)?$/m.test(job(name)))) return false;
  if (['build', 'preflight'].some(name => secretReference.test(job(name)) || /^ {4}environment:/m.test(job(name)))) return false;
  if (secretReference.test(job('approve'))) return false;
  // Job/global env could expose secrets to npm before step-level checks apply.
  for (const name of ['deploy', 'delete']) {
    const fields = properties(job(name));
    if (fields.some(field => field.name !== 'steps' && secretReference.test(field.text))) return false;
    const steps = (fields.find(field => field.name === 'steps')?.text ?? '').split(/^ {6}- /m).slice(1);
    // Inspect the entire run value, including literal/folded block scalars.
    const installs = (step: string) => {
      // Flow mappings can put run after another field; exclude following fields.
      const flowRun = step.trimStart().startsWith('{')
        ? step.match(/[{,][ \t]*["']?run["']?[ \t]*:[ \t]*("[^"]*"|'[^']*'|[^,}]*)/)?.[1] : undefined;
      let run = (flowRun ?? step.match(/(?:^|\n {8})run:[ \t]*([^\n]*(?:\n(?:[ \t]*(?=\n|$)| {9,}[^\n]*))*)/)?.[1] ?? '').trim();
      // Decode the owned scalar forms before recognizing shell commands.
      if (/^>[+-]?\n/.test(run)) run = run.replace(/^>[+-]?\n/, '').replace(/\n/g, ' ');
      if ((run.startsWith('"') && run.endsWith('"')) || (run.startsWith("'") && run.endsWith("'"))) run = run.slice(1, -1);
      const aliases = new Set(['install', 'ci', 'i', 'clean-install', 'add', 'in', 'ic', 'it', 'isntall', 'install-clean', 'install-test']);
      return run.split(/\n|&&|\|\||[;|]/).some(command => {
        const tokens = command.trim().split(/\s+/);
        while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] ?? '')) tokens.shift();
        if (tokens.shift() !== 'npm') return false;
        while (tokens[0]?.startsWith('-')) {
          const option = tokens.shift()!;
          // Options may be switches, --key=value, or -x/--key value.
          if (!option.includes('=') && tokens[0] && !tokens[0].startsWith('-') && !aliases.has(tokens[0])) tokens.shift();
        }
        return aliases.has(tokens[0] ?? '');
      });
    };
    if (!steps.some(installs)) return false;
    // Preserve the base whole-step guard even when run extraction misses a key.
    if (steps.some(step => (/run\s*:\s*['"]?npm (install|ci)/.test(step) || installs(step)) && secretReference.test(step))) return false;
  }
  return !root.some(field => field.name !== 'jobs' && secretReference.test(field.text));
}

it('guards API action SHAs, runner parity and secret-free build/install steps', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  expect(isolatedPinnedWorkflow(workflow)).toBe(true);
  for (const match of workflow.matchAll(/uses: (?!\.\/)(\S+)|runs-on: ubuntu-24\.04/g)) {
    const replacement = match[1] ? 'uses: ' + match[1].replace(/@.*/, '@v4') : 'runs-on: ubuntu-latest';
    const changed = workflow.slice(0, match.index) + replacement + workflow.slice(match.index! + match[0].length);
    expect(isolatedPinnedWorkflow(changed), match[0]).toBe(false);
  }
  for (const addition of ['    environment: api-production', '    env:\n      TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}']) {
    expect(isolatedPinnedWorkflow(workflow.replace('  build:', '  build:\n' + addition))).toBe(false);
  }
  for (const [from, to] of [
    ['  deploy:', '  deploy:\n    env:\n      TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}'],
    ['jobs:', 'env:\n  TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n\njobs:'],
  ]) {
    expect(workflow).toContain(from);
    const changed = workflow.replace(from!, to!);
    expect(changed).not.toBe(workflow);
    expect(isolatedPinnedWorkflow(changed), from).toBe(false);
  }
  for (const match of workflow.matchAll(/run: npm (?:install|ci)[^\n]*/g)) {
    const changed = workflow.slice(0, match.index! + match[0].length) + '\n        env:\n          TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}' + workflow.slice(match.index! + match[0].length);
    expect(isolatedPinnedWorkflow(changed), match[0]).toBe(false);
  }
});

it.each(['deploy', 'delete'])('rejects %s job env after steps in either secret syntax', name => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  for (const reference of ['secrets.CLOUDFLARE_API_TOKEN', "secrets['X']"]) {
    const changed = workflow.replace(new RegExp(`(\\n  ${name}:[\\s\\S]*?)(?=\\n  [a-z][\\w-]*:|$)`),
      `$1\n    env:\n      TOKEN: \u0024{{ ${reference} }}\n`);
    expect(changed).not.toBe(workflow);
    expect(isolatedPinnedWorkflow(changed), reference).toBe(false);
  }
});

it('rejects bracket secret references anywhere in build and inherited workflow env', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  for (const [from, to] of [
    ['  build:', "  build:\n    env:\n      TOKEN: ${{ secrets['X'] }}"],
    ['- run: npm ci', "- run: echo ${{ secrets['X'] }}"],
    ['jobs:', "env:\n  TOKEN: ${{ secrets['X'] }}\n\njobs:"],
    ['run: npm ci --prefix', "env:\n          TOKEN: ${{ secrets['X'] }}\n        run: npm ci --prefix"],
  ]) {
    expect(workflow).toContain(from);
    expect(isolatedPinnedWorkflow(workflow.replace(from!, to!)), from).toBe(false);
  }
});

it('rejects inherited workflow env after jobs', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  expect(isolatedPinnedWorkflow(workflow + "\nenv:\n  TOKEN: ${{ secrets['X'] }}\n")).toBe(false);
});

it.each(['secrets.X', "secrets['X']", 'secrets["X"]', 'toJSON(secrets)'])('rejects %s throughout inherited scopes', reference => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  for (const quote of ['', "'", '"']) {
    const env = `${quote}env${quote}:\n      TOKEN: \u0024{{ ${reference} }}`;
    for (const name of ['build', 'deploy', 'delete']) {
      const changed = workflow.replace(`  ${name}:`, `  ${name}:\n    ${env}`);
      expect(changed).not.toBe(workflow);
      expect.soft(isolatedPinnedWorkflow(changed), `${name} ${quote} ${reference}`).toBe(false);
    }
    expect.soft(isolatedPinnedWorkflow(`${quote}env${quote}:\n  TOKEN: \u0024{{ ${reference} }}\n${workflow}`)).toBe(false);
  }
});

it.each(['ci', 'install', 'i', 'clean-install', 'add', 'in', 'ic', 'it', 'isntall', 'install-clean', 'install-test',
  '--prefix packages/api ci', '-C packages/api install', '--silent ci', '--prefix=packages/api ci'])('rejects secrets in npm %s steps in inline and block forms', command => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  for (const scalar of ['', '|', '>', '|-', '>-', '|+', '>+']) {
    for (const quote of ['', "'", '"']) {
      const install = `${quote}run${quote}: ${scalar ? scalar + '\n          ' : ''}npm ${command}`;
      const clean = workflow.replace(/run: npm ci --prefix[^\n]*/, install);
      expect.soft(isolatedPinnedWorkflow(clean), `clean ${command} ${scalar} ${quote}`).toBe(true);
      for (const reference of ['secrets.X', "secrets['X']", 'toJSON(secrets)']) {
        // Add an extra install so the required-install presence check cannot
        // conceal a missed secret check for an unfamiliar command spelling.
        for (const name of ['deploy', 'delete']) {
          const changed = workflow.replace(new RegExp(`(  ${name}:[\\s\\S]*?    steps:\\n)`),
            `$1      - ${install}\n        ${quote}env${quote}:\n          TOKEN: \u0024{{ ${reference} }}\n`);
          expect(changed).not.toBe(workflow);
          expect.soft(isolatedPinnedWorkflow(changed), `${name} ${command} ${scalar} ${quote} ${reference}`).toBe(false);
        }
      }
    }
  }
});

it('handles final-round blank lines, comments and nine-space block contents', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  for (const run of ['|\n          # install\n          npm i evil-pkg',
    '|\n          echo prep\n\n          npm i evil-pkg', '|\n         npm i evil-pkg']) {
    const clean = workflow.replace(/run: npm ci --prefix[^\n]*/, `run: ${run}`);
    expect.soft(isolatedPinnedWorkflow(clean), `clean ${run}`).toBe(true);
    for (const name of ['deploy', 'delete']) {
      const changed = workflow.replace(new RegExp(`(  ${name}:[\\s\\S]*?    steps:\\n)`),
        `$1      - run: ${run}\n        env:\n          TOKEN: \u0024{{ secrets.CLOUDFLARE_API_TOKEN }}\n`);
      expect(changed).not.toBe(workflow);
      expect.soft(isolatedPinnedWorkflow(changed), `${name} ${run}`).toBe(false);
    }
  }
});

it('preserves r5 f6a59fae whole-step rejection across installer layouts', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  expect(isolatedPinnedWorkflow(workflow)).toBe(true);
  const layouts = [
    '{\n          run: npm ci,\n          env: { T: "TOKEN" } }',
    '{ name: x,\n          run: npm ci, env: { T: "TOKEN" } }',
    '{ env: { T: "TOKEN" },\n          run: npm ci }',
    '  run: npm ci\n          env:\n            T: "TOKEN"',
    '{ env: { run: harmless, T: "TOKEN" }, run: npm ci }',
  ];
  for (const name of ['deploy', 'delete']) {
    for (const layout of layouts) {
      const clean = workflow.replace(new RegExp(`(  ${name}:[\\s\\S]*?    steps:\\n)`), `$1      - ${layout}\n`);
      expect(clean).not.toBe(workflow);
      expect.soft(isolatedPinnedWorkflow(clean), `clean ${name} ${layout}`).toBe(true);
      const changed = clean.replace('"TOKEN"', '"${{ secrets.X }}"');
      // Exact f6a59fae whole-step install/secret predicate and step boundary.
      const baseRejects = changed.split(/^ {6}- /m).slice(1).some(step =>
        /run: npm (?:install|ci)\b/.test(step) && /\bsecrets\s*(?:\.|\[)/.test(step));
      expect(baseRejects, layout).toBe(true);
      const currentAccepts = isolatedPinnedWorkflow(changed);
      expect.soft(currentAccepts, `${name} ${layout}`).toBe(false);
      expect.soft(baseRejects && currentAccepts, `new rejection must contain base: ${name} ${layout}`).toBe(false);
    }
  }
});

it('rejects r4 secret-bearing flow-mapping installers', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  expect(isolatedPinnedWorkflow(workflow)).toBe(true);
  for (const name of ['deploy', 'delete']) {
    for (const run of ['run: npm ci', '"run" : "npm install"', "'run': 'npm i'"]) {
      for (const fields of [`${run}, env: { T: "TOKEN" }`, `env: { T: "TOKEN" }, ${run}`]) {
        const clean = workflow.replace(new RegExp(`(  ${name}:[\\s\\S]*?    steps:\\n)`), `$1      - { ${fields} }\n`);
        expect(clean).not.toBe(workflow);
        expect.soft(isolatedPinnedWorkflow(clean), `clean ${name} ${fields}`).toBe(true);
        expect.soft(isolatedPinnedWorkflow(clean.replace('"TOKEN"', '"${{ secrets.X }}"')), `${name} ${fields}`).toBe(false);
      }
    }
  }
});

it('rejects r3 punctuation anchors and equivalent install scalars', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  for (const name of ['.tok', ':tok', '?tok', '@tok', '\u96ea']) {
    const anchored = workflow.replace('CLOUDFLARE_API_TOKEN: $', `CLOUDFLARE_API_TOKEN: &${name} $`);
    expect.soft(isolatedPinnedWorkflow(anchored), `anchor ${name}`).toBe(false);
    expect.soft(isolatedPinnedWorkflow(anchored.replace('  delete:', `  delete:\n    env:\n      TOKEN: *${name}`)), `inherited ${name}`).toBe(false);
    expect.soft(isolatedPinnedWorkflow(workflow.replace('  delete:', `  delete:\n    env:\n      TOKEN: *${name}`)), `alias ${name}`).toBe(false);
  }
  for (const run of ['"npm ci"', "'npm i'", '>\n          npm\n          ci', 'NODE_ENV=production npm ci']) {
    const clean = workflow.replace(/run: npm ci --prefix[^\n]*/, `run: ${run}`);
    expect.soft(isolatedPinnedWorkflow(clean), `clean ${run}`).toBe(true);
    for (const name of ['deploy', 'delete']) {
      const changed = workflow.replace(new RegExp(`(  ${name}:[\\s\\S]*?    steps:\\n)`),
        `$1      - run: ${run}\n        env:\n          TOKEN: \u0024{{ secrets.X }}\n`);
      expect(changed).not.toBe(workflow);
      expect.soft(isolatedPinnedWorkflow(changed), `${name} ${run}`).toBe(false);
    }
  }
});

it('rejects r2 spaced keys, echoed installs, anchors and aliases', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  for (const quote of ['', "'", '"']) {
    const key = (name: string) => `${quote}${name}${quote} :`;
    expect.soft(isolatedPinnedWorkflow(workflow.replace(/^(\s*(?:- )?)([\w-]+):/gm, `$1${quote}$2${quote} :`)), 'clean spaced keys').toBe(true);
    const extra = workflow.replace('  delete:', `  delete:\n    ${key('env')}\n      TOKEN: \u0024{{ secrets.X }}`);
    expect.soft(isolatedPinnedWorkflow(extra), 'spaced env before steps').toBe(false);
    expect.soft(isolatedPinnedWorkflow(`${workflow}\n    ${key('env')}\n      TOKEN: \u0024{{ secrets.X }}\n`), 'spaced env after steps').toBe(false);
  }
  const extra = workflow.replace(/( {2}delete:[\s\S]*? {4}steps:\n)/, '$1      - "run" : npm i\n        env:\n          TOKEN: ${{ secrets.X }}\n');
  expect.soft(isolatedPinnedWorkflow(extra), 'extra spaced run with safe installer retained').toBe(false);
  expect.soft(isolatedPinnedWorkflow(workflow.replaceAll('run: npm ci --prefix', 'run: echo npm ci --prefix')), 'echo is not install').toBe(false);
  const anchored = workflow.replace('CLOUDFLARE_API_TOKEN: $', 'CLOUDFLARE_API_TOKEN: &tok $');
  expect.soft(isolatedPinnedWorkflow(anchored), 'anchor alone').toBe(false);
  expect.soft(isolatedPinnedWorkflow(anchored.replace('  delete:', '  delete:\n    env:\n      TOKEN: *tok')), 'secret alias').toBe(false);
  expect.soft(isolatedPinnedWorkflow(workflow.replace('  delete:', '  delete:\n    env:\n      TOKEN: *tok')), 'alias alone').toBe(false);
});

it.each(["'", '"'])('checks equivalent %s-quoted workflow keys', quote => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  const quoted = (text: string) => text.replace(/^(\s*(?:- )?)([\w-]+):/gm, `$1${quote}$2${quote}:`);
  expect(isolatedPinnedWorkflow(quoted(workflow))).toBe(true);
  expect(isolatedPinnedWorkflow(workflow.replace('  build:', `  build:\n    ${quote}environment${quote}: api-production`))).toBe(false);
  const unpinned = workflow.replace(/(uses: actions\/checkout)@[a-f0-9]+/, '$1@v4');
  expect(unpinned).not.toBe(workflow);
  expect(isolatedPinnedWorkflow(quoted(unpinned))).toBe(false);
});

const wranglerCheckout = '/.gitignore\n/package.json\n/package-lock.json\n/packages/api/wrangler.toml\n/scripts/is-main.mjs\n/scripts/stage-deploy-wrangler.mjs';
const productionCheckouts: Record<string, string> = {
  preflight: '/scripts/api-release.mjs\n/scripts/is-main.mjs',
  deploy: '/.gitignore\n/package.json\n/package-lock.json\n/packages/api/wrangler.toml\n/scripts/api-release.mjs\n/scripts/is-main.mjs\n/scripts/stage-deploy-wrangler.mjs\n/version.json',
  delete: wranglerCheckout,
};
const automaticEligibilityClauses = [
  "github.event_name == 'workflow_run'",
  "github.event.workflow_run.conclusion == 'success'",
  "github.event.workflow_run.head_branch == 'main'",
  'github.event.workflow_run.head_repository.full_name == github.repository',
  "(github.event.workflow_run.event == 'push' || github.event.workflow_run.event == 'workflow_dispatch')",
  'github.event.workflow_run.head_sha == github.sha',
];
const automaticEligibility = automaticEligibilityClauses.join(' && ');
const dispatchDelete = "inputs.action == 'delete'";
const mainRef = "github.ref == 'refs/heads/main'";
const deployAction = `((github.event_name == 'workflow_dispatch' && inputs.action == 'deploy') || (${automaticEligibility}))`;
const deployFromMain = `${deployAction} && ${mainRef}`;
const preflightPassed = "needs.preflight.result == 'success'";
const productionConditions = {
  build: deployFromMain,
  test: deployFromMain,
  preflight: `\${{ ${mainRef} && !cancelled() && (${dispatchDelete} || (${deployAction} && needs.build.result == 'success' && needs.test.result == 'success')) }}`,
  // Any answer of the gate but a clear "false" asks the owner. Skipped then means: nothing needed approval.
  approve: `\${{ !cancelled() && ${mainRef} && ${preflightPassed} && needs.preflight.outputs.review != 'false' }}`,
  deploy: `\${{ !cancelled() && ${deployFromMain} && ${preflightPassed} && needs.build.result == 'success' && needs.test.result == 'success' && (needs.approve.result == 'success' || (needs.approve.result == 'skipped' && needs.preflight.outputs.review == 'false')) }}`,
  // Delete skips build and test. The explicit status function bypasses the implicit success() on skipped ancestors.
  delete: `\${{ !cancelled() && ${dispatchDelete} && ${mainRef} && ${preflightPassed} && needs.approve.result == 'success' }}`,
};

function productionJobs(block: string) {
  const jobs = properties(block, 2);
  const expected = Object.keys(productionConditions);
  const directLines = block.match(/^ {2}\S/gm) ?? [];
  if (!/^jobs:[ \t]*(?:#.*)?$/m.test(block) || directLines.length !== jobs.length || jobs.length !== expected.length
    || !expected.every(name => jobs.some(job => job.name === name))) return undefined;
  return jobs;
}

const testSuites = readFileSync(new URL('../../../.github/workflows/test-suites.yml', import.meta.url), 'utf8');

function checkoutSettings(block: string): string[] {
  return block.split(/^ {6}- +/m).slice(1).filter(step => /\bactions\/checkout@/i.test(step))
    .map(step => step.match(/(?:^|\n {8})with:[ \t]*(?:#.*)?\n((?:[ \t]*\n| {9,}\S[^\n]*(?:\n|$))*)/)?.[1] ?? '');
}

function usesEventCheckoutRef(settings: string): boolean {
  // Check every direct input key. Checkout inputs in these workflows use block mappings.
  const keys = settings.match(/^ {10}\S.*$/gm) ?? [];
  return keys.length > 0 && keys.every(key => /^ {10}(?!ref:)[\w-]+:/i.test(key));
}

function productionGuards(workflow: string, suites = testSuites): boolean {
  const source = normalizeKeys(workflow);
  const triggers = source.split(/^on:\s*$/m)[1]?.split(/^\S/m)[0] ?? '';
  const triggerFields = properties(triggers, 2);
  if (triggerFields.map(field => field.name).join(',') !== 'workflow_run,workflow_dispatch') return false;
  const workflowRun = triggers.match(/^ {2}workflow_run:\n([\s\S]*?)(?=^ {2}\S)/m)?.[1]?.trimEnd();
  if (workflowRun !== '    workflows: [Deploy]\n    types: [completed]\n    branches: [main]') return false;

  const inputs = properties(triggerFields[1]!.text, 4).find(field => field.name === 'inputs');
  const action = properties(inputs?.text ?? '', 6).find(field => field.name === 'action');
  const actionFields = properties(action?.text ?? '', 8).map(field => field.text.trim());
  if (!['type: choice', 'options: [deploy, delete]', 'default: deploy'].every(field => actionFields.includes(field))) return false;

  const jobs = productionJobs(properties(source, 0).find(field => field.name === 'jobs')?.text ?? '');
  if (!jobs) return false;
  return Object.entries(productionConditions).every(([job, expectedCondition]) => {
    const block = jobs.find(field => field.name === job)?.text ?? '';
    const condition = block.match(/^ {4}if: (.*)$/m)?.[1];
    if (condition !== expectedCondition) return false;
    if (job === 'test') {
      const checkouts = checkoutSettings(normalizeKeys(suites));
      return /^ {4}uses:/m.test(block) && !/^ {4}secrets:/m.test(block)
        && checkouts.length > 0 && checkouts.every(usesEventCheckoutRef);
    }
    if (job === 'approve') {
      // It only waits: no code of the repository, no token, nothing it could write.
      return /^ {4}environment: api-review$/m.test(block) && /^ {4}permissions: \{\}$/m.test(block) && !/\buses:/.test(block);
    }
    const checkouts = checkoutSettings(block);
    return (['build', 'preflight'].includes(job) || /^ {4}environment: api-production$/m.test(block))
      && checkouts.length > 0 && checkouts.every(settings => {
        if (!usesEventCheckoutRef(settings) || !/^ {10}persist-credentials: false$/m.test(settings)) return false;
        if (job === 'build') return true;
        return /^ {10}sparse-checkout-cone-mode: false$/m.test(settings)
          && settings.match(/^ {10}sparse-checkout: \|\n((?: {12}[^\n]*\n)*)/m)?.[1]
            ?.trim().split(/\n */).join('\n') === productionCheckouts[job];
      });
  });
}

it('pins main-only API job conditions, the production environment and credential-free checkouts in the actual workflow', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  expect(productionGuards(workflow)).toBe(true);
  const reusableDeploy = workflow.replace(/\n {2}deploy:[\s\S]*?(?=\n {2}delete:)/,
    `\n  deploy:\n    if: ${productionConditions.deploy}\n    uses: ./.github/workflows/test-suites.yml\n`);
  expect(reusableDeploy).not.toBe(workflow);
  expect(productionGuards(reusableDeploy)).toBe(false);
  for (const key of ['secrets:', '"secrets":', "'secrets' :", 'secrets :']) {
    const changed = workflow.replace('  test:', `  test:\n    ${key} inherit`);
    expect(changed).not.toBe(workflow);
    expect(isolatedPinnedWorkflow(changed), key).toBe(false);
    expect(productionGuards(changed), key).toBe(false);
  }
  for (const token of [" && github.ref == 'refs/heads/main'", 'environment: api-production', 'persist-credentials: false']) {
    // Prove every occurrence is guarded without modifying the workflow file.
    let start = workflow.indexOf(token);
    while (start >= 0) {
      const changed = workflow.slice(0, start) + workflow.slice(start + token.length);
      expect(changed).not.toBe(workflow);
      expect(productionGuards(changed), token).toBe(false);
      start = workflow.indexOf(token, start + token.length);
    }
  }
});

it('pins the automatic trigger to completed Deploy runs on main alongside manual dispatch', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  for (const trigger of ['push', 'pull_request_target']) {
    const changed = workflow.replace('on:\n', `on:\n  ${trigger}:\n`);
    expect(changed).not.toBe(workflow);
    expect(productionGuards(changed), trigger).toBe(false);
  }
  for (const [from, to] of [
    ['    workflows: [Deploy]\n', '    workflows: [API deploy]\n'],
    ['    types: [completed]\n', ''],
    ['    types: [completed]\n', '    types: [requested]\n'],
    ['    branches: [main]\n', ''],
    ['    branches: [main]\n', '    branches: [other]\n'],
  ] as const) {
    const changed = workflow.replace(from, to);
    expect(changed).not.toBe(workflow);
    expect(productionGuards(changed), `${from.trim()} -> ${to.trim()}`).toBe(false);
  }
});

it('allows only build, test, preflight, approve, deploy and delete in the API workflow', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  expect(productionGuards(workflow)).toBe(true);
  expect(isolatedPinnedWorkflow(workflow)).toBe(true);
  const changed = `${workflow}
  extra:
    runs-on: ubuntu-24.04
    environment: api-production
    steps:
      - run: echo extra job
        env:
          TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
`;
  expect(changed).not.toBe(workflow);
  expect(productionGuards(changed)).toBe(false);
  expect(isolatedPinnedWorkflow(changed)).toBe(false);
});

it('pins manual dispatch to a deploy or delete choice with deploy as the default', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  expect(productionGuards(workflow)).toBe(true);
  for (const [from, to] of [
    ['type: choice', 'type: string'],
    ['options: [deploy, delete]', 'options: [deploy]'],
    ['default: deploy', 'default: delete'],
  ] as const) {
    const changed = workflow.replace(from, to);
    expect(changed).not.toBe(workflow);
    expect(productionGuards(changed), to).toBe(false);
  }
});

it('requires the event SHA in every API and reusable suite checkout', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  expect(productionGuards(workflow, testSuites)).toBe(true);
  for (const [source, job] of [
    [workflow, 'build'], [workflow, 'preflight'], [workflow, 'deploy'], [workflow, 'delete'],
    [testSuites, 'suite'], [testSuites, 'stability-worker'],
  ] as const) {
    const jobs = properties(source, 0).find(field => field.name === 'jobs')?.text ?? '';
    const block = properties(jobs, 2).find(field => field.name === job)?.text ?? '';
    const checkout = block.match(/(- uses: actions\/checkout@[^\n]*\n {8}with:\n)( {10}persist-credentials: false)/);
    expect(checkout, job).not.toBeNull();
    for (const input of ['ref: main', "'ref' : old-branch", '"ref": 123abc', 'ref:']) {
      const changed = source.replace(block, () => block.replace(checkout![0], `${checkout![1]}          ${input}\n${checkout![2]}`));
      expect(changed).not.toBe(source);
      const guarded = source === workflow ? productionGuards(changed, testSuites) : productionGuards(workflow, changed);
      expect(guarded, `${job}: ${input}`).toBe(false);
    }
  }
});

it('requires every automatic eligibility clause for each deploy job and rejects automatic deletes', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  for (const job of ['build', 'test', 'preflight', 'deploy'] as const) {
    const startOfJob = workflow.indexOf(`\n  ${job}:`);
    const condition = productionConditions[job];
    for (const [index, clause] of automaticEligibilityClauses.entries()) {
      const reduced = automaticEligibilityClauses.filter((_, i) => i !== index).join(' && ');
      const changed = workflow.slice(0, startOfJob) + workflow.slice(startOfJob)
        .replace(condition, condition.replace(automaticEligibility, reduced));
      expect(changed).not.toBe(workflow);
      expect(productionGuards(changed), `${job}: ${clause}`).toBe(false);
    }
  }
  const changed = workflow.replace(productionConditions.delete,
    productionConditions.delete.replace(dispatchDelete, `(${dispatchDelete} || ${automaticEligibility})`));
  expect(changed).not.toBe(workflow);
  expect(productionGuards(changed)).toBe(false);
});

it('refuses missing, widened or cone-mode production checkouts', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  for (const job of ['preflight', 'deploy', 'delete']) {
    const productionCheckout = productionCheckouts[job]!;
    const last = productionCheckout.split('\n').at(-1)!;
    const at = workflow.indexOf(`\n  ${job}:`);
    const head = workflow.slice(0, at), tail = workflow.slice(at);
    for (const [from, to] of [
      ['          sparse-checkout-cone-mode: false', '          sparse-checkout-cone-mode: true'],
      [`          sparse-checkout: |\n${productionCheckout.split('\n').map(line => `            ${line}\n`).join('')}`, ''],
      [`            ${last}\n`, `            ${last}\n            /packages/api/package.json\n`],
    ]) {
      expect(tail).toContain(from);
      const changed = head + tail.replace(from!, to!);
      expect(changed).not.toBe(workflow);
      expect(productionGuards(changed), `${job}: ${to}`).toBe(false);
    }
  }
});

it('requires checks of the checked-out SHA before uploading the Worker', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  const assertGate = (text: string) => {
    const source = normalizeKeys(text);
    const job = (name: string) => source.split(`\n  ${name}:`)[1]?.split(/\n {2}[a-z][\w-]*:/)[0] ?? '';
    const build = job('build');
    const upload = build.indexOf('uses: actions/upload-artifact@');
    expect(upload).toBeGreaterThan(0);
    for (const command of ['npm run typecheck', 'npm run lint -- --max-warnings 0']) {
      const check = build.indexOf(`- run: ${command}\n`);
      expect(check, command).toBeGreaterThan(0);
      expect(check, command).toBeLessThan(upload);
    }
    expect(build).not.toMatch(/- run: npm test\s*$/m);
    expect(build).not.toMatch(/continue-on-error|^ {8}if:|if:.*always\(/m);
    expect(job('test')).toMatch(/^ {4}uses: \.\/\.github\/workflows\/test-suites\.yml$/m);
    const test = job('test');
    expect(test).not.toMatch(/^ {4}secrets:/m);
    expect(test.match(/^ {4}permissions:\n((?: {6}[^\n]*\n)*)/m)?.[1]?.trim()).toBe('contents: read');
    expect(job('deploy')).toMatch(/^ {4}needs: \[build, test, preflight, approve\]$/m);
  };
  assertGate(workflow);
  for (const [from, to] of [
    ['- run: npm run typecheck', '- run: echo skip typecheck'],
    ['- run: npm run lint -- --max-warnings 0', '- run: echo skip lint'],
    ['- run: npm ci', '- run: npm test'],
    ['uses: ./.github/workflows/test-suites.yml', 'uses: ./wrong.yml'],
    ['needs: [build, test, preflight, approve]', 'needs: [build, preflight, approve]'], ['needs: [build, test, preflight, approve]', 'needs: [build, test, preflight]'],
    ['- run: npm ci', '- run: npm ci\n        continue-on-error: true'],
    ['- run: npm ci', "- run: npm ci\n        if: always()"],
    ['- run: npm run typecheck', '- run: npm run typecheck\n        if: false'],
    ['    uses: ./.github/workflows/test-suites.yml', '    uses: ./.github/workflows/test-suites.yml\n    secrets: inherit'],
    ...['"secrets":', "'secrets' :", 'secrets :'].map(key =>
      ['    uses: ./.github/workflows/test-suites.yml', `    uses: ./.github/workflows/test-suites.yml\n    ${key} inherit`]),
    ['uses: ./.github/workflows/test-suites.yml\n    permissions:\n      contents: read',
      'uses: ./.github/workflows/test-suites.yml\n    permissions:\n      contents: write'],
    ['uses: actions/upload-artifact@', 'uses: missing/upload@'],
  ]) {
    expect(workflow).toContain(from);
    expect(() => assertGate(workflow.replace(from!, to!)), from).toThrow();
  }
  for (const command of ['npm run typecheck', 'npm run lint -- --max-warnings 0']) {
    const late = workflow.replace(`      - run: ${command}`, '      # moved check')
      .replace('\n  test:', `\n      - run: ${command}\n\n  test:`);
    expect(() => assertGate(late), `late ${command}`).toThrow();
  }
});

it('keeps the approval: its environment, its result, and what the gate says', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/api-deploy.yml', import.meta.url), 'utf8');
  for (const [from, to] of [
    ['    environment: api-review\n', ''],
    ['    environment: api-review\n', '    environment: api-production\n'],
    ["needs.preflight.outputs.review != 'false'", "needs.preflight.outputs.review == 'true'"],
    ["(needs.approve.result == 'skipped' && needs.preflight.outputs.review == 'false')", "needs.approve.result == 'skipped'"],
    ["needs.approve.result == 'success' || (", "needs.approve.result != 'failure' || ("],
    [" && needs.preflight.result == 'success' && needs.approve.result == 'success' }}", " && needs.preflight.result == 'success' }}"],
    ['    permissions: {}\n', '    permissions:\n      contents: write\n'],
  ] as const) {
    expect(workflow).toContain(from);
    expect(productionGuards(workflow.replace(from, to)), `${from.trim()} -> ${to.trim()}`).toBe(false);
  }
});

it('pins the production CPU budget and its README disclosure', () => {
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  // Only the root limits table applies in production, not dev.limits or env.*.
  const limits = toml.split(/^\[limits\]\s*$/m)[1]?.split(/^\[/m)[0];
  expect(limits).toBeDefined();
  const cpuMs = Number(limits?.match(/^cpu_ms\s*=\s*(\d+)\s*$/m)?.[1]);
  expect(cpuMs).toBe(300_000);
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  expect(readme).toContain(`limits.cpu_ms = ${cpuMs}`);
  expect(readme).toContain(`(${cpuMs / 1000} s)`);
  for (const text of [toml, readme]) {
    expect(text).toMatch(/P999.*124/);
    expect(text).toMatch(/129\/129/);
    expect(text).toMatch(/0 kills/);
    expect(text).toContain('KERNEL_UNAVAILABLE');
  }
  expect(readme).toMatch(/headersTimeout.*300 s/);
  expect(readme).toMatch(/60.120 s.*proxy|prox.*60.120 s/);
  expect(readme).toMatch(/continues.*CPU|CPU.*continues/);
});

it('uses the deployed compatibility date in every Worker smoke test', () => {
  const source = readFileSync(new URL('./cancel.test.ts', import.meta.url), 'utf8');
  expect(source).not.toMatch(/compatibilityDate:\s*['"]/);
  expect(source).toContain('wrangler.toml');
});

it('counts the initial cross-runtime comparison as responses, flights and refusals', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  expect(readme).toMatch(/127 (?:compared )?responses[\s\S]*109 (?:HTTP 200 )?flight results[\s\S]*18 (?:HTTP 422 )?refusals/);
  expect(readme).not.toContain('127 designs were flown');
});

it('publishes only the custom hostname with the per-key production binding', () => {
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const root = toml.split(/^\[/m)[0]!;
  expect(root).toMatch(/^workers_dev\s*=\s*false$/m);
  expect(root).toMatch(/^preview_urls\s*=\s*false$/m);
  expect(root).toContain('routes = [{ pattern = "api.mmrsim.mountainmanrockets.com", custom_domain = true }]');
  const rate = toml.split(/^\[\[ratelimits\]\]\s*$/m)[1]?.split(/^\[/m)[0];
  expect(rate).toMatch(/^name\s*=\s*"RATE_LIMITER"$/m);
  expect(rate).toMatch(/^namespace_id\s*=\s*"[^"]+"$/m);
  expect(rate).toMatch(/^simple\s*=\s*\{ limit = 20, period = 60 \}$/m);
});
