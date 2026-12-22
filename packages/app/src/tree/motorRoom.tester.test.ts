// @vitest-environment happy-dom
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { referenceDir } from '../../../../scripts/reference-docs.mjs';
import { expect, it } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import { planImport, resolveImportMotors } from '../services/importApply.js';
import { DEFAULT_CONDITIONS } from '../services/launchConditions.js';
import { motorFitWarnings } from '../services/motorFitWarnings.js';
import { importOrk } from '../services/orkFile.js';
import { estimateMotorRoom, measureMotorRoom } from './motorRoom.js';
import { absoluteStations } from './position.js';
import { findNode, motorMounts } from './treeModel.js';

/**
 * Motor room on real tester designs whose boat tail or base cone the mount tube passes through (audit E7, S4a-g1).
 * The files are local-only (docs/ is not in the repository), so these run where the corpus exists and skip
 * elsewhere; the synthetic boat-tail cases in motorRoom.test.ts cover the same rule everywhere.
 * CT's mount extends 50.8 mm past its host tube: the open flare it passes through is not a wall.
 */
const CORPUS = referenceDir('User files');

it('Dec21:S4a-g1 counts the nose shoulder in the bundled minimum-diameter example', () => {
  const { tree } = importOrk(readFileSync('src/data/examples/minimum-diameter.ork'));
  const [mount] = motorMounts(tree);
  expect(estimateMotorRoom(tree, mount!.id!)?.lengthM).toBeCloseTo(0.2921, 9);
});

const mountIn = (nodes: ComponentNode[]): string | undefined => {
  for (const n of nodes) {
    if (n['motorMount'] === true && typeof n.id === 'string') return n.id;
    const inner = mountIn((n.children ?? []) as ComponentNode[]);
    if (inner) return inner;
  }
  return undefined;
};

for (const { file, expected } of [
  { file: 'Buckeye Files/pringles 2 - baseconehack.ork', expected: 0.26035 },
  { file: 'CT-Concep98-External-Fincan.ork', expected: 1.222045 },
]) {
  it.skipIf(!CORPUS || !existsSync(join(CORPUS, file)))(`estimates motor room for the tester file ${file}`, () => {
    const bytes = readFileSync(join(CORPUS!, file));
    const tree = importOrk(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).tree;
    const mountId = mountIn(tree.components)!;
    const mount = findNode(tree, mountId)!;
    const room = estimateMotorRoom(tree, mountId);
    if (file === 'CT-Concep98-External-Fincan.ork') {
      const stations = absoluteStations(tree), span = stations.get(mountId)!;
      const host = stations.get(span.parent!.id!)!;
      expect(span.start).toBeCloseTo(1.655445, 9);
      expect(span.end).toBeCloseTo(2.569845, 9);
      expect(host.end).toBeCloseTo(2.519045, 9);
      expect(room!.lengthM).toBeGreaterThan(mount['length'] as number);
    }
    expect(room?.lengthM).toBeCloseTo(expected, 9);
  });
}

for (const { file, expected } of [
  { file: 'LEM-1.ork', expected: 0.11938 },
  { file: 'LEM-1-2026.ork', expected: 0.111506 },
]) {
  const path = join(CORPUS ?? '', 'atestani files', file);
  it.skipIf(!CORPUS || !existsSync(path))(`ignores the aft bulkhead flush with the motor mount in ${file}`, () => {
    const tree = importOrk(readFileSync(path)).tree;
    const mountId = mountIn(tree.components)!;
    const stations = absoluteStations(tree);
    const mountAft = stations.get(mountId)!.end;
    expect([...stations.values()].some(({ node, end }) => node.type === 'bulkhead' && Math.abs(end - mountAft) <= 1e-9)).toBe(true);
    expect(estimateMotorRoom(tree, mountId)?.lengthM).toBeCloseTo(expected, 6);
  });
}

const lemM2b = join(CORPUS ?? '', 'atestani files', 'LEM-M2B-2026-12-20.ork');
it.skipIf(!CORPUS || !existsSync(lemM2b))('measures LEM-M2B from the seated face to the forward bulkhead', async () => {
  const imported = importOrk(readFileSync(lemM2b));
  const mountId = mountIn(imported.tree.components)!;
  for (const diameter of [undefined, 0.038]) {
    expect.soft(measureMotorRoom(imported.tree, mountId, diameter)).toMatchObject({
      lengthM: expect.closeTo(0.695325, 6), limitedBy: 'Bulkhead',
    });
  }

  const plan = planImport(imported, await resolveImportMotors(imported), {
    launch: DEFAULT_CONDITIONS, text: { mass: String, length: String },
  });
  const { tree, mountMotors, savedConfigs } = plan.snapshot;
  expect(mountMotors[mountId]?.label).toContain('J1026CT');
  expect.soft(plan.note.text).not.toContain('exceeds estimated room');
  expect.soft(motorFitWarnings(tree, Object.entries(mountMotors))).toEqual([]);
  expect(savedConfigs.map(cfg => cfg.id)).toEqual(imported.configs.map(cfg => cfg.id));
  for (const [i, cfg] of savedConfigs.entries()) {
    expect(Object.keys(cfg.motors)).toEqual(Object.keys(imported.configs[i]!.motors));
    expect.soft(motorFitWarnings(tree, Object.entries(cfg.motors)), cfg.name ?? cfg.id).toEqual([]);
  }
});
