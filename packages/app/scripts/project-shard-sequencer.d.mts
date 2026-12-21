// Types for the sequencer imported by vite.config.ts (tsc reads no .mjs).
import { BaseSequencer } from 'vitest/node';

export class ProjectShardSequencer extends BaseSequencer {
  /** Seconds of CI file time for one spec (shard-weights.mjs, else DEFAULT_WEIGHT). */
  weightOf(project: string, specPath: string): number;
}
