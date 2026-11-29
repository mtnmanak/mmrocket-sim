// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';
import { OrkRocket, resetEngine } from '@online-openrocket/engine';
import { parseDesignFile } from '../services/designFile.js';
import { engineTree, referenceRadius } from './treeModel.js';
import { MOTOR_DB } from '../services/motorDb.js';
import { loadBundledPresets } from '../services/presets.js';
import { referenceDir } from '../../../../scripts/reference-docs.mjs';

// Uses the machine profile's relocated static-reference corpus (docs/README.md).
const corpus = referenceDir('User files');

it.skipIf(!corpus)('J7-K3(b) counts app/kernel MAXIMUM radius differences in the tester corpus', async () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.(ork|rkt|cdx1)$/i.test(e.name) ? [join(dir, e.name)] : []);
  let built = 0;
  const presets = await loadBundledPresets();
  const mismatches: { file: string; appRadiusM: number; kernelRadiusM: number }[] = [];
  const refused: { file: string; error: string }[] = [];
  for (const file of files(corpus!).sort()) {
    try {
      const bytes = readFileSync(file);
      const { tree } = await parseDesignFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), file,
        { presets, catalogue: MOTOR_DB });
      const appRadiusM = referenceRadius(tree);
      const kernelRadiusM = OrkRocket.buildTree(engineTree(tree)).staticInfo().refDiameter / 2;
      built++;
      if (appRadiusM !== kernelRadiusM) mismatches.push({ file: relative(corpus!, file), appRadiusM, kernelRadiusM });
    } catch (e) {
      refused.push({ file: relative(corpus!, file), error: String(e) });
    } finally {
      resetEngine();
    }
  }
  // Mismatches are measured findings, not a tolerance to widen or a hidden skip.
  console.log('J7-K3(b)', JSON.stringify({ files: built + refused.length, built, mismatchCount: mismatches.length, mismatches, refused }));
  expect(built).toBeGreaterThan(0);
  expect(mismatches).toEqual([]);
}, 120_000);
