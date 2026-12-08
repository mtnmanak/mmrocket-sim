import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { deployWranglerProject } from '../../../scripts/stage-deploy-wrangler.mjs';

const read = name => JSON.parse(readFileSync(new URL(`../../../${name}`, import.meta.url), 'utf8'));
const lock = read('package-lock.json');
const { overrides } = read('package.json');
const version = read('packages/api/package.json').devDependencies.wrangler;
const pin = `wrangler@${version}`;

it('projects the reviewed Wrangler tree and only its root overrides into a standalone npm ci project', () => {
  const { manifest, lockfile } = deployWranglerProject(lock, { ...overrides, unrelated: { eslint: '$eslint' } }, pin);
  expect(manifest).toEqual({ name: 'deploy-wrangler', private: true, devDependencies: { wrangler: version }, overrides: { undici: overrides.undici } });
  expect(lockfile.packages[''].devDependencies).toEqual(manifest.devDependencies);
  expect(lockfile.packages['node_modules/undici'].version).toBe(overrides.undici);
  expect(lockfile.packages['node_modules/sharp']).toBe(lock.packages['node_modules/sharp']);
  expect(lockfile.packages['node_modules/@img/sharp-linux-x64']).toBe(lock.packages['node_modules/@img/sharp-linux-x64']);
  expect(lockfile.packages['node_modules/vitest']).toBeUndefined();
  for (const [path, entry] of Object.entries(lockfile.packages)) {
    if (path) expect(entry).toBe(lock.packages[path]);
  }
});

it.each(['@cloudflare/workerd-linux-64', '@esbuild/linux-x64'])('preserves the locked Linux native package %s', name => {
  const { lockfile } = deployWranglerProject(lock, overrides, pin);
  expect(lockfile.packages[`node_modules/${name}`]).toBeDefined();
  expect(lockfile.packages[`node_modules/${name}`]).toBe(lock.packages[`node_modules/${name}`]);
});

it('fails before installation if a pin or transitive lock entry is missing', () => {
  expect(() => deployWranglerProject(lock, overrides, 'wrangler@latest')).toThrow(/exact Wrangler version/);
  const incomplete = { ...lock, packages: { ...lock.packages } };
  delete incomplete.packages['node_modules/undici'];
  expect(() => deployWranglerProject(incomplete, overrides, pin)).toThrow(/No locked undici dependency/);
});

it('refuses a transitive lock entry without integrity before installation', () => {
  const incomplete = structuredClone(lock);
  delete incomplete.packages['node_modules/undici'].integrity;
  expect(() => deployWranglerProject(incomplete, overrides, pin)).toThrow('No locked registry package at node_modules/undici');
});
