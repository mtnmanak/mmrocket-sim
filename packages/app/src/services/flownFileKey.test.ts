// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { autosaveToOrk } from './autosaveBackup.js';
import { flownFileKeys } from './flownFileKey.js';
import type { SessionState } from './session.js';
import { changedSinceRun, runMatchesDesign, type DesignMatchKey, type SimRun } from './simReport.js';
import { simulateFile, type SimulateFileResult } from './simulateFile.js';

/**
 * Dec26:BX26-1. A flight must go on reading "Current" after Save .ork and opening that file, whatever format the design came from, and
 * must read "Changed" again as soon as something that flies is different. Both designs are flown for real, so the keys are the app's own.
 */
const here = dirname(fileURLToPath(import.meta.url));
const flyFile = (path: string) => simulateFile(new Uint8Array(readFileSync(join(here, path))), basename(path));
const flyXml = (xml: string) => simulateFile(new TextEncoder().encode(xml), 'saved.ork');
/** The text Save .ork writes for the design that was opened. */
const savedOrk = ({ plan }: SimulateFileResult): string => autosaveToOrk({ ...plan.snapshot, unmatchedRefs: plan.unmatchedRefs,
  configLayers: 1, emptyConfigVersion: 1, cdx1StagingVersion: 1, savedAt: 1 } as unknown as SessionState).xml;
/** What the app compares a stored run with once this design is open. */
const current = (out: SimulateFileResult): DesignMatchKey => ({ ...out.provenance, autoSupersonic: out.autoSupersonic });
const replaced = (xml: string, from: RegExp, to: string): string => {
  expect(xml).toMatch(from);
  return xml.replace(from, to);
};

it.each([
  ['a RASAero file', '__fixtures__/LEM-M2B Scratch.CDX1'],
  ['a RockSim file', '__fixtures__/TubeFins2.rkt'],
])('Dec26:BX26-1 a flight of %s stays current after Save .ork and opening it, and sees every change that flies', async (_what, path) => {
  const first = await flyFile(path);
  const xml = savedOrk(first);
  const second = await flyXml(xml);
  expect(second.run.maxAltitude).toBe(first.run.maxAltitude);
  expect(first.run.positionKeys?.fileKey).toMatch(/^[0-9a-z]+-[0-9a-z]+$/);
  // The keys of the two trees differ: the file states what the first tree left open. Only the text of the file is the same.
  expect(second.run.positionKeys?.designKey).not.toBe(first.run.positionKeys?.designKey);
  expect(changedSinceRun(first.run, current(second))).toEqual([]);
  expect(runMatchesDesign(first.run, current(second))).toBe(true);
  // And back: a flight of the saved file, with the original opened again.
  expect(changedSinceRun(second.run, current(first))).toEqual([]);
  // A flight stored before v0.274 has no such key and is compared as before.
  const { fileKey: _none, ...before } = first.run.positionKeys!;
  expect(changedSinceRun({ ...first.run, positionKeys: before }, current(second))).toEqual(['the design']);

  // One changed figure of each kind, typed into the saved file.
  const edits: [string, string][] = [
    ['the recovery setting', replaced(xml, /<deployevent>\w+<\/deployevent>/, '<deployevent>never</deployevent>')],
    ['a length', replaced(xml, /<length>([\d.]+)<\/length>/, '<length>0.4321</length>')],
    ['the nozzle exit', xml.includes('<nozzleexitdiameter>')
      ? xml.replace(/(<nozzleexitdiameter>|<nozzleconfiguration configid="[^"]*">)[\d.]+/g, (_all, tag: string) => `${tag}0.0123`)
      : replaced(xml, /<stage>/, '$&<nozzleexitdiameter>0.0123</nozzleexitdiameter>')],
  ];
  for (const [what, edited] of edits) {
    const other = await flyXml(edited);
    expect.soft(changedSinceRun(first.run, current(other)), what).toContain('the design');
  }
}, 60_000);

const withPayload = (mass: number, onRead = () => {}): RocketTree => {
  const components = [{ type: 'stage', id: 's', children: [
    { type: 'nosecone', id: 'nose', length: 0.11, aftRadius: 0.025 },
    { type: 'bodytube', id: 'tube', outerRadius: 0.025, length: 0.5, motorMount: true, children: [
      { type: 'masscomponent', id: 'payload', mass },
      { type: 'freeformfinset', id: 'f', crossSection: 'rounded', points: [[0, 0], [0.025, 0.04], [0.065, 0.04], [0.09, 0]] },
    ] },
  ] }] as unknown as ComponentNode[];
  return { get components() { onRead(); return components; } } as RocketTree;
};

it('Dec26:BX26-1 the key tells two payload masses apart whose 32-bit sums are equal', () => {
  // Found by trying 900,000 masses: with the short sum of the design key both of these designs had the file key oi4zlx.
  const [light, heavy] = [0.422789, 0.639192].map(mass => flownFileKeys(withPayload(mass), '')(false)!);
  expect(light!.split('-')[0]).toBe(heavy!.split('-')[0]);
  expect(light).not.toBe(heavy);
});

it('Dec26:BX26-1 the text of the file is made once, however many flights ask for the key', () => {
  let reads = 0;
  const key = flownFileKeys(withPayload(0.4, () => { reads++; }), '[["s",[["a",1],["b",2]]]]');
  expect(reads).toBe(0);
  const first = [key(true), key(false)];
  expect(first[0]).not.toBe(first[1]);
  const once = reads;
  for (let flight = 0; flight < 500; flight++) expect([key(true), key(false)]).toEqual(first);
  expect(reads).toBe(once);
});

it('Dec26:BX26-1 another wind or another model asks for the same tree and does not write it again', () => {
  let reads = 0;
  const tree = withPayload(0.4, () => { reads++; }), shares = '[["s",[["a",1],["b",2]]]]';
  const first = flownFileKeys(tree, shares)(true), once = reads;
  expect(flownFileKeys(tree, shares)(true)).toBe(first);
  expect(flownFileKeys(tree, '')(true)).toBe(flownFileKeys(tree, shares)(false));
  expect(flownFileKeys(tree, shares.replace('2', '3'))(true)).not.toBe(first);
  expect(reads).toBe(once);
});

it('Dec26:BX26-1 a design that cannot be written as a file is compared by its design key alone', () => {
  const unwritable = { components: [{ type: 'stage', id: 's', get children(): never { throw new Error('unreadable'); } }] };
  const key = flownFileKeys(unwritable as never, 'shares');
  expect(key(true)).toBeUndefined();
  expect(key(false)).toBeUndefined();
  const run = { designKey: 'a', positionKeys: { designKey: 'p', motorSetKey: 'm', motorDataKey: 'd' }, motorSetKey: 'm' } as unknown as SimRun;
  const cur = { designKey: 'b', positionKeys: { designKey: 'q', motorSetKey: 'm', motorDataKey: 'd' }, motorSetKey: 'm', delayMounts: [],
    conditionsKey: '', aeroMode: 'classic', effectiveKbf: false, autoSupersonic: false, fileKey: key } as unknown as DesignMatchKey;
  expect(changedSinceRun(run, cur)).toContain('the design');
});
