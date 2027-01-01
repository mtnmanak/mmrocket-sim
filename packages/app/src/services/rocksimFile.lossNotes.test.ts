// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { referenceFile } from '../../../../scripts/reference-docs.mjs';
import { describe, expect, it } from 'vitest';
import { rocksimCorpusPath } from './rocksimCorpusPath.testSupport.mjs';
import { OrkRocket, resetEngine, type ComponentNode } from '@online-openrocket/engine';
import { importRkt } from './rocksimFile.js';
import { countParts } from '../tree/sanitize.js';
import { engineTree } from '../tree/treeModel.js';
import { parseXml } from './xmlParse.js';
import { inlineXmlCdata } from './xmlUtil.js';

const rkt = (parts: string) => `<RockSimDocument><DesignInformation><RocketDesign><StageCount>1</StageCount>
  <Stage3Parts>${parts}</Stage3Parts></RocketDesign></DesignInformation></RockSimDocument>`;
const tube = (attached: string, extra = '') => `<BodyTube><Name>Host</Name><OD>40</OD><ID>38</ID><Len>300</Len>
  ${extra}<AttachedParts>${attached}</AttachedParts></BodyTube>`;
const fin = (tag: string, attached: string) => `<${tag}><Name>Wing</Name><RootChord>60</RootChord><TipChord>30</TipChord>
  <SemiSpan>40</SemiSpan><Thickness>3</Thickness><PointList>0,0|60,0|20,40|</PointList>
  <AttachedParts>${attached}</AttachedParts></${tag}>`;
const flatten = (ns: ComponentNode[]): ComponentNode[] => ns.flatMap(n => [n, ...flatten(n.children ?? [])]);
// `rocksimImportedLength` (v0.298) only remembers which length the import gave a mass object; the digests below are older.
const withoutIds = (key: string, value: unknown) => key === 'id' || key === 'rocksimImportedLength' ? undefined : value;
const mass = (tree: Parameters<typeof engineTree>[0]) => {
  resetEngine();
  return OrkRocket.buildTree(engineTree(tree)).staticInfo().mass;
};

describe('RockSim discloses losses without moving or retaining the lost parts', () => {
  it('names the fourth fin set and its dropped parts', () => {
    const sets = Array.from({ length: 4 }, (_, i) => fin('FinSet', `<MassObject><Name>Weight ${i + 1}</Name></MassObject>`)
      .replace('>Wing<', `>Wing ${i + 1}<`));
    const loss = importRkt(rkt(tube(sets.join('')))).noteTiers?.find(n => n.kind === 'I03.fin-attached');
    expect(loss?.text).toMatch(/Wing 4.*Weight 4/);
  });
  it('Claude D5 names only five fin sets with dropped parts and counts the rest', () => {
    const sets = Array.from({ length: 7 }, (_, i) => fin('FinSet', `<MassObject><Name>Weight ${i + 1}</Name></MassObject>`)
      .replace('>Wing<', `>Wing ${i + 1}<`));
    const loss = importRkt(rkt(tube(sets.join('')))).noteTiers?.find(n => n.kind === 'I03.fin-attached');
    expect(loss?.text).toMatch(/Wing 1.*Weight 1.*Wing 5.*Weight 5” and 2 more fin sets/);
    expect(loss?.text).not.toMatch(/Wing [67]|Weight [67]/);
  });
  it.each(['FinSet', 'CustomFinSet', 'TubeFinSet'])('names every %s attachment, including unsupported parts and descendants', tag => {
    const attached = '<ExternalPod><Name>Engine pod</Name><AttachedParts><BodyTube><Name>Pod tube</Name></BodyTube>'
      + '</AttachedParts></ExternalPod><Mystery><Name>Antenna</Name></Mystery>';
    const result = importRkt(rkt(tube(fin(tag, attached))));
    const baseline = importRkt(rkt(tube(fin(tag, ''))));
    expect(JSON.stringify(result.tree, withoutIds)).toBe(JSON.stringify(baseline.tree, withoutIds));
    // Both trees build the same retained geometry and material; kg, allowing only roundoff.
    expect(mass(result.tree)).toBeCloseTo(mass(baseline.tree), 12);
    const loss = result.noteTiers?.find(n => n.kind === 'I03.fin-attached');
    expect(loss?.tier).toBe('caution');
    for (const name of ['Wing', 'Engine pod', 'Pod tube', 'Antenna']) expect(loss?.text).toContain(name);
  }, 30_000);

  it('does not disclose attachments on a fin in an inactive stage', () => {
    const xml = rkt(tube(fin('FinSet', ''))).replace('</Stage3Parts>', '</Stage3Parts><Stage2Parts>'
      + tube(fin('FinSet', '<MassObject><Name>Inactive mass</Name></MassObject>')) + '</Stage2Parts>');
    expect(importRkt(xml).noteTiers?.some(n => n.kind === 'I03.fin-attached')).toBe(false);
  });

  it.each(['FinSet', 'CustomFinSet', 'TubeFinSet'])('%s discloses every direct AttachedParts block once', tag => {
    const attached = '<MassObject><Name>A</Name></MassObject>';
    const wing = fin(tag, attached).replace(`</${tag}>`, '<AttachedParts><MassObject><Name>B</Name></MassObject>'
      + `</AttachedParts></${tag}>`);
    const result = importRkt(rkt(tube(wing)));
    const baseline = importRkt(rkt(tube(fin(tag, ''))));
    expect(JSON.stringify(result.tree, withoutIds)).toBe(JSON.stringify(baseline.tree, withoutIds));
    expect(mass(result.tree)).toBeCloseTo(mass(baseline.tree), 12);
    const losses = result.noteTiers?.filter(n => n.kind === 'I03.fin-attached') ?? [];
    expect(losses).toHaveLength(1);
    expect(losses[0]?.tier).toBe('caution');
    for (const name of ['Wing', 'A', 'B']) expect(losses[0]?.text.split(`“${name}”`)).toHaveLength(2);
  }, 30_000);

  it('discloses fins judged by the inner-tube rule before a hostless stage tube becomes a body tube', () => {
    const result = importRkt(rkt(tube(fin('FinSet', ''), '<IsInsideTube>1</IsInsideTube>')));
    const baseline = importRkt(rkt(tube('', '<IsInsideTube>1</IsInsideTube>')));
    expect(flatten(result.tree.components).map(n => n.type)).toEqual(['stage', 'bodytube']);
    expect(JSON.stringify(result.tree, withoutIds)).toBe(JSON.stringify(baseline.tree, withoutIds));
    expect(mass(result.tree)).toBeCloseTo(mass(baseline.tree), 12);
    const loss = result.noteTiers?.find(n => n.kind === 'I03.left-out');
    expect(loss?.tier).toBe('caution');
    expect(loss?.text).toMatch(/Wing/);
    expect(loss?.text).toMatch(/tube “Host”/);
    expect(loss?.text).toMatch(/IsInsideTube/);
    expect(loss?.text).toMatch(/before.*body tube/);
    expect(loss?.text).not.toContain('inner tube “Host”');
    expect(loss?.text).not.toContain('like desktop OR');
  }, 30_000);

  it('keeps ordinary incompatible-part notes separate from promoted-tube losses', () => {
    const result = importRkt(rkt(tube(fin('FinSet', ''), '<IsInsideTube>1</IsInsideTube>')
      + '<MassObject><Name>Loose weight</Name></MassObject>'));
    const losses = result.noteTiers?.filter(n => n.kind === 'I03.left-out') ?? [];
    expect(losses).toHaveLength(2);
    const promoted = losses.find(n => n.text.includes('Wing'));
    const ordinary = losses.find(n => n.text.includes('Loose weight'));
    expect(promoted?.text).toContain('IsInsideTube');
    expect(promoted?.text).not.toContain('like desktop OR');
    expect(ordinary?.text).toContain('like desktop OR');
    expect(ordinary?.text).not.toContain('Wing');
  });

  it('Claude D7 keeps the remainder count on the promoted-tube loss', () => {
    const fins = Array.from({ length: 7 }, (_, i) => fin('FinSet', '').replace('>Wing<', `>Wing ${i + 1}<`)).join('');
    const result = importRkt(rkt(tube(fins, '<IsInsideTube>1</IsInsideTube>')));
    const loss = result.noteTiers?.find(n => n.kind === 'I03.left-out');
    expect(loss?.text).toMatch(/Wing 1.*Wing 5.*and 2 more/);
    expect(loss?.text).not.toMatch(/Wing [67]/);
  });

  it.each(['FinSet', 'CustomFinSet', 'TubeFinSet'])('%s discloses nested fin attachments once in the outer note', tag => {
    const attached = '<ExternalPod><Name>Pod</Name><AttachedParts>'
      + fin('CustomFinSet', '<MassObject><Name>Weight</Name></MassObject>').replace('<Name>Wing</Name>', '<Name>Tip</Name>')
      + '</AttachedParts></ExternalPod>';
    const result = importRkt(rkt(tube(fin(tag, attached))));
    const baseline = importRkt(rkt(tube(fin(tag, ''))));
    expect(JSON.stringify(result.tree, withoutIds)).toBe(JSON.stringify(baseline.tree, withoutIds));
    const losses = result.noteTiers?.filter(n => n.kind === 'I03.fin-attached') ?? [];
    expect(losses).toHaveLength(1);
    expect(losses[0]?.tier).toBe('caution');
    for (const name of ['Wing', 'Pod', 'Tip', 'Weight']) expect(losses[0]?.text).toContain(`“${name}”`);
    expect(losses[0]?.text.match(/“Weight”/g)).toHaveLength(1);
  });

  it.each(['FinSet', 'CustomFinSet', 'TubeFinSet'])('%s names an unnamed host and a sub-assembly in plain language', tag => {
    const attached = '<SubAssembly><AttachedParts><MassObject><Name>M</Name></MassObject></AttachedParts></SubAssembly>';
    const result = importRkt(rkt(tube(fin(tag, attached).replace('<Name>Wing</Name>', ''))));
    const loss = result.noteTiers?.find(n => n.kind === 'I03.fin-attached');
    expect(loss?.text).toContain(`attached to an unnamed ${tag === 'TubeFinSet' ? 'tube fin set' : 'fin set'}:`);
    expect(loss?.text).toContain('an unnamed sub-assembly');
    expect(loss?.text).toContain('the mass object “M”');
    expect(loss?.text).not.toContain('“unnamed”');
  });

  // Imported nodes (IDs removed), mass in kg. U21 retains the explicitly zero
  // canopy density on Jayhawk/Andromeda; their known-mass overrides keep mass unchanged.
  for (const [name, parts, massKg, digest] of [
    ['Examples of Complex Rockets/Centuri_Jayhawk.rkt', 17, 0.34982745861690456,
      '48b9fe8fec2789c04ea43b8da13c3db7cbdab665fedcd06a667d132f653043f8'],
    // A30-8 converts the retained pod fin rotations from absolute to local.
    ['DynaStar/LexxJet.rkt', 26, 0.15933711814860874,
      'e2756751e903cc0a5ada296fb842ad222e0bce870395647fe82a7d63d49cb661'],
    ['Semroc/USS-Andromeda.rkt', 16, 0.04578676407442068,
      'e45bcbb0436aed786075699401fdebe5fe40ab5272971998811f9eefa83d8b5d'],
  ] as const) {
    // Local corpus from override/profile; preserve docs and legacy env fallbacks.
    const corpusRoot = rocksimCorpusPath();
    const path = [referenceFile('User files', 'Rocksim Designs', name),
      ...(process.env.ROCKSIM_DESIGNS ? [join(process.env.ROCKSIM_DESIGNS, name)] : []),
      ...(corpusRoot ? [join(corpusRoot, name)] : [])].find((p): p is string => p !== null && existsSync(p));
    it.skipIf(!path)(`${name}: same parts and built mass, bounded fin-loss summary`, () => {
      const xml = readFileSync(path!, 'utf8');
      // happy-dom needs the same CDATA inlining as the RockSim importer.
      const doc = parseXml(inlineXmlCdata(xml), 'corpus parse error');
      const losses = [...doc.querySelectorAll('FinSet > AttachedParts'), ...doc.querySelectorAll('CustomFinSet > AttachedParts')]
        .filter(w => w.children.length > 0);
      expect(losses.length).toBeGreaterThan(0);
      const result = importRkt(xml);
      expect(countParts(result.tree.components)).toBe(parts);
      // RKT-POLY-1: these files give their canopies straight sides. Apart from the canopies' diameter every part is what it was when the digest
      // was recorded; the same file with round canopies gives the diameters of that time.
      const round = importRkt(xml.replace(/<SideCount>[^<]*<\/SideCount>/g, '<SideCount>0</SideCount>'));
      const canopies = (r: typeof result) => flatten(r.tree.components).filter(n => n.type === 'parachute');
      const flown = canopies(result).map(n => Number(n['diameter'])), stated = canopies(round).map(n => Number(n['diameter']));
      expect(flown.some((d, i) => d < stated[i]! * 0.999)).toBe(true);
      const recorded = structuredClone(result.tree.components);
      flatten(recorded).filter(n => n.type === 'parachute').forEach((n, i) => { n['diameter'] = stated[i]!; });
      expect(createHash('sha256').update(JSON.stringify(recorded, withoutIds)).digest('hex')).toBe(digest);
      // Kernel arithmetic can vary by Node version: 1e-9 kg is far below the files' precision.
      expect(mass(round.tree)).toBeCloseTo(massKg, 9);
      // The smaller canopy holds less fabric where the file states no known mass.
      expect(mass(result.tree)).toBeLessThanOrEqual(massKg + 1e-9);
      const notes = result.noteTiers?.filter(n => n.kind === 'I03.fin-attached') ?? [];
      expect(notes).toHaveLength(1);
      expect(notes[0]?.tier).toBe('caution');
      const roots = losses.filter(w => !w.parentElement!.parentElement!.closest('FinSet')
        && !w.parentElement!.parentElement!.closest('CustomFinSet'));
      if (roots.length > 1) expect(notes[0]?.text).toContain(`${roots.length} fin sets`);
      for (const wrap of roots) {
        const finName = wrap.parentElement!.querySelector(':scope > Name')!.textContent!.trim();
        // Each host in these fixtures names its whole dropped subtree once.
        const names = [...wrap.querySelectorAll('Name')].map(n => n.textContent!.trim());
        for (const part of names) expect(notes.some(n => n.text.includes(part))).toBe(true);
        if (!wrap.parentElement!.parentElement!.closest('FinSet') && !wrap.parentElement!.parentElement!.closest('CustomFinSet')) {
          expect(notes.some(n => n.tier === 'caution' && n.text.includes(finName))).toBe(true);
        }
      }
      console.log(`${name}: ${countParts(result.tree.components)} retained nodes, ${mass(result.tree)} kg`);
    }, 30_000);
  }
});
