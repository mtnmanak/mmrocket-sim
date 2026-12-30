// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, it, vi } from 'vitest';
import { checkBundleAtTwoSites } from './sharedFlight.testSupport.js';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

// Each test file owns its kernel. Staged and dual-deploy examples can run alongside the starter.
it.each(['dual-deploy', 'two-stage'])(
  'writes byte-identical members for two different sites with %s', kind =>
    checkBundleAtTwoSites(kind, readFileSync('src/data/examples/' + kind + '.ork')), 15000);
