// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import { referenceDir } from '../../../../scripts/reference-docs.mjs';
import { openHeadlessDesign, planHeadlessImport } from './simulateFile.js';
import { num } from '../tree/nodeNum.js';

const corpus = referenceDir('User files');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? files(path) : /\.(ork|rkt|cdx1)$/i.test(entry.name) ? [path] : [];
}).sort();

// An optional, sequential input census, not a flight or a timing benchmark.
// Run on both revisions and compare the digest; never pin local tester data.
it.skipIf(!corpus)('UI lane measures whether the tester files reach the changed numeric boundaries', async () => {
  const digest = createHash('sha256');
  const result = { files: 0, parsed: 0, unreadable: [] as string[], lowButtons: 0,
    oversizedFins: 0, maxFinPoints: 0, maxMotorMassKg: 0, numericDigest: '' };
  const walk = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      if (node.type === 'railbutton' && num(node, 'totalHeight', 0.0097) < 0.004) result.lowButtons++;
      if (node.type === 'freeformfinset' && Array.isArray(node['points'])) {
        result.maxFinPoints = Math.max(result.maxFinPoints, node['points'].length);
        if (node['points'].length > 5000) result.oversizedFins++;
      }
      walk(node.children ?? []);
    }
  };
  for (const file of files(corpus!)) {
    result.files++;
    try {
      const imported = await openHeadlessDesign(new Uint8Array(readFileSync(file)), basename(file));
      const { snapshot } = await planHeadlessImport(imported);
      walk(snapshot.tree.components);
      for (const motor of Object.values(snapshot.mountMotors ?? {})) {
        result.maxMotorMassKg = Math.max(result.maxMotorMassKg, ...motor.spec.masses);
      }
      // Names and prose are display-only. Keep every numeric and enum input.
      digest.update(JSON.stringify(snapshot, (key, value: unknown) =>
        ['name', 'notes', 'comment', 'label'].includes(key) ? undefined : value));
      result.parsed++;
    } catch (e) { result.unreadable.push(`${basename(file)}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  result.numericDigest = digest.digest('hex');
  console.log('UI corpus inputs:', JSON.stringify(result));
  expect(result.parsed).toBeGreaterThan(0);
}, 120_000);
