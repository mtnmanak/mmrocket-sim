import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { BaseSequencer } from 'vitest/node';
import { expect, it } from 'vitest';
import { ProjectShardSequencer } from './project-shard-sequencer.mjs';
import { DEFAULT_WEIGHT, SHARD_WEIGHTS } from './shard-weights.mjs';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = resolve('shard-fixture');
const spec = (name, file) => ({ project: { name }, moduleId: resolve(root, file) });
const app = Array.from({ length: 9 }, (_, i) => spec('app', `file-${i}.test.ts`));
const jsxml = app.map((s) => spec('jsxml', s.moduleId));
const files = [...app, spec('app', 'app-only.test.ts'), ...jsxml];
const orders = [files, [...jsxml, ...app, files[9]],
  files.filter((_, i) => i % 2 === 1).reverse().concat(files.filter((_, i) => i % 2 === 0))];
const identity = (s) => `${s.project.name}\u0000${s.moduleId}`;

async function assertPartitions(Sequencer) {
  for (let count = 2; count <= 5; count++) {
    const selections = await Promise.all(orders.map(async (order) => {
      const shards = [];
      for (let index = 1; index <= count; index++) {
        const ctx = { config: { root, shard: { index, count } } };
        shards.push((await new Sequencer(ctx).shard(order)).map(identity).sort());
      }
      // Array equality, rather than Set equality, also detects repeated specs.
      expect(shards.flat().sort()).toEqual(files.map(identity).sort());
      return shards;
    }));
    for (const selection of selections.slice(1)) expect(selection).toEqual(selections[0]);
  }
}

it('partitions every project/file exactly once for 2..5 shards regardless of glob order', async () => {
  await assertPartitions(ProjectShardSequencer);
  expect(ProjectShardSequencer.prototype.sort).toBe(BaseSequencer.prototype.sort);
});

it('deals by (weight, sha1(project NUL root-relative path)) to the least-loaded shard, so every runner agrees', async () => {
  // An independent reference computed here: anything per-process in the key
  // (a seed, a pid, a time) or a different path form changes the split and
  // fails this, though the one-process order test above cannot see it.
  const relative = (s) => s.moduleId.slice(root.length).replace(/\\/g, '/');
  const key = (s) => createHash('sha1').update(`${s.project.name}\u0000${relative(s)}`).digest('hex');
  // Fixture weights: two heavy app files and one heavy jsxml copy.
  const heavy = { 'app:/file-2.test.ts': 40, 'app:/file-5.test.ts': 25, 'jsxml:/file-2.test.ts': 30 };
  const weight = (s) => heavy[`${s.project.name}:${relative(s)}`] ?? DEFAULT_WEIGHT;
  class Weighted extends ProjectShardSequencer {
    weightOf(project, specPath) { return heavy[`${project}:${specPath}`] ?? DEFAULT_WEIGHT; }
  }
  const reference = (count) => {
    const loads = new Array(count).fill(0);
    const out = Array.from({ length: count }, () => []);
    const order = [...files].sort((a, b) => weight(b) - weight(a) || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    for (const s of order) {
      const least = loads.indexOf(Math.min(...loads));
      loads[least] += weight(s);
      out[least].push(s);
    }
    return out.map((shard) => shard.sort((a, b) => (key(a) < key(b) ? -1 : 1)).map(identity));
  };
  const assertReference = async (Sequencer) => {
    for (let count = 2; count <= 5; count++) {
      const expected = reference(count);
      for (let index = 1; index <= count; index++) {
        const ctx = { config: { root, shard: { index, count } } };
        expect((await new Sequencer(ctx).shard(files)).map(identity)).toEqual(expected[index - 1]);
      }
    }
  };
  await assertReference(Weighted);
  // The three heavy specs never share a shard while there are three or more.
  for (let count = 3; count <= 5; count++) {
    for (const shard of reference(count)) {
      expect(shard.filter((id) => /^(app\u0000.*file-[25]|jsxml\u0000.*file-2)\.test\.ts$/.test(id)).length).toBeLessThanOrEqual(1);
    }
  }
  // Mutation: a per-process salt in the key (here the pid, folded into the
  // project name the subclass hashes) changes the split.
  class SaltedKey extends Weighted {
    async shard(input) {
      const byKey = new Map(input.map((s) => [`${s.project.name}${process.pid}\u0000${s.moduleId}`, s]));
      const salted = input.map((s) => ({ ...s, project: { name: `${s.project.name}${process.pid}` } }));
      return (await super.shard(salted)).map((s) => byKey.get(`${s.project.name}\u0000${s.moduleId}`));
    }
  }
  await expect(assertReference(SaltedKey)).rejects.toThrow();
  // Mutation: contiguous hash slices (the pre-CI-SHARD-1 split) ignore weight.
  class Contiguous extends Weighted {
    async shard(input) {
      const { index, count } = this.ctx.config.shard;
      const [start, end] = this.calculateShardRange(input.length, index, count);
      const sorted = [...input].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
      return sorted.slice(start, end);
    }
  }
  await expect(assertReference(Contiguous)).rejects.toThrow();
});

it('weighs only files that exist, under a project the app config defines', () => {
  const appRoot = fileURLToPath(new URL('..', import.meta.url));
  const keys = Object.keys(SHARD_WEIGHTS);
  expect(keys.length).toBeGreaterThan(0);
  expect(DEFAULT_WEIGHT).toBeGreaterThan(0);
  for (const k of keys) {
    const m = /^(app|jsxml):\/(src|scripts)\/(.+)$/.exec(k);
    expect(m, k).not.toBeNull();
    expect(existsSync(appRoot + k.slice(k.indexOf('/') + 1)), k).toBe(true);
    expect(Number.isInteger(SHARD_WEIGHTS[k]) && SHARD_WEIGHTS[k] > 0, k).toBe(true);
  }
});

it('puts the four heaviest weighed files in four different shards of four', async () => {
  const top = Object.entries(SHARD_WEIGHTS).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k);
  const specs = [
    ...top.map((k) => spec(k.slice(0, k.indexOf(':')), k.slice(k.indexOf('/') + 1))),
    ...Array.from({ length: 40 }, (_, i) => spec('app', `light-${i}.test.ts`)),
  ];
  const real = class extends ProjectShardSequencer {
    weightOf(project, specPath) { return SHARD_WEIGHTS[`${project}:${specPath}`] ?? DEFAULT_WEIGHT; }
  };
  const shardOf = new Map();
  for (let index = 1; index <= 4; index++) {
    for (const s of await new real({ config: { root, shard: { index, count: 4 } } }).shard(specs)) shardOf.set(identity(s), index);
  }
  expect(shardOf.size).toBe(specs.length);
  expect(new Set(specs.slice(0, 4).map((s) => shardOf.get(identity(s)))).size).toBe(4);
});

it('rejects the installed base sequencer at a split pair boundary', async () => {
  await expect(assertPartitions(BaseSequencer)).rejects.toThrow();
});

it('rejects a copy of the subclass with the project removed from its hash', async () => {
  class PathOnlyMutation extends ProjectShardSequencer {
    async shard(input) {
      const { root, shard: { index, count } } = this.ctx.config;
      const [start, end] = this.calculateShardRange(input.length, index, count);
      const slash = (path) => path.replace(/\\/g, '/');
      return Array.from(input, (spec) => {
        const specPath = resolve(slash(root), slash(spec.moduleId)).slice(root.length);
        return { spec, hash: createHash('sha1').update(specPath).digest('hex') };
      }).sort((a, b) => a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0)
        .slice(start, end).map(({ spec }) => spec);
    }
  }
  await expect(assertPartitions(PathOnlyMutation)).rejects.toThrow();
});
