import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';

const WRANGLER = 'node_modules/wrangler';
const parentPackage = path => path.slice(0, Math.max(0, path.lastIndexOf('/node_modules/')));

// Keep each reachable package at its existing lockfile location, including
// platform binaries. Only npm ci may install this standalone project.
export function deployWranglerProject(lock, overrides, pin) {
  const version = /^wrangler@(\d+\.\d+\.\d+)$/.exec(pin)?.[1];
  if (!version || lock.packages?.[WRANGLER]?.version !== version) {
    throw new Error('Deploy requires the exact Wrangler version in the repository lockfile');
  }
  const root = { name: 'deploy-wrangler', devDependencies: { wrangler: version } };
  const packages = { '': root };

  function visit(path) {
    if (Object.hasOwn(packages, path)) return;
    const pkg = lock.packages[path];
    if (!pkg?.resolved || !pkg.integrity || pkg.link) {
      throw new Error(`No locked registry package at ${path}`);
    }
    packages[path] = pkg;

    function dependency(name, scope) {
      for (;;) {
        const candidate = scope ? `${scope}/node_modules/${name}` : `node_modules/${name}`;
        if (Object.hasOwn(lock.packages, candidate)) return visit(candidate);
        if (!scope) break;
        scope = parentPackage(scope);
      }
      throw new Error(`No locked ${name} dependency for ${path}`);
    }

    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) dependency(name, path);
    // An optional peer is not part of the tool: the repository may lock it for its own tests (vitest), and the job
    // that holds the Cloudflare credential must not install it.
    for (const name of Object.keys(pkg.peerDependencies ?? {})) {
      if (!pkg.peerDependenciesMeta?.[name]?.optional) dependency(name, parentPackage(path));
    }
  }

  visit(WRANGLER);
  const names = new Set(Object.keys(packages).filter(Boolean).map(path => path.split(/(?:^|\/)node_modules\//).at(-1)));
  const projectedOverrides = Object.fromEntries(Object.entries(overrides ?? {}).filter(([selector]) => {
    const versionAt = selector.indexOf('@', 1); // Ignore the leading @ of a scoped package.
    return names.has(versionAt < 0 ? selector : selector.slice(0, versionAt));
  }));
  return {
    manifest: { ...root, private: true, overrides: projectedOverrides },
    lockfile: { name: root.name, lockfileVersion: lock.lockfileVersion, requires: true, packages },
  };
}

if (isMain(import.meta.url)) {
  const [destination, pin] = process.argv.slice(2);
  if (!destination || !pin) throw new Error('Usage: stage-deploy-wrangler.mjs <destination> wrangler@<version>');
  const read = name => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));
  const { manifest, lockfile } = deployWranglerProject(read('package-lock.json'), read('package.json').overrides, pin);
  mkdirSync(destination);
  writeFileSync(join(destination, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(join(destination, 'package-lock.json'), JSON.stringify(lockfile, null, 2) + '\n');
}
