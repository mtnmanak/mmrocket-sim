import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { bundleLicences } from './bundle-licences.mjs';
import { DELIBERATELY_UNCACHED } from './precache-coverage.mjs';

it('Dec21:S5b-1 and Dec21:S5b-2 emit the GPL and the notices for rendered modules', () => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-licences-'));
  try {
    const dir = join(root, 'node_modules', '@example', 'rendered');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@example/rendered', version: '1.0.0', license: 'MIT' }));
    const filename = join(dir, 'LICENCE.txt');
    writeFileSync(filename, 'Fixture permission text\n');
    const chunk = { type: 'chunk', modules: {
      [join(dir, 'index.js')]: { renderedLength: 42 },
      [join(root, 'node_modules', 'unused', 'index.js')]: { renderedLength: 0 },
      [fileURLToPath(import.meta.url)]: { renderedLength: 1 },
      '/@vite-plugin-pwa/virtual:pwa-register': { renderedLength: 1 },
      '\0@oxc-project+runtime@9.8.7/helpers/x.js': { renderedLength: 1 },
    } };
    const files = new Map();
    const { plugin, workerPlugin } = bundleLicences();
    const workerDir = join(root, 'node_modules', '@example', 'worker-only');
    mkdirSync(workerDir, { recursive: true });
    writeFileSync(join(workerDir, 'package.json'), JSON.stringify({ name: '@example/worker-only', version: '1.0.0', license: 'MIT' }));
    writeFileSync(join(workerDir, 'LICENSE'), 'Worker permission text\n');
    const worker = { type: 'chunk', modules: { [join(workerDir, 'worker.js')]: { renderedLength: 1 } } };
    workerPlugin().generateBundle({}, { 'worker.js': worker });
    const generate = () => plugin.generateBundle.handler.call(
      { emitFile: file => files.set(file.fileName, file.source), warn() {} }, {}, { chunk, 'worker.js': { type: 'asset' } });
    generate();
    expect(files.get('LICENSE.txt')).toEqual(readFileSync(new URL('../../../LICENSE', import.meta.url)));
    const notices = files.get('THIRD-PARTY-NOTICES.txt');
    expect(notices).toMatch(/^OpenRocket 24\.12/);
    expect(notices).toContain('@example/rendered 1.0.0 — MIT\n\nFixture permission text');
    expect(notices).toContain('@example/worker-only 1.0.0 — MIT\n\nWorker permission text');
    expect(notices).toContain('vite-plugin-pwa ');
    expect(notices).toContain('@oxc-project/runtime 9.8.7 — MIT\n\nSources: https://github.com/oxc-project/oxc/tree/crates_v9.8.7/npm/runtime');
    expect(notices).toContain('@trickfilm400/rollup-plugin-off-main-thread ');
    const gradle = readFileSync(new URL('../../../engine-java/build.gradle', import.meta.url), 'utf8');
    const teaVM = gradle.match(/id 'org\.teavm' version '([^']+)'/)[1];
    const slf4j = gradle.match(/implementation 'org\.slf4j:slf4j-api:([^']+)'/)[1];
    expect(notices).toContain(`TeaVM ${teaVM} (`);
    expect(notices).toContain(`SLF4J API ${slf4j} —`);
    for (const name of files.keys()) expect(DELIBERATELY_UNCACHED.some(pattern => pattern.test(name))).toBe(true);
    rmSync(filename);
    expect(generate).toThrow('Missing licence text for bundled package @example/rendered 1.0.0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(['\0virtual:unknown-runtime', '/@unknown/virtual:runtime'])(
  'Dec21:S5b-2 refuses an unclassified rendered module %j', id => {
    const { plugin } = bundleLicences();
    const chunk = { type: 'chunk', modules: { [id]: { renderedLength: 1 } } };
    expect(() => plugin.generateBundle.handler.call({ emitFile() {}, warn() {} }, {}, { chunk }))
      .toThrow(`Unclassified rendered module ID: ${JSON.stringify(id)}`);
  },
);

it('Dec21:S5b-2 takes a source file outside the repository only under the root of the build', () => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-licences-root-'));
  try {
    const main = join(root, 'main.js');
    writeFileSync(main, 'export {};\n');
    const { plugin } = bundleLicences();
    const generate = () => plugin.generateBundle.handler.call({ emitFile() {}, warn() {} }, {},
      { chunk: { type: 'chunk', modules: { [main]: { renderedLength: 1 } } } });
    expect(generate).toThrow('Unclassified rendered module ID');
    plugin.configResolved({ root });
    expect(generate).not.toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
