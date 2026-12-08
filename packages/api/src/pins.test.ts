import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = (name: string) => readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8');
const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  devDependencies: { wrangler: string };
}).devDependencies.wrangler;

/** Read one step property and its more-indented body. */
function stepField(step: string, name: string): RegExpMatchArray | null {
  const indent = step.match(/^ +/)![0].length;
  return step.match(new RegExp(`^ {${indent}}(?:${name}|"${name}"|'${name}')[ \\t]*:[ \\t]*(.*)((?:\n {${indent + 1},}.*)*)`, 'm'));
}

/** Read commands from the step's plain, quoted or block run scalar. */
function runCommands(step: string): string[] {
  const run = stepField(step, 'run');
  if (!run) return [];
  const scalar = run[1]!;
  const command = /^[|>][+-]?$/.test(scalar)
    ? run[2]!.trim().split('\n').map(line => line.trim()).join(scalar.startsWith('>') ? ' ' : '\n')
    : yamlScalar(scalar);
  return withoutYamlComments(command.replace(/\\\n/g, ' '))
    .flatMap(line => line.split(/&&|\|\||;/))
    .map(line => line.trim());
}

function wranglerInstallArgs(commands: string[]): string[] {
  return commands.flatMap(line => (line.match(/^npm\s+(?:i|install)\s+(.+)$/)?.[1] ?? '').split(/\s+/))
    .map(yamlScalar).filter(arg => /^wrangler(?:@|$)/.test(arg));
}

function assertStagedInstalls(steps: string[][], job: string, pin: string): number {
  const commands = steps.flatMap(step => step.map((command, stepIndex) => ({ command, step, stepIndex })));
  const installDirs = commands.map(({ command }) => {
    const prefix = command.match(/^npm\s+ci(?:\s+\S+)*?\s+--prefix(?:=|\s+)("[^"]*"|'[^']*'|\S+)(?=\s|$)/)?.[1];
    return prefix && yamlScalar(prefix);
  });
  let count = 0;
  for (const [index, { command, step, stepIndex }] of commands.entries()) {
    const stage = command.match(/^node\s+scripts\/stage-deploy-wrangler\.mjs(?:\s+("[^"]*"|'[^']*'|\S+))?(?:\s+(\S+))?(?=\s|$)/);
    if (!stage) continue;
    // The Pages build smoke step assigns its pin before staging in the same run block.
    const argument = stage[2] === '"$pin"'
      ? step.slice(0, stepIndex).reverse().find(line => line.startsWith('pin='))?.slice('pin='.length)
      : stage[2] && yamlScalar(stage[2]);
    expect(argument, `${job} Wrangler staging argument`).toBe(`wrangler@${pin}`);
    expect(installDirs.slice(index + 1), `${job} Wrangler install argument (staged npm ci prefix)`)
      .toContain(yamlScalar(stage[1]!));
    count++;
  }
  return count;
}

/** Read the install and action inputs from the named deploy job's block-style steps. */
function assertJobPins(source: string, job: string, pin: string): void {
  const active = withoutYamlComments(source).filter(Boolean).join('\n');
  const jobs = active.match(/^jobs:\n((?: +.*\n?)*)/m)?.[1]?.split(/\n(?= {2}[\w-]+:)/);
  const steps = jobs?.find(block => block.startsWith(`  ${job}:\n`))
    ?.split(/(?=\n {6}- )/).slice(1).map(step => step.replace(/^\n( +)- /, '$1  ')) ?? [];
  const activeSteps = steps.filter(step => {
    const condition = stepField(step, 'if')?.[1] ?? '';
    return !/^(?:false|\$\{\{\s*false\s*\}\})$/i.test(yamlScalar(condition));
  });
  const commandSteps = activeSteps.map(runCommands);
  const installs = wranglerInstallArgs(commandSteps.flat());
  const stagedCount = assertStagedInstalls(commandSteps, job, pin);
  expect(installs.length + stagedCount, `${job} Wrangler install argument`).toBeGreaterThan(0);
  for (const install of installs) expect(install, `${job} Wrangler install argument`).toBe(`wrangler@${pin}`);
  const actions = activeSteps.filter(step => /^cloudflare\/wrangler-action@\S+$/.test(stepField(step, 'uses')?.[1] ?? ''));
  if (!stagedCount || actions.length) {
    const inputs = actions.flatMap(step => {
      const withBlock = stepField(step, 'with')?.[2] ?? '';
      return [...withBlock.matchAll(/^ {10}wranglerVersion: (.+)$/gm)].map(match => yamlScalar(match[1]!));
    });
    expect(inputs, `${job} Wrangler action input`).toEqual([pin]);
  }
}

function assertWorkflowPins(pages: string, api: string, pin: string): void {
  expect(pin, 'API devDependency must pin an exact stable Wrangler version').toMatch(/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/);
  assertJobPins(pages, 'deploy', pin);
  assertJobPins(api, 'deploy', pin);
  assertJobPins(api, 'delete', pin);
}

it('holds the API and every manually maintained deployment Wrangler pin together', () => {
  const pages = workflow('deploy.yml');
  assertWorkflowPins(pages, workflow('api-deploy.yml'), version);
  assertJobPins(pages, 'build', version);
});

describe('Wrangler pin guard', () => {
  const installer = `run: npm install --no-save --no-package-lock wrangler@${version}`;
  const legacyJob = (name: string) => `  ${name}:
    steps:
      - name: Install Wrangler
        ${installer}
      - uses: cloudflare/wrangler-action@v4
        with:
          wranglerVersion: "${version}"
`;
  const pages = `jobs:\n${legacyJob('deploy')}`;
  const api = `jobs:\n${legacyJob('deploy')}${legacyJob('delete')}`;

  it.each([
    `"npm install --no-save --no-package-lock wrangler@${version}"`,
    `'npm install --no-save --no-package-lock wrangler@${version}'`,
    `|\n          echo 'Installing Wrangler'\n          npm install --no-save --no-package-lock wrangler@${version}`,
    `>-\n          npm install --no-save --no-package-lock\n          wrangler@${version}`,
  ])('reads a pinned Wrangler installer from %s', run => {
    expect(() => assertWorkflowPins(pages, api.replace(installer, `run: ${run}`), version)).not.toThrow();
  });

  it.each([
    '"npm install --no-save --no-package-lock wrangler"',
    '|\n          echo Installing Wrangler\n          npm install --no-save --no-package-lock wrangler',
  ])('rejects an unpinned Wrangler installer beside a disabled pinned installer (%s)', run => {
    const invalid = api.replace(installer,
      `if: \${{ false }}\n        ${installer}\n      - run: ${run}`);
    expect(() => assertWorkflowPins(pages, invalid, version)).toThrow(/deploy Wrangler install argument/);
  });

  it.each(['false', '${{ false }}'])('rejects an install disabled by if: %s', condition => {
    const invalid = api.replace(installer, `if: ${condition}\n        ${installer}`);
    expect(() => assertWorkflowPins(pages, invalid, version)).toThrow(/deploy Wrangler install argument/);
  });

  describe.each([
    '"run": npm install wrangler',
    "'run': npm install wrangler",
    'run: |\n         npm install wrangler',
  ])('Wrangler installer written as %s', run => {
    it.each(['true', '${{ false }}'])('rejects a bare install beside a pin with if: %s', condition => {
      const invalid = api.replace(installer, `if: ${condition}\n        ${installer}\n      - ${run}`);
      expect(() => assertWorkflowPins(pages, invalid, version)).toThrow(/deploy Wrangler install argument/);
    });
    it('reads the versioned install', () => {
      const pinned = api.replace(installer, `${run}@${version}`);
      expect(() => assertWorkflowPins(pages, pinned, version)).not.toThrow();
    });
  });

  const stagingSteps = `      - run: node scripts/stage-deploy-wrangler.mjs "$RUNNER_TEMP/deploy-wrangler" wrangler@${version}
      - run: npm ci --prefix "$RUNNER_TEMP/deploy-wrangler" --ignore-scripts --no-audit
`;
  const stagedJob = (name: string) => `  ${name}:\n    steps:\n${stagingSteps}`;

  it('accepts the staged Wrangler install in all deploy jobs without an action pin', () => {
    const pagesStaged = `jobs:\n${stagedJob('deploy')}`;
    const apiStaged = `jobs:\n${stagedJob('deploy')}${stagedJob('delete')}`;
    expect(() => assertWorkflowPins(pagesStaged, apiStaged, version)).not.toThrow();
  });

  it('checks the Pages build smoke pin assigned in the staging step', () => {
    const build = `jobs:
  build:
    steps:
      - run: |
          pin=wrangler@${version}
          node scripts/stage-deploy-wrangler.mjs "$stage" "$pin"
          npm ci --prefix "$stage" --ignore-scripts --no-audit
`;
    expect(() => assertJobPins(build, 'build', version)).not.toThrow();
    expect(() => assertJobPins(build.replace(`pin=wrangler@${version}`, 'pin=wrangler@latest'), 'build', version))
      .toThrow(/build Wrangler staging argument/);
    const pinInDifferentStep = build.replace(`      - run: |\n          pin=wrangler@${version}`,
      `      - run: pin=wrangler@${version}\n      - run: |`);
    expect(() => assertJobPins(pinInDifferentStep, 'build', version)).toThrow(/build Wrangler staging argument/);
  });

  it.each([
    ['a bare staging argument', stagingSteps.replace(`wrangler@${version}`, 'wrangler')],
    ['a mismatched staging pin', stagingSteps.replace(`wrangler@${version}`, 'wrangler@1.2.3')],
    ['an install in a different directory', stagingSteps.replace('ci --prefix "$RUNNER_TEMP/deploy-wrangler"', 'ci --prefix "$RUNNER_TEMP/other"')],
    ['a disabled staged install', stagingSteps.replace('- run: npm ci', '- if: false\n        run: npm ci')],
    ['the install before staging', stagingSteps.trimEnd().split('\n').reverse().join('\n') + '\n'],
  ])('rejects a staged Wrangler install with %s', (_scenario, invalid) => {
    // A valid legacy install must not mask a broken staging command.
    expect(() => assertWorkflowPins(`jobs:\n${legacyJob('deploy')}${invalid}`, api, version))
      .toThrow(/deploy Wrangler (?:staging|install) argument/);
  });

  it('accepts multiple install commands when each Wrangler argument is pinned', () => {
    const multiple = api.replace(installer, `${installer}\n      - ${installer}`);
    expect(() => assertWorkflowPins(pages, multiple, version)).not.toThrow();
  });

  it.each(['wrangler', 'wrangler@latest', `wrangler@^${version}`])(
    'rejects %s in the active API install even when the old pin appears in a comment', install => {
      const invalid = api.replace(`--no-package-lock wrangler@${version}`,
        `--no-package-lock ${install} # wrangler@${version}`);
      expect(invalid).not.toBe(api);
      expect(() => assertWorkflowPins(pages, invalid, version)).toThrow();
    });

  it('rejects matching ranges across all seven pins', () => {
    expect(() => assertWorkflowPins(pages.replaceAll(version, '4'), api.replaceAll(version, '4'), '4')).toThrow();
  });
});

it('keeps Wrangler out of automatic npm updates while its deployment pins are manual', () => {
  const dependabot = readFileSync(new URL('../../../.github/dependabot.yml', import.meta.url), 'utf8');
  expect(ignoresApiWrangler(dependabot)).toBe(true);
});

/** Strip comments and preserve indentation and quoted # characters. */
function withoutYamlComments(source: string): string[] {
  return source.split(/\r?\n/).map(line =>
    (line.match(/^(?:[^#'"\n]|'[^']*(?:''[^']*)*'|"(?:[^"\\]|\\.)*")*/)?.[0] ?? '').trimEnd());
}

function yamlScalar(value: string): string {
  if (value.startsWith('"')) return JSON.parse(value) as string;
  if (value.startsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  return value;
}

/** Structural reader for this file's block-style updates/ignore lists; no YAML dependency. */
function ignoresApiWrangler(source: string): boolean {
  const lines = withoutYamlComments(source)
    .map(line => ({ indent: line.search(/\S/), text: line.trim() })).filter(line => line.text);
  const updates = lines.findIndex(line => line.text === 'updates:');
  if (updates < 0) return false;
  const entryIndent = lines[updates + 1]?.indent;
  if (entryIndent === undefined) return false;
  const entries: (typeof lines)[] = [];
  for (const line of lines.slice(updates + 1)) {
    if (line.indent <= lines[updates]!.indent) break;
    if (line.indent === entryIndent && line.text.startsWith('- ')) entries.push([]);
    entries.at(-1)?.push(line);
  }
  return entries.some(entry => {
    const property = (name: string) => entry.find(line =>
      (line.indent === entryIndent || line.indent === entryIndent + 2)
      && line.text.replace(/^- /, '').startsWith(`${name}:`))?.text.replace(/^- /, '').slice(name.length + 1).trim();
    const ecosystem = property('package-ecosystem');
    const directory = property('directory');
    if (!ecosystem || yamlScalar(ecosystem) !== 'npm' || !directory) return false;
    const scope = yamlScalar(directory).replace(/\/$/, '');
    if (scope !== '' && scope !== '/packages' && scope !== '/packages/api') return false;
    const ignoreIndex = entry.findIndex(line => line.indent === entryIndent + 2 && line.text === 'ignore:');
    if (ignoreIndex < 0) return false;
    const ignores: (typeof lines)[] = [];
    for (const line of entry.slice(ignoreIndex + 1)) {
      if (line.indent <= entryIndent + 2) break;
      if (line.indent === entryIndent + 4 && line.text.startsWith('- ')) ignores.push([]);
      ignores.at(-1)?.push(line);
    }
    // A lone dependency-name ignores all versions; update-types/versions restrict it.
    return ignores.some(item => item.length === 1 && item[0]!.text.startsWith('- dependency-name:')
      && yamlScalar(item[0]!.text.slice('- dependency-name:'.length).trim()) === 'wrangler');
  });
}

it.each(['wrangler', "'wrangler'", '"wrangler"'])('reads quoted/unquoted npm, directory and ignore scalars: %s', name => {
  expect(ignoresApiWrangler(`updates:
  - package-ecosystem: 'npm'
    directory: "/packages/api" # comment
    ignore:
      - dependency-name: ${name} # pinned
`)).toBe(true);
});

it.each([
  ['commented ignore', '/', '# - dependency-name: wrangler'],
  ['different workspace', '/packages/app', '- dependency-name: wrangler'],
  ['directory prefix only', '/packages/api-other', '- dependency-name: wrangler'],
  ['restricted updates', '/', "- dependency-name: wrangler\n        update-types: ['version-update:semver-major']"],
  ['restricted versions', '/', "- dependency-name: wrangler\n        versions: ['4.x']"],
])('rejects %s', (_name, directory, ignore) => {
  expect(ignoresApiWrangler(`updates:
  - package-ecosystem: npm
    directory: ${directory}
    ignore:
      ${ignore}
  - package-ecosystem: github-actions
    directory: /
    ignore:
      - dependency-name: wrangler
`)).toBe(false);
});
