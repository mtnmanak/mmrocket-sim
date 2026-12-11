import { expect } from 'vitest';
import type data from '../src/data/nozzles.json';

// Review new input fields explicitly, including private fields excluded from both public outputs.
const rowFields = new Set([
  'motorId', 'manufacturer', 'designation', 'catalogDesignation', 'commonName', 'caseFamily', 'docFamily',
  'casingDiameterMm', 'nozzlePartNo', 'exitDiameterM', 'exitDiameterIn', 'throatDiameterM', 'throatDiameterIn',
  'exitSource', 'exitConfidence', 'confidenceNote', 'throatVariants', 'exitAmbiguous', 'exitPickedBy',
  'alternatives', 'medusa', 'customExitNote', 'provenance',
]);
const alternativeFields = new Set(['nozzlePartNo', 'exitDiameterM', 'exitDiameterIn', 'throatDiameterM', 'lomDescription', 'assemblyDrawing', 'medusa']);
const medusaFields = new Set(['openOuterThroats', 'outerCountAssumed', 'centerExitIn', 'outerExitIn', 'centerThroatIn', 'outerThroatIn']);
const unreviewedFields = (rows: readonly object[], reviewed: Set<string>) =>
  [...new Set(rows.flatMap(Object.keys))].filter(field => !reviewed.has(field));

export function expectReviewedNozzleFields(rows: readonly (typeof data.motors)[number][]) {
  expect({
    motors: unreviewedFields(rows, rowFields),
    alternatives: unreviewedFields(rows.flatMap(row => row.alternatives ?? []), alternativeFields),
    medusa: unreviewedFields(rows.flatMap(row => [row.medusa, ...(row.alternatives ?? []).map(alternative => (alternative as { medusa?: object }).medusa)].filter((m): m is NonNullable<typeof m> => !!m)), medusaFields),
  }).toEqual({ motors: [], alternatives: [], medusa: [] });
}
