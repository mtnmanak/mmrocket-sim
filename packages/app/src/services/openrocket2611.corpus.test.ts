// @vitest-environment happy-dom
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { OrkRocket, type ComponentNode } from '@online-openrocket/engine';
import { referenceDir } from '../../../../scripts/reference-docs.mjs';
import { engineTree, normalizeTree } from '../tree/treeModel.js';
import { noteFlags } from './importNotes.js';
import { exportOrk, importOrk } from './orkFile.js';
import { parseXml, type XmlElement } from './xmlParse.js';

/**
 * The 16 example designs that ship with OpenRocket 26.11 beta 1 (file format 1.11), as a standing import test (OR2611-4).
 * They live beside the reference documents in Dropbox and are skipped where that folder is absent, as in CI.
 * `parts` counts every node below the stages; `kinds` are the flagged notes of the opening, sorted and without repeats.
 */
const folder = referenceDir('../openrocket-26.11.beta.01-examples');
const files = folder && existsSync(folder) ? readdirSync(folder).filter(name => name.endsWith('.ork')).sort() : [];
const EXPECTED: Record<string, { parts: number; stages: number; motors: number; configs: number; kinds: string[] }> = {
  '3D printable nose cone and fins.ork': { parts: 14, stages: 1, motors: 1, configs: 5, kinds: [] },
  'A simple model rocket.ork': { parts: 11, stages: 1, motors: 1, configs: 5, kinds: [] },
  'ARC payload rocket.ork': { parts: 14, stages: 2, motors: 1, configs: 1, kinds: ['I04.enum'] },
  'Airstart timing.ork': { parts: 16, stages: 1, motors: 2, configs: 5, kinds: ['I10.config-override', 'I11.plugged-motor'] },
  'Chute release.ork': { parts: 13, stages: 1, motors: 1, configs: 2, kinds: [] },
  'Clustered motors.ork': { parts: 15, stages: 1, motors: 1, configs: 5, kinds: [] },
  'Deployable payload.ork': { parts: 16, stages: 2, motors: 1, configs: 5, kinds: ['I04.enum'] },
  'Dual parachute deployment.ork': { parts: 18, stages: 1, motors: 1, configs: 6, kinds: ['I11.plugged-motor'] },
  'Parallel booster staging.ork': { parts: 16, stages: 1, motors: 1, configs: 2, kinds: ['I10.config-override'] },
  'Pods--airframes and winglets.ork': { parts: 22, stages: 1, motors: 1, configs: 5, kinds: ['I24.timestep'] },
  'Pods--powered with recovery deployment.ork': { parts: 13, stages: 1, motors: 2, configs: 1, kinds: ['I11.plugged-motor'] },
  'Simulation extensions.ork': { parts: 22, stages: 1, motors: 1, configs: 1, kinds: ['I02.not-run', 'I11.plugged-motor'] },
  'Simulation scripting.ork': { parts: 22, stages: 1, motors: 1, configs: 1, kinds: ['I02.not-run', 'I11.plugged-motor'] },
  'Three stage low power rocket.ork': { parts: 24, stages: 3, motors: 3, configs: 3, kinds: [] },
  'Tube fin rocket.ork': { parts: 7, stages: 1, motors: 1, configs: 1, kinds: [] },
  'Two stage high power rocket.ork': { parts: 47, stages: 2, motors: 2, configs: 2, kinds: ['I10.config-override'] },
};

const count = (nodes: readonly ComponentNode[]): number => nodes.reduce((n, node) => n + 1 + count(node.children ?? []), 0);

describe.skipIf(files.length === 0)('OpenRocket 26.11 example designs', () => {
  it.each(files)('%s opens whole, builds and survives a save', (file) => {
    const bytes = new Uint8Array(readFileSync(join(folder!, file)));
    const opened = importOrk(bytes);
    const notes = [...opened.notes];
    const tree = normalizeTree(opened.tree, notes);
    const below = tree.components.reduce((n, stage) => n + count(stage.children ?? []), 0);
    expect({ parts: below, stages: tree.components.length, motors: Object.keys(opened.motors).length, configs: opened.configs.length,
      kinds: [...new Set([...(opened.noteTiers ?? []), ...noteFlags(notes)].map(note => note.kind))].sort() }).toEqual(EXPECTED[file]);
    expect(opened.ignored).toEqual([]);
    expect(notes.filter(note => note.includes('unknown group'))).toEqual([]);
    // The file's own count: every element below a stage's <subcomponents>, the stages themselves not counted.
    const inLists = (el: XmlElement): number => Array.from(el.children).reduce((n, child) => n + (el.tagName === 'subcomponents' ? 1 : 0) + inLists(child), 0);
    const elements = inLists(parseXml(new TextDecoder().decode(unzipSync(bytes)['rocket.ork']).replace(/^\s*<\?xml[^?]*\?>/, ''), 'unreadable example').documentElement);
    expect(below).toBe(elements - tree.components.length);
    const rocket = OrkRocket.buildTree(engineTree(tree));
    const mass = rocket.staticInfo().massEmpty;
    rocket.release();
    expect(mass).toBeGreaterThan(0);
    const again = normalizeTree(importOrk(exportOrk({ name: opened.name, tree })).tree);
    const second = OrkRocket.buildTree(engineTree(again));
    expect(second.staticInfo().massEmpty).toBeCloseTo(mass, 6);
    second.release();
    expect(again.components.reduce((n, stage) => n + count(stage.children ?? []), 0)).toBe(below);
  });

  it('is the set that was measured', () => {
    expect(files).toEqual(Object.keys(EXPECTED).sort());
  });
});
