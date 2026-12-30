import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

const rootLicence = new URL('../../../LICENSE', import.meta.url);
const repoRoot = realpathSync(new URL('../../../', import.meta.url));
const requireFromApp = createRequire(new URL('../package.json', import.meta.url));
const sourceLicences = new Map([
  // This npm tarball omits the repository's licence. Only this version is covered.
  ['@react-three/fiber 8.18.0', new URL('./licences/react-three-fiber-8.18.0.txt', import.meta.url)],
]);
const virtualRuntime = new Map([
  ['vite', 'vite'],
  ['rolldown', 'rolldown'],
]);
const oxcPrefix = '@oxc-project+runtime@';

function packageDirectory(id) {
  return id.replace(/^\0/, '').replaceAll('\\', '/').split('?')[0]
    .match(/^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
}

/** A source file of the project: under the repository, or under the root of this build (a test builds a small project elsewhere). */
function isSourceFile(id, roots) {
  const [path] = id.split('?');
  if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isFile()) return false;
  const real = realpathSync(path);
  return roots.some(root => {
    const rel = relative(root, real);
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
  });
}

function packageNotice(dir) {
  const metadata = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const files = readdirSync(dir).sort();
  const licenceFiles = files.filter(file => /^(licen[cs]e|copying)(?:[.-]|$)/i.test(file));
  const name = `${metadata.name} ${metadata.version}`;
  const fallback = sourceLicences.get(name);
  if (!licenceFiles.length && !fallback) throw new Error(`Missing licence text for bundled package ${name}`);
  const texts = [...licenceFiles.map(file => join(dir, file)),
    ...(!licenceFiles.length && fallback ? [fallback] : []),
    ...files.filter(file => /^(notice|third-party-licen[cs]e)(?:[.-]|$)/i.test(file)).map(file => join(dir, file)),
  ].map(file => readFileSync(file, 'utf8').trimEnd());
  if (texts.some(text => !text)) throw new Error(`Empty licence or notice for bundled package ${name}`);
  const spdx = metadata.license ?? metadata.licenses?.map(value => value.type).join(' OR ') ?? 'See licence text';
  return `${name} — ${spdx}\n\n${texts.join('\n\n')}`;
}

function* renderedIds(bundle) {
  for (const chunk of Object.values(bundle)) {
    if (chunk.type !== 'chunk') continue;
    for (const [id, module] of Object.entries(chunk.modules)) {
      if (module.renderedLength) yield id;
    }
  }
}

export function bundleLicences() {
  const workers = new Map();
  const roots = [repoRoot];
  const workerPlugin = () => ({
    name: 'worker-licence-modules',
    generateBundle(_options, bundle) {
      const ids = [...renderedIds(bundle)];
      for (const fileName of Object.keys(bundle)) workers.set(fileName, ids);
    },
  });
  const plugin = {
    name: 'bundle-licences',
    apply: 'build',
    configResolved({ root }) { roots.push(realpathSync(root)); },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const licence = readFileSync(rootLicence);
        const packages = new Set();
        const ids = new Set([...renderedIds(bundle), ...Object.keys(bundle).flatMap(name => workers.get(name) ?? [])]);
        let oxcVersion = null;
        for (const id of ids) {
          const dir = packageDirectory(id);
          if (dir) {
            packages.add(dir);
            continue;
          }
          if (id.startsWith('/@vite-plugin-pwa/')) {
            packages.add(dirname(requireFromApp.resolve('vite-plugin-pwa/package.json')));
            continue;
          }
          if (id.startsWith('\0')) {
            const prefix = id.slice(1).split('/')[0];
            const name = virtualRuntime.get(prefix);
            if (name) {
              packages.add(dirname(requireFromApp.resolve(`${name}/package.json`)));
              continue;
            }
            if (prefix.startsWith(oxcPrefix)) {
              // Its version moves with Vite in most dependency updates; the licence text does not.
              oxcVersion = prefix.slice(oxcPrefix.length);
              continue;
            }
            if (id === '\0virtual:mmr-brand-tokens') continue;
          } else if (isSourceFile(id, roots)) {
            continue;
          }
          const message = `Unclassified rendered module ID: ${JSON.stringify(id)}`;
          this.warn(message);
          throw new Error(message);
        }
        // generateSW's separate Rollup build links the Workbox runtimes and loader.
        const requireFromPwa = createRequire(requireFromApp.resolve('vite-plugin-pwa/package.json'));
        const requireFromWorkbox = createRequire(requireFromPwa.resolve('workbox-build/package.json'));
        for (const name of ['workbox-core', 'workbox-precaching', 'workbox-routing', 'workbox-strategies',
          '@trickfilm400/rollup-plugin-off-main-thread']) {
          packages.add(dirname(requireFromWorkbox.resolve(`${name}/package.json`)));
        }

        const apache = readFileSync(new URL('./licences/Apache-2.0.txt', import.meta.url), 'utf8').trimEnd();
        const slf4j = readFileSync(new URL('./licences/SLF4J.txt', import.meta.url), 'utf8').trimEnd();
        const openRocketNotice = readFileSync(new URL('./licences/OpenRocket-24.12.txt', import.meta.url), 'utf8').trimEnd();
        const thirdParty = [];
        const missing = [];
        for (const dir of packages) {
          try { thirdParty.push(packageNotice(dir)); }
          catch (error) { missing.push(error.message); }
        }
        if (missing.length) {
          const message = missing.sort().join('\n');
          // A later closeBundle guard can also fail once bundling has stopped.
          this.warn(message);
          throw new Error(message);
        }
        if (oxcVersion) {
          const grants = readFileSync(new URL('./licences/oxc-runtime.txt', import.meta.url), 'utf8').trimEnd();
          thirdParty.push(`@oxc-project/runtime ${oxcVersion} — MIT\n\n`
            + `Sources: https://github.com/oxc-project/oxc/tree/crates_v${oxcVersion}/npm/runtime\n\n${grants}`);
        }
        const notices = [
          'OpenRocket 24.12 — GPL-3.0-or-later\n'
            + 'Carved and modified kernel sources: https://github.com/mtnmanak/mmrocket-sim/tree/main/engine-java\n'
            + 'Upstream: https://github.com/openrocket/openrocket/tree/release-24.12\n\n'
            + openRocketNotice + '\n\n' + licence.toString('utf8').trimEnd(),
          'TeaVM 0.15.0 (JavaScript runtime, class library and SLF4J adapter) — Apache-2.0\n'
            + 'Source: https://github.com/konsoletyper/teavm/tree/0.15.0\n'
            + 'TeaVM NOTICE credits Alexey Andreev (http://teavm.org), the Apache Software Foundation '
            + '(http://www.apache.org/) and Joda.org (http://www.joda.org/).\n\n' + apache,
          'SLF4J API 1.7.36 — MIT\nSource: https://github.com/qos-ch/slf4j/tree/v_1.7.36\n\n' + slf4j,
          ...[...new Set(thirdParty)].sort(),
        ];
        this.emitFile({ type: 'asset', fileName: 'LICENSE.txt', source: licence });
        this.emitFile({ type: 'asset', fileName: 'THIRD-PARTY-NOTICES.txt', source: notices.join('\n\n---\n\n') + '\n' });
      },
    },
  };
  return { plugin, workerPlugin };
}
