/**
 * Type surface of catalogue-publish.mjs for the app's tests: only what
 * the catalogue reader tests import to exercise the publisher's output.
 * tsconfig has no allowJs, so the .mjs needs this beside
 * it. The script uses node: modules and is never imported by app code.
 */
import type { ManifestSnapshot } from '../src/services/catalogueClient.js';

export function validatePreviousManifest(manifest: unknown): void;

export function joinCatalogueNozzles(motorsBytes: Uint8Array, nozzles: {
  generated: string;
  catalogueGenerated: string;
  source: string;
  rule: string;
  motors: readonly ({ motorId?: string } & Record<string, unknown>)[];
}, curvesBytes?: Uint8Array): { motorsBytes: Uint8Array; unusedNozzleRows: number; nozzleDiameterConflicts: string[]; nozzleCaseConflicts: string[] };

export function planPublication(input: {
  motorsBytes: Uint8Array;
  curvesBytes: Uint8Array;
  commit: string;
  sourceRunId: string;
  fetchedAt: string;
}): { snapshotId: string; entry: ManifestSnapshot; uploads: { bytes: Uint8Array }[] };
