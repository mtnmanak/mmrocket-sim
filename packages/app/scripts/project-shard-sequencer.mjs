import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { BaseSequencer } from 'vitest/node';
import { DEFAULT_WEIGHT, SHARD_WEIGHTS } from './shard-weights.mjs';

const slash = (path) => path.replace(/\\/g, '/');
const byHash = (a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0);

/**
 * Vitest 5.0.5 BaseSequencer hashes only the path (dist/chunks/index.1TqnEahn.js:
 * 7768-7779). Project globs push specs in completion order (dist/chunks/
 * cli-api.De07GUeT.js:10329-10337), so equal-path app/jsxml specs can swap at a
 * shard boundary on separate runners. Include the project to make that split
 * independent of glob completion order; inherit Vitest's sort unchanged.
 *
 * WEIGHTED SINCE 2026-12-21 (CI-SHARD-1). Contiguous slices of the hash order
 * put batchSweep, App.save and App.simulate (hashes 2371..., 005d..., 0c1c...) in
 * one shard at every count up to 6; that shard reached its 15-minute limit and
 * cancelled v0.250's API deploy (run 50739802585). Now every spec gets a weight
 * (CI seconds from shard-weights.mjs, else DEFAULT_WEIGHT) and the specs are
 * dealt, heaviest first and then by hash, each to the least-loaded shard
 * (lowest index on a tie). The deal order depends only on (weight, hash), never
 * on input order, so every runner computes the same assignment from the same
 * file list, and each spec lands in exactly one shard.
 */
export class ProjectShardSequencer extends BaseSequencer {
  /** Seconds of CI file time for one spec; overridden in the sequencer's tests. */
  weightOf(project, specPath) {
    return SHARD_WEIGHTS[`${project}:${specPath}`] ?? DEFAULT_WEIGHT;
  }

  async shard(files) {
    const { root, shard: { index, count } } = this.ctx.config;
    const keyed = Array.from(files, (spec) => {
      // Slashed AFTER resolve, so a Windows run keys '/src/x.test.ts' exactly
      // as Linux CI does (node:path turns '/' back into '\' there; vitest's
      // own pathe does not). Gemini review, round 2.
      const specPath = slash(resolve(root, spec.moduleId)).slice(slash(root).length);
      return {
        spec,
        hash: createHash('sha1').update(`${spec.project.name}\u0000${specPath}`).digest('hex'),
        weight: this.weightOf(spec.project.name, specPath),
      };
    });
    const loads = new Array(count).fill(0);
    const mine = [];
    for (const item of keyed.sort((a, b) => b.weight - a.weight || byHash(a, b))) {
      let least = 0;
      for (let i = 1; i < count; i++) if (loads[i] < loads[least]) least = i;
      loads[least] += item.weight;
      if (least === index - 1) mine.push(item);
    }
    return mine.sort(byHash).map(({ spec }) => spec);
  }
}
