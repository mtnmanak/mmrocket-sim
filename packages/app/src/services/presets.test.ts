import { describe, expect, it, vi } from 'vitest';
import { canopyCdA } from './recoverySizing.js';

import { MAX_DIMENSION_M } from '../tree/schema.js';

it.each([
  ['parachute', 'Parachute', '1e155', '0.2', 'packed diameter', 'packedRadius'],
  ['parachute', 'Parachute', '0.03', '1e155', 'packed length', 'packedLength'],
  ['streamer', 'Streamer', '1e155', '0.2', 'packed diameter', 'packedRadius'],
] as const)('Dec21:S7c-b8 rejects the oversized %s packed value before fitting', (type, kind, diameter, length, column, key) => {
  const [row] = csvToPresets(`kind,manufacturer,partNo,description,savedComponent,packedDiameter,packedLength\n${kind},Mine,Large,Test,true,${diameter},${length}\n`);
  const notes: string[] = [];
  const patch = presetPatch(type, row!, undefined, { parentRadius: 0.02 }, { saved: true, notes });
  expect(patch).not.toHaveProperty(key);
  expect(patch[key === 'packedRadius' ? 'packedLength' : 'packedRadius']).toBe(key === 'packedRadius' ? 0.2 : 0.015);
  expect(notes).toEqual([expect.stringMatching(new RegExp(`Large.*${column}.*was not applied`))]);
});

it.each([1e-160, 0.015 * Math.sqrt(0.2 / (MAX_DIMENSION_M + 1))])(
  'Dec21:S7c-b8 keeps the stated packed size when fitting in a %s m radius exceeds the limits', parentRadius => {
  const [row] = csvToPresets('kind,manufacturer,partNo,description,packedDiameter,packedLength\nParachute,Mine,Large,Test,0.03,0.2\n');
  const notes: string[] = [];
  const patch = presetPatch('parachute', row!, undefined, { parentRadius }, { notes });
  expect(patch).toMatchObject({ packedRadius: 0.015, packedLength: 0.2 });
  expect(notes).toEqual([expect.stringMatching(/fitting the packed size.*catalogue packed size was kept/)]);
});

it.each([[1e155, 0.8], [1, 1e308], [MAX_DIMENSION_M + 1, 0.8]])(
  'Dec21:S7c-b8 omits an unusable picker CdA (%s m, Cd %s)', (diameter, cd) => {
  expect(canopyCdA({ kind: 'Parachute', manufacturer: 'Mine', partNo: 'Large', description: '',
    diameter, dragCoefficient: cd })).toBeNull();
});
import type { ComponentNode } from '@online-openrocket/engine';
import {
  applyPresetLinks, componentToPreset, CATALOGUE_LINK_KEYS, catalogueDifferences, catalogueField, csvToPresets, detachPatch,
  differsFromCatalogue, holdsCatalogueMass, KIND_FOR_TYPE, linkedPreset, loadCustomPresets, loadPresets, presetPatch, presetsToCsv, type Preset,
} from './presets.js';
import presetsJson from '../data/presets.json';
import { numOpt } from '../tree/nodeNum.js';
import { centeringRingBore, ringOuterRadius } from '../tree/solidMesh.js';
import { aftLayout } from '../tree/aftLayout.js';
import { layoutSchematic } from '../tree/schematicLayout.js';
import { exportOrk, importOrk } from './orkFile.js';
import { currentXmlParser, setXmlParser } from './xmlParse.js';
import { jsXmlParser } from './xmlParseJs.js';

const db = (presetsJson as { presets: Preset[] }).presets;
describe('Dec21:S10b-b4 shared catalogue links', () => {
  const rows = db.filter(p => p.manufacturer === 'Apogee' && p.partNo === '29126');
  it.each([12, 15, 18])('matches the %i in Apogee hexagon in the panel and on import', inches => {
    const diameter = inches * 0.0254;
    const row = rows.find(p => Math.abs(numOpt(p, 'diameter')! - diameter) < 1e-9)!;
    const picked: ComponentNode = { type: 'parachute', ...presetPatch('parachute', row) };
    expect.soft(linkedPreset(picked, db)).toBe(row);
    const node: ComponentNode = { type: 'parachute', diameter };
    const notes: string[] = [];
    expect(applyPresetLinks([{ node, manufacturer: row.manufacturer, partNo: row.partNo }], db, notes,
      { orkRecovery: true })).toBe(1);
    expect.soft(node['overrideMass']).toBe(row.mass);
    expect(notes.join('\n')).not.toContain('disagrees with');
  });

  it('offers no values when the dimensions do not match or the matching rows disagree', () => {
    const [row] = rows;
    const duplicate = { ...row!, description: 'Equivalent row' };
    const node: ComponentNode = { type: 'parachute', ...presetPatch('parachute', row!) };
    expect([row, duplicate]).toContain(linkedPreset(node, [row!, duplicate]));
    expect.soft(linkedPreset(node, [row!, { ...duplicate, mass: 0.1 }])).toBeUndefined();
    const foreign: ComponentNode = { type: 'parachute', diameter: 0.35 };
    const notes: string[] = [];
    applyPresetLinks([{ node: foreign, manufacturer: row!.manufacturer, partNo: row!.partNo }], db, notes,
      { orkRecovery: true });
    expect.soft(foreign['overrideMass']).toBeUndefined();
    expect(notes.join('\n')).toContain('several sizes or shapes');
  });

  it('uses the stated shape to distinguish same-size SEMROC transitions', () => {
    const transitions = db.filter(p => p.manufacturer === 'SEMROC' && p.partNo === 'TA-5060 [R]');
    const ellipsoid = transitions.find(p => p['shape'] === 'ELLIPSOID')!;
    const node: ComponentNode = { type: 'transition', ...presetPatch('transition', ellipsoid) };
    expect(linkedPreset(node, transitions)).toBe(ellipsoid);
    expect(linkedPreset({ ...node, shape: undefined }, transitions)).toBeUndefined();
  });

  it('r3 keeps the conical SEMROC transition after an aft shoulder edit', () => {
    const transitions = db.filter(p => p.manufacturer === 'SEMROC' && p.partNo === 'TA-5060 [R]');
    const cone = transitions.find(p => p['shape'] === 'CONICAL')!;
    const ellipsoid = transitions.find(p => p['shape'] === 'ELLIPSOID')!;
    const node: ComponentNode = { type: 'transition', ...presetPatch('transition', cone), aftShoulderLength: 0.012 };
    const shapeUnstated = { ...cone, shape: undefined };
    expect.soft(linkedPreset(node, transitions)).toBe(cone);
    expect.soft(linkedPreset(node, [ellipsoid, shapeUnstated])).toBe(shapeUnstated);
    expect(linkedPreset(node, [shapeUnstated, cone])).toBe(cone);
  });

  it('keeps an unresolved app-authored link without a reopen receipt', () => {
    const node: ComponentNode = { type: 'parachute', diameter: 0.35 };
    const notes: string[] = [];
    expect(applyPresetLinks([{ node, manufacturer: 'Apogee', partNo: '29126' }], rows, notes, { ownFile: true })).toBe(0);
    expect(node).toMatchObject({ presetManufacturer: 'Apogee', presetPartNo: '29126', diameter: 0.35 });
    expect(linkedPreset(node, rows)).toBeUndefined();
    expect(notes).toEqual([]);
  });

  it('r3 accepts indistinguishable My parts tube diameters unless import would fill different values', () => {
    const first = { kind: 'BodyTube', manufacturer: 'Home', partNo: 'T-1', description: '', outsideDiameter: 0.05, length: 0.3 };
    const second = { ...first, partNo: 't1', outsideDiameter: 0.05001 };
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify([first, second]) });
    try {
      const rows = loadCustomPresets();
      const node: ComponentNode = { type: 'bodytube', outerRadius: 0.025, presetManufacturer: 'Home', presetPartNo: 'T1' };
      expect.soft(catalogueDifferences(node, rows[1]!)).toEqual([]);
      expect.soft(linkedPreset(node, rows)).toBe(rows[0]);
      expect.soft(applyPresetLinks([{ node, manufacturer: 'Home', partNo: 'T1' }], rows, [])).toBe(1);
      const tube: ComponentNode = { type: 'bodytube', outerRadius: 0.025 };
      const changedLength = loadCustomPresets();
      changedLength[1]!.length = 0.30001;
      expect(applyPresetLinks([{ node: tube, manufacturer: 'Home', partNo: 'T1' }], changedLength, [])).toBe(0);
      expect(tube['length']).toBeUndefined();
    } finally { vi.unstubAllGlobals(); }
  });

  it('r3 keeps Unicode My parts identities distinct after removal and on own-file reopen', () => {
    const first = { kind: 'BodyTube', manufacturer: '東京ロケット', partNo: '甲-1', description: '', outsideDiameter: 0.05 };
    const otherMaker = { ...first, manufacturer: 'Ракета', partNo: 'Б-1' };
    const otherNumber = { ...first, partNo: '乙-1' };
    const node: ComponentNode = { type: 'bodytube', outerRadius: 0.025, presetManufacturer: first.manufacturer, presetPartNo: first.partNo };
    const file = exportOrk({ name: 'Unicode part link', tree: { components: [{ type: 'stage', children: [node] }] } });
    for (const remaining of [otherMaker, { ...otherMaker, partNo: first.partNo }, otherNumber]) {
      vi.stubGlobal('localStorage', { getItem: () => JSON.stringify([remaining]) });
      const parser = currentXmlParser();
      setXmlParser(jsXmlParser);
      try {
        const rows = loadCustomPresets();
        expect.soft(linkedPreset(node, rows)).toBeUndefined();
        const { tree, notes } = importOrk(file, { presets: rows });
        const reopened = tree.components[0]!.children![0]!;
        // As for any part this browser's lists lack: no link, the file's own name kept, never another maker's.
        expect.soft(reopened).toMatchObject({ orkPresetManufacturer: first.manufacturer, orkPresetPartNo: first.partNo });
        expect.soft(reopened['presetManufacturer']).toBeUndefined();
        expect(notes.join('\n')).not.toMatch(/My parts|parts catalogue/);
      } finally {
        setXmlParser(parser);
        vi.unstubAllGlobals();
      }
    }
  });

  it('r3 treats an omitted spill hole as zero on the canopy and in its row', () => {
    const row = { ...rows[0]!, dragCoefficient: 1.5, spillHoleDiameter: undefined };
    const zero = { ...row, spillHoleDiameter: 0 };
    const vented = { ...row, spillHoleDiameter: 0.05 };
    const node: ComponentNode = { type: 'parachute', ...presetPatch('parachute', row) };
    expect.soft(linkedPreset(node, [vented, row])).toBe(row);
    expect.soft(linkedPreset(node, [row, zero])).toBe(row);
    const foreign: ComponentNode = { type: 'parachute', diameter: numOpt(row, 'diameter') };
    expect(applyPresetLinks([{ node: foreign, manufacturer: row.manufacturer, partNo: row.partNo }], [row, zero], [])).toBe(1);
    expect(foreign['cd']).toBe(row.dragCoefficient);
  });

  it('treats material names and a stated tube’s stock lengths as equivalent', () => {
    const row: Preset = {
      kind: 'BodyTube', manufacturer: 'Test', partNo: 'Tube', description: '',
      outsideDiameter: 0.04, length: 0.3, material: { type: 'BULK', density: 550, name: 'Cardboard' },
    };
    const other = { ...row, length: 0.6, material: { ...row.material!, name: 'Kraft' } };
    const node: ComponentNode = { type: 'bodytube', ...presetPatch('bodytube', row), length: 0.4 };
    expect.soft(linkedPreset(node, [row, other])).toBe(row);
    const notes: string[] = [];
    const link = { node, manufacturer: row.manufacturer, partNo: row.partNo };
    expect.soft(applyPresetLinks([link], [row, other], notes)).toBe(1);
    expect(node.length).toBe(0.4);
    const missingLength: ComponentNode = { type: 'bodytube', outerRadius: 0.02 };
    expect(applyPresetLinks([{ ...link, node: missingLength }], [row, other], [])).toBe(0);
    expect(missingLength.length).toBeUndefined();
  });

  it.each([['spillHoleDiameter', 0.05], ['lineLength', 0.75]] as const)('uses a stated %s to resolve same-diameter canopies', (key, value) => {
    const row = { ...rows[0]!, dragCoefficient: 1.5, spillHoleDiameter: 0.02, lineLength: 0.25 };
    const other = { ...row, [key]: value };
    const node: ComponentNode = { type: 'parachute', ...presetPatch('parachute', other), [key]: value };
    expect.soft(linkedPreset(node, [row, other])).toBe(other);
    const notes: string[] = [];
    applyPresetLinks([{ node, manufacturer: row.manufacturer, partNo: row.partNo }], [row, other], notes);
    expect(notes.join('\n')).not.toContain('several sizes or shapes');
  });

  it('prefers a matching shroud length to a row that gives no length', () => {
    const row = { ...rows[0]!, lineLength: undefined };
    const other = { ...row, lineLength: 0.75 };
    const node: ComponentNode = { type: 'parachute', ...presetPatch('parachute', other) };
    expect(linkedPreset(node, [row, other])).toBe(other);
  });

  it('keeps the comparison for the unique best fit after a SEMROC shoulder edit', () => {
    const transitions = db.filter(p => p.manufacturer === 'SEMROC' && p.partNo === 'BR-78 [R]');
    const original = transitions.find(row => row.description.includes('0.90'))!;
    const node: ComponentNode = { type: 'transition', ...presetPatch('transition', original), aftShoulderLength: 0.012 };
    expect(linkedPreset(node, transitions)).toBe(original);
  });
});
it.each(['', ' \t '])('ORK r2 labels blank-named parts in layouts and preset receipts (%j)', name => {
  const part: ComponentNode = { type: 'innertube', id: 'mount', name, length: 0.1, outerRadius: 0.01 };
  const tree = { components: [{ type: 'bodytube' as const, id: 'body', length: 0.3, outerRadius: 0.03, children: [part] }] };
  expect.soft(aftLayout(tree, 0).inner.find(s => s.key === 'mount')?.title).toBe('Inner tube');
  expect.soft(layoutSchematic(tree, { scale: 1000, cy: 100, x0: 0, roll: 0, idPrefix: 'blank' })
    .shapes.find(s => s.part?.id === 'mount')?.part?.name).toBe('Inner tube');
  const row: Preset = { kind: 'BodyTube', manufacturer: 'Test', partNo: 'Tube', description: '', outsideDiameter: 0.04 };
  const notes: string[] = [];
  expect(applyPresetLinks([{ node: part, manufacturer: row.manufacturer, partNo: row.partNo }], [row], notes)).toBe(1);
  expect.soft(notes.find(n => n.includes('matched the parts catalogue'))).toContain('innertube → Test Tube');
  expect.soft(notes.find(n => n.includes('catalogue row'))).toContain('innertube: outer radius');
  expect(part.name).toBe(name);
});
it('J4 S7c-1 screens stored and direct malformed aliases before linking a design', () => {
  const p = { kind: 'BodyTube', manufacturer: 'Home', partNo: 'T', description: '', outsideDiameter: 0.05,
    altPartNos: [{ toString: 0 }, 'alias'] };
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify([p]) });
  const restored = loadCustomPresets();
  expect(restored[0]!['altPartNos']).toEqual(['alias']);
  const node: ComponentNode = { type: 'bodytube' };
  expect(() => applyPresetLinks([{ node, manufacturer: 'Home', partNo: 'alias' }], [p], [])).not.toThrow();
  expect(node['presetPartNo']).toBe('T');
  vi.unstubAllGlobals();
});

it.each(['oops', '"0,05"', '50 mm', '0x10'])('J4 S7c-2 S7c-g7 refuses malformed numeric cell %s with row and column', bad => {
  const notes: string[] = [];
  expect(csvToPresets(`kind,manufacturer,partNo,mass\nParachute,Home,P,${bad}\n`, notes)).toEqual([]);
  expect(notes.join(' ')).toMatch(/row 2.*P.*mass/);
  expect(csvToPresets('kind,manufacturer,partNo,mass\nParachute,Home,P, \n')).toHaveLength(1);
});

it('S7c-5 skips overflow cells without rejecting omitted optional cells', () => {
  const notes: string[] = [];
  const csv = 'kind,partNo,mass,length\nBodyTube,Last,0.05,1,5\nBodyTube,Middle,0,05,1\nBodyTube,Short,0.05\n';
  expect(csvToPresets(csv, notes)).toEqual([
    expect.objectContaining({ partNo: 'Short', mass: 0.05 }),
  ]);
  expect(notes).toEqual([expect.stringMatching(/row 2.*more cells/), expect.stringMatching(/row 3.*more cells/),
    expect.stringMatching(/short CSV row 4.*unquoted decimal comma/)]);
});

it('J4 S7c-g7 rejects an unclosed quote and preserves literal inch marks', () => {
  const notes: string[] = [];
  expect(csvToPresets('kind,partNo,description\nBodyTube,T,"unclosed\nBodyTube,U,lost', notes)).toEqual([]);
  expect(notes.join(' ')).toContain('unclosed');
  expect(csvToPresets('kind,partNo,description\nBodyTube,T,"bad"tail', notes)).toEqual([]);
  expect(notes.join(' ')).toContain('closing quote');
  expect(csvToPresets('kind,partNo,description\nBodyTube,T,3" coupler\nBodyTube,U,kept')).toHaveLength(2);
});
it('J4 r4 S7c-2 refuses only malformed numeric rows in a mixed CSV', () => {
  const notes: string[] = [];
  const parsed = csvToPresets('kind,manufacturer,partNo,mass\nParachute,Home,Good,0.1\nParachute,Home,Bad,oops\n', notes);
  expect(parsed.map(p => p.partNo)).toEqual(['Good']);
  expect(notes.join(' ')).toContain('This row was skipped');
  expect(notes.join(' ')).toMatch(/row 3.*Bad.*mass/);
});
it('J4 r4 accepts whitespace before quoted comma and multiline cells', () => {
  const notes: string[] = [];
  const parsed = csvToPresets('kind,manufacturer,partNo,description\nBodyTube,Home,T, "a, b"\nBodyTube,Home,U, \t"two\nlines"\n', notes);
  expect(parsed.map(p => p.description)).toEqual(['a, b', 'two\nlines']);
  expect(notes).toEqual([]);
});
it('does not count an inverted foreign ring as a catalogue match', () => {
  const p: Preset = { kind: 'CenteringRing', manufacturer: 'EX', partNo: 'BAD', description: '', outsideDiameter: 0.025, insideDiameter: 0.029 };
  const node: ComponentNode = { type: 'centeringring', name: 'My ring', outerRadius: 0.03, innerRadius: 0.019 };
  const notes: string[] = [];
  expect(applyPresetLinks([{ node, manufacturer: p.manufacturer, partNo: p.partNo }], [p], notes)).toBe(0);
  expect(notes.join(' ')).not.toContain('matched the parts catalogue');
  expect(node).toEqual({ type: 'centeringring', name: 'My ring', outerRadius: 0.03, innerRadius: 0.019 });
});
it.each(["'-1", "'+5"])('keeps a handwritten literal apostrophe before numeric text %s', literal => {
  const [p] = csvToPresets(`kind,manufacturer,partNo,description\nBodyTube,EX,${literal},${literal}\n`);
  expect(p).toMatchObject({ partNo: literal, description: literal });
});
it('refuses an inverted ring pick without assigning a false catalogue identity', () => {
  const p: Preset = { kind: 'CenteringRing', manufacturer: 'EX', partNo: 'BAD', description: '', outsideDiameter: 0.025, insideDiameter: 0.029 };
  const node: ComponentNode = { type: 'centeringring', name: 'My ring', outerRadius: 0.03, innerRadius: 0.019 };
  expect(presetPatch('centeringring', p, { node, presets: [] })).toEqual({});
});

it.each([
  ['bodytube', 'BodyTube'], ['innertube', 'BodyTube'], ['tubecoupler', 'TubeCoupler'],
  ['engineblock', 'EngineBlock'], ['launchlug', 'LaunchLug'],
] as const)('S10b-b1 refuses a zero-wall %s pick with a note', (type, kind) => {
  const p: Preset = { kind, manufacturer: 'AeroTech', partNo: 'CP-2.6', description: '', outsideDiameter: 0.066, insideDiameter: 0.066 };
  const notes: string[] = [];
  expect(presetPatch(type, p, undefined, undefined, { notes })).toEqual({});
  expect(notes).toEqual([expect.stringContaining('CP-2.6')]);
});

it.each(['=', '+', '-', '@', '\t', '\r', '-1', '+1'])('S7c-1 preserves apostrophes before %j through CSV', lead => {
  for (const prefix of ['', "'", "''", "'''"]) {
    const value = `${prefix}${lead}example`;
    const part: Preset = { kind: 'BodyTube', manufacturer: value, partNo: value, description: value,
      material: { name: value, type: 'BULK', density: 680 } };
    expect(csvToPresets(presetsToCsv([part]))[0]).toEqual({ ...part,
      manufacturer: value.trim(), partNo: value.trim(), material: { ...part.material!, name: value.trim() } });
  }
});

it('S7c-1 preserves literal apostrophes before numeric formula leads', () => {
  for (const value of ["'-1", "''-1", "'+1", "''+1"]) {
    const part: Preset = { kind: 'Parachute', manufacturer: 'My parts', partNo: value, description: value,
      lineMaterial: { name: value, type: 'LINE', density: 0.001 } };
    expect(csvToPresets(presetsToCsv([part]))[0]).toEqual(part);
  }
});

it('S7c-g6 trims identity/material cells and refuses non-decimal densities', () => {
  const head = 'kind,manufacturer,partNo,materialName,materialDensity,lineMaterialName,lineMaterialDensity\n';
  expect(csvToPresets(head + ' ,EX, , , , , \n')).toEqual([]);
  expect(csvToPresets(head + ' BodyTube , EX , T1 , , , , \n')[0]).toEqual({
    kind: 'BodyTube', manufacturer: 'EX', partNo: 'T1', description: '',
  });
  const part = csvToPresets(head + 'BodyTube,EX,T1, Wood ,0x10, Cord , \n')[0]!;
  expect(part.material?.name).toBe('Wood');
  expect(part.material?.density).toBeNaN();
  expect(part.lineMaterial?.density).toBeNaN();
});

it('E3 accepts the complete shipped preset catalogue as CSV with headroom', () => {
  const csv = presetsToCsv(db);
  expect(new TextEncoder().encode(csv).length).toBeLessThan(16 * 1024 * 1024);
  const notes: string[] = [];
  expect(csvToPresets(csv, notes)).toHaveLength(db.length);
  expect(notes).toEqual([]);
});

it('E3 accepts exactly 100,000 preset rows, including quoted newlines and a final unterminated row', () => {
  const csv = 'kind,partNo,description\n' + 'BodyTube,X,"two\nlines"\n'.repeat(99999) + 'BodyTube,LAST,end';
  const notes: string[] = [];
  const parsed = csvToPresets(csv, notes);
  expect(parsed).toHaveLength(100000);
  expect(parsed.at(-1)?.partNo).toBe('LAST');
  expect(notes).toEqual([]);
});

describe('storage hardening: custom presets', () => {
  it.each(['{broken', '{}', ''])('S1c-12 discloses unreadable My parts storage on read (%j)', raw => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem: () => raw, setItem });
    try {
      const notes: string[] = [];
      expect(loadCustomPresets(notes)).toEqual([]);
      expect(notes.join(' ')).toMatch(/My parts could not be read/);
      expect(setItem).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
  it.each([{}, null, 'parts', [null, 1, [], {}, { kind: 'BodyTube' }]].map((v) => [v]))('ignores malformed presets (%j)', async (value) => {
    const good: Preset = { kind: 'BodyTube', manufacturer: 'EX', partNo: 'BT-2+', description: 'Tube' };
    const stored = Array.isArray(value) ? [...value, good] : value;
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(stored) });
    try {
      expect(loadCustomPresets()).toEqual(Array.isArray(value) ? [good] : []);
      const all = await loadPresets();
      expect(all.length).toBe(db.length + (Array.isArray(value) ? 1 : 0));
      if (Array.isArray(value)) expect(all.at(-1)).toEqual(good);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  const baseTube: Preset = { kind: 'BodyTube', manufacturer: 'EX', partNo: 'BT-2+', description: 'Tube' };
  // Integration of lanes E and M2: a blank stored name is M2's nameless density-only material, not unreadable.
  it('reads a blank stored material name as the nameless form, with no repair note', () => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify([{ ...baseTube, material: { name: '  ', type: 'BULK', density: 680 } }]) });
    try {
      const notes: string[] = [];
      expect(loadCustomPresets(notes)).toEqual([{ ...baseTube, material: { name: '', type: 'BULK', density: 680 } }]);
      expect(notes).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });
  const baseChute: Preset = { kind: 'Parachute', manufacturer: 'EX', partNo: 'P-12', description: 'Chute' };

  it.each([
    [{ ...baseTube, material: null }],
    [{ ...baseTube, material: 'cardboard' }],
    [{ ...baseTube, material: [] }],
    [{ ...baseTube, material: { name: {}, type: 'BULK', density: 680 } }],
    [{ ...baseTube, material: { name: 'Cardboard', type: 'SURFACE', density: 680 } }],
    [{ ...baseTube, material: { name: 'Cardboard', type: 'BULK', density: 0 } }],
    [{ ...baseTube, material: { name: 'Cardboard', type: 'BULK', density: -10 } }],
    [{ ...baseTube, material: { name: 'Cardboard', type: 'BULK', density: '680' } }],
    [{ ...baseChute, material: { name: 'Nylon', type: 'BULK', density: 0.067 } }],
    [{ ...baseChute, lineMaterial: { name: {}, type: 'LINE', density: 0.001 } }],
    [{ ...baseChute, lineMaterial: { name: 'Kevlar', type: 'BULK', density: 0.001 } }],
    [{ ...baseChute, lineMaterial: { name: 'Kevlar', type: 'LINE', density: 0 } }],
  ])('S7c-2 removes only malformed material (%j), retaining readable rows with a note', (bad) => {
    const validTube: Preset = {
      ...baseTube,
      material: { name: 'Cardboard', type: 'BULK', density: 680 },
    };
    const validChute: Preset = {
      ...baseChute,
      material: { name: 'Ripstop nylon', type: 'SURFACE', density: 0.067 },
      lineMaterial: { name: 'Kevlar', type: 'LINE', density: 0.001 },
    };
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify([bad, validTube, validChute]) });
    try {
      const notes: string[] = [];
      const kept = { ...bad } as Record<string, unknown>;
      delete kept['material'];
      delete kept['lineMaterial'];
      expect(loadCustomPresets(notes)).toEqual([kept, validTube, validChute]);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toContain('dimensions were kept');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // presetPatch tests `p.mass > 0`, which a numeric string passes: the part then
  // carried overrideMass "5", which the kernel and the .ork writer both ignore.
  it.each(['5', null, {}] as unknown[])('removes an unreadable stored mass %j, keeping the row, with a note', mass => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify([{ ...baseTube, mass }, { ...baseTube, partNo: 'BT-5', mass: 5 }]) });
    try {
      const notes: string[] = [];
      const [repaired, kept] = loadCustomPresets(notes);
      expect(presetPatch('bodytube', repaired!).overrideMass).toBeUndefined();
      expect(repaired).toEqual(baseTube);
      expect(kept).toEqual({ ...baseTube, partNo: 'BT-5', mass: 5 });
      expect(presetPatch('bodytube', kept!).overrideMass).toBe(5);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toContain('unreadable mass');
      expect(notes[0]).toContain('EX BT-2+');
    } finally { vi.unstubAllGlobals(); }
  });

  it.each([0, -1, 5])('keeps a numeric stored mass %j as stored, with no note', mass => {
    const row = { ...baseTube, mass };
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify([row]) });
    try {
      const notes: string[] = [];
      expect(loadCustomPresets(notes)).toStrictEqual([row]);
      expect(notes).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });

  it('S7c-2 normalizes legacy lowercase material types without losing density', () => {
    const legacy = { ...baseTube, outsideDiameter: 0.024, material: { name: 'Cardboard', type: ' bulk ', density: 680 } };
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify([legacy]) });
    try {
      expect(loadCustomPresets()).toEqual([{ ...legacy, material: { ...legacy.material, type: 'BULK' } }]);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('bundled preset database', () => {
  it('is present and substantial', () => {
    expect(db.length).toBeGreaterThan(3000);
  });

  it('covers the main component kinds', () => {
    for (const kind of ['BodyTube', 'NoseCone', 'Transition', 'CenteringRing', 'Parachute']) {
      expect(db.some((p) => p.kind === kind), kind).toBe(true);
    }
  });
});

describe('presetPatch', () => {
  describe.each([
    ['bodytube', 'Quest', '10311', 0.001417476155, 0.099275],
    ['engineblock', 'Quest', '14005', 0.000283495231, 0.077559],
    ['transition', 'SEMROC', 'BC-1050 [R]', 0.030900980179, 6.770961],
    ['nosecone', 'FlisKits', 'NCB-2-01-O', 0.000283495231, 0.071023],
    ['nosecone', 'FlisKits', 'NCB-2.5P', 0.000283495231, 0.087322],
    ['engineblock', 'Quest', '14101', 0.00001, 0.656115],
    ['bodytube', 'Quest', '10315', 0.000283495231, 1.864386],
    ['bodytube', 'FlisKits', 'BT-5-0529', 0.0005953399851, 1.958422],
    ['nosecone', 'SEMROC', 'BNC-3A', 0.000283495231, 0.108205],
    ['bodytube', 'Quest', '9527', 0.001417476155, 0.502016],
  ] as const)('cleared catalogue mass: %s %s %s', (type, manufacturer, partNo, retired, geometryGrams) => {
    const rows = db.filter((p) => p.kind === KIND_FOR_TYPE[type] && p.manufacturer === manufacturer && p.partNo === partNo);
    const row = rows[0]!;

    it('uses the shipped geometry through the static kernel', async () => {
      expect(rows).toHaveLength(1);
      expect(row.mass).toBeUndefined();
      const patch = presetPatch(type, row);
      expect(patch.overrideMass).toBeUndefined();
      const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
      const { engineTree } = await import('../tree/treeModel.js');
      const { defaultParams } = await import('../tree/schema.js');
      resetEngine();
      const node: ComponentNode = { type, id: 'corrected', ...defaultParams(type), ...patch };
      const root: ComponentNode = type === 'engineblock'
        ? { type: 'bodytube', id: 'parent', ...defaultParams('bodytube'), children: [node] }
        : node;
      const massGrams = OrkRocket.buildTree(engineTree({ components: [root] })).componentInfo('corrected').mass * 1000;
      // Independent annulus / cone / ellipsoid / tangent-ogive calculations, with solid
      // shoulders. Allow 1% for the kernel's numerical shape integration.
      expect(Math.abs(massGrams - geometryGrams)).toBeLessThan(geometryGrams * 0.01);
    }, 20_000); // real kernel: explicit timeout (CI is slower than the desktop)

    it('recognises saved retired overrides and preserves a different user weighing', () => {
      const saved: ComponentNode = { type, id: 'saved', ...presetPatch(type, row), overrideMass: retired };
      expect(holdsCatalogueMass(saved, db)).toBe(true);
      expect(catalogueDifferences(saved, row).find((d) => d.key === 'overrideMass')).toMatchObject({
        have: retired, want: 'computed mass', patch: { overrideMass: undefined, overrideSubcomponentsMass: undefined },
      });
      for (const assembly of [false, true]) {
        const node = { ...saved, overrideSubcomponentsMass: assembly };
        const picked: ComponentNode = { ...node, ...presetPatch(type, row, { node, presets: db }) };
        expect(picked.overrideMass).toBeUndefined();
        expect(picked.overrideSubcomponentsMass).toBeUndefined();
        const weighed = { ...node, overrideMass: 0.006 };
        const kept = { ...weighed, ...presetPatch(type, row, { node: weighed, presets: db }) };
        expect(kept.overrideMass).toBe(0.006);
        expect(kept.overrideSubcomponentsMass).toBe(assembly);
        expect(catalogueDifferences(weighed, row).some((d) => d.key === 'overrideMass')).toBe(false);
      }
    });
  });

  describe.each([
    ['Rocketarium', 'BT-80K Nose Cone. 8.25" Long', 0.076, 0.072],
    ['Rocketarium', 'BT-70 Nose Cone. 7.5" Long', 0.059, 0.062],
    ['AeroTech', '11261', 0.0680389, 0.106],
  ] as const)('replaced catalogue mass: %s %s', (manufacturer, partNo, retired, mass) => {
    const rows = db.filter((p) => p.kind === 'NoseCone' && p.manufacturer === manufacturer && p.partNo === partNo);
    const row = rows[0]!;

    it('uses the maker mass through the static kernel', async () => {
      expect(rows).toHaveLength(1);
      expect(row.mass).toBe(mass);
      const patch = presetPatch('nosecone', row);
      expect(patch.overrideMass).toBe(mass);
      const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
      const { engineTree } = await import('../tree/treeModel.js');
      const { defaultParams } = await import('../tree/schema.js');
      resetEngine();
      const node: ComponentNode = { type: 'nosecone', id: 'corrected', ...defaultParams('nosecone'), ...patch };
      const actual = OrkRocket.buildTree(engineTree({ components: [node] })).componentInfo('corrected').mass;
      // The override passes through in SI; allow 1 nanogram for runtime roundoff.
      expect(Math.abs(actual - mass)).toBeLessThan(1e-12);
    }, 20_000);

    it('offers the new catalogue mass for a saved old override and updates it on re-pick', () => {
      const saved: ComponentNode = { type: 'nosecone', id: 'saved', ...presetPatch('nosecone', row), overrideMass: retired };
      expect(holdsCatalogueMass(saved, db)).toBe(true);
      const diff = catalogueDifferences(saved, row).find((d) => d.key === 'overrideMass');
      expect(diff).toMatchObject({ have: retired, want: mass, patch: { overrideMass: mass } });
      expect({ ...saved, ...diff!.patch }.overrideMass).toBe(mass);
      expect(catalogueDifferences({ ...saved, ...diff!.patch }, row).some((d) => d.key === 'overrideMass')).toBe(false);
      for (const assembly of [false, true]) {
        const node = { ...saved, overrideSubcomponentsMass: assembly };
        const picked: ComponentNode = { ...node, ...presetPatch('nosecone', row, { node, presets: db }) };
        expect(picked.overrideMass).toBe(mass);
        expect(picked.overrideSubcomponentsMass).toBeUndefined();
        // A real weighing stays distinct from both catalogue values. Existing
        // picker policy preserves weighed assemblies even on a mass-bearing pick.
        const weighed = { ...node, overrideMass: 0.123, overrideSubcomponentsMass: true };
        expect(holdsCatalogueMass(weighed, db)).toBe(false);
        const kept = { ...weighed, ...presetPatch('nosecone', row, { node: weighed, presets: db }) };
        expect(kept.overrideMass).toBe(0.123);
        expect(kept.overrideSubcomponentsMass).toBe(true);
      }
    });
  });

  describe('retired catalogue masses', () => {
    const retired = 0.020128161401;
    const row = db.find((p) => p.kind === 'Transition' && p.manufacturer === 'SEMROC' && p.partNo === 'TA-5055L [R]')!;
    const other = db.find((p) => p.kind === 'Transition' && p.mass === undefined && p !== row)!;
    const saved = (mass = retired): ComponentNode => ({
      type: 'transition', id: 'old', ...presetPatch('transition', row), overrideMass: mass,
    });
    const pick = (node: ComponentNode, target: Preset) =>
      ({ ...node, ...presetPatch('transition', target, { node, presets: db }) });

    it.each([
      ['same', false], ['same', true], ['another', false], ['another', true],
    ] as const)('clears a retired mass when picking %s mass-less part (assembly %s)', (which, assembly) => {
      const node = { ...saved(), overrideSubcomponentsMass: assembly };
      const after = pick(node, which === 'same' ? row : other);
      expect(after.overrideMass).toBeUndefined();
      expect(after.overrideSubcomponentsMass).toBeUndefined();
    });

    it.each([false, true])('preserves a different user weighing (assembly %s)', (assembly) => {
      const node = { ...saved(0.006), overrideSubcomponentsMass: assembly };
      for (const target of [row, other]) {
        const after = pick(node, target);
        expect(after.overrideMass).toBe(0.006);
        expect(after.overrideSubcomponentsMass).toBe(assembly);
      }
    });

    it('recognises retired masses through aliases, rounding and detach, but respects kind and identity', () => {
      expect(holdsCatalogueMass({ ...saved(retired * (1 + 5e-5)), presetManufacturer: 'SEMROC Astronautics' }, db)).toBe(true);
      expect(holdsCatalogueMass({ ...saved(), ...detachPatch() }, db)).toBe(true);
      const renamedRow = { ...row, partNo: 'replacement-number', altPartNos: [row.partNo] };
      expect(holdsCatalogueMass(saved(), [renamedRow])).toBe(true);
      expect(holdsCatalogueMass({ ...saved(), presetPartNo: other.partNo }, db)).toBe(false);
      expect(holdsCatalogueMass({ ...saved(), type: 'nosecone' }, db)).toBe(false);
      expect(holdsCatalogueMass({ ...saved(), ...detachPatch(), name: 'My weighed reducer' }, db)).toBe(false);
      expect(holdsCatalogueMass(saved(retired * 1.01), db)).toBe(false);
    });

    it('recognises a retired mass even when the row has a replacement mass', () => {
      const replacement = { ...row, mass: 0.004 };
      const node = { ...saved(), overrideSubcomponentsMass: true };
      const after: ComponentNode = { ...node, ...presetPatch('transition', replacement, { node, presets: [replacement] }) };
      expect(after.overrideMass).toBe(0.004);
      expect(after.overrideSubcomponentsMass).toBeUndefined();
    });

    it('marks a retired override with an actionable clear, without flagging a user weighing', () => {
      const node = saved();
      const diff = catalogueDifferences(node, row).find((d) => d.key === 'overrideMass');
      expect(diff).toMatchObject({ have: retired, want: 'computed mass', patch: { overrideMass: undefined, overrideSubcomponentsMass: undefined } });
      expect({ ...node, ...diff!.patch }.overrideMass).toBeUndefined();
      expect(catalogueDifferences(saved(0.006), row).some((d) => d.key === 'overrideMass')).toBe(false);
    });
  });

  it('uses geometry for SEMROC TA-5055L [R] without replacing a user weighing', async () => {
    const rows = db.filter((p) => p.kind === 'Transition' && p.manufacturer === 'SEMROC' && p.partNo === 'TA-5055L [R]');
    expect(rows).toHaveLength(1);
    const p = rows[0]!;
    const patch = presetPatch('transition', p);
    expect(p.mass).toBeUndefined();
    expect(patch['overrideMass']).toBeUndefined();
    expect(patch).toMatchObject({
      filled: true, shape: 'conical', density: 128.1477072, length: 0.0381,
      foreRadius: 0.0168275, aftRadius: 0.0123952,
      foreShoulderRadius: 0.0162941, aftShoulderRadius: 0.012065,
      foreShoulderLength: 0.0127, aftShoulderLength: 0.0127,
    });
    const node: ComponentNode = { type: 'transition', id: 'reducer', overrideMass: 0.006 };
    const picked = { ...node, ...presetPatch('transition', p, { node, presets: db }) };
    expect(picked.overrideMass).toBe(0.006);
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    const { defaultParams } = await import('../tree/schema.js');
    resetEngine();
    const fresh: ComponentNode = { type: 'transition', id: 'reducer', ...defaultParams('transition'), ...patch };
    const mass = OrkRocket.buildTree(engineTree({ components: [fresh] })).componentInfo('reducer').mass;
    // Body frustum through fully solid shoulders: 3.300–5.401 g, rounded outwards.
    expect(mass).toBeGreaterThan(0.00329);
    expect(mass).toBeLessThan(0.00542);
  });

  it('maps a real body tube preset to node params', () => {
    const p = db.find((x) => x.kind === 'BodyTube'
      && numOpt(x, 'outsideDiameter') !== undefined && numOpt(x, 'insideDiameter') !== undefined)!;
    const patch = presetPatch('bodytube', p);
    expect(patch['outerRadius']).toBeCloseTo((p['outsideDiameter'] as number) / 2);
    expect(patch['thickness']).toBeCloseTo(
      ((p['outsideDiameter'] as number) - (p['insideDiameter'] as number)) / 2);
    if (p.material?.type === 'BULK') expect(patch['density']).toBe(p.material.density);
  });

  it('maps a nose cone with shoulder + shape + catalog mass', () => {
    const p = db.find((x) => x.kind === 'NoseCone'
      && numOpt(x, 'shoulderDiameter') !== undefined && numOpt(x, 'mass') !== undefined)!;
    const patch = presetPatch('nosecone', p);
    expect(patch['shoulderRadius']).toBeCloseTo((p['shoulderDiameter'] as number) / 2);
    expect(typeof patch['shape']).toBe('string');
    expect(patch['overrideMass']).toBe(p.mass);
  });

  it('maps a parachute with surface and line materials', () => {
    const p = db.find((x) => x.kind === 'Parachute' && x.material?.type === 'SURFACE')!;
    const patch = presetPatch('parachute', p);
    expect(patch['diameter']).toBe(p['diameter']);
    expect(patch['surfaceDensity']).toBe(p.material!.density);
  });
});

describe('CSV round-trip', () => {
  // csvUtil prefixes an apostrophe to any cell a spreadsheet would evaluate,
  // which is what stops an imported design's component name running as a
  // formula on someone else's machine. The READER has to take it back off, or
  // this app's own export stops round-tripping through this app's own import.
  it('survives a part number a spreadsheet would treat as a formula', () => {
    const hostile: Preset[] = [{
      kind: 'BodyTube',
      manufacturer: 'ACME',
      partNo: '=cmd|calc',
      description: '@SUM(A1)',
      outsideDiameter: 0.024,
    } as Preset];
    const csv = presetsToCsv(hostile);
    // The guard is really applied on the way out …
    expect(csv).toContain(`"'=cmd|calc"`);
    // … and is gone again on the way back in.
    const back = csvToPresets(csv);
    expect(back).toHaveLength(1);
    expect(back[0]!.partNo).toBe('=cmd|calc');
    expect(back[0]!.description).toBe('@SUM(A1)');
  });

  it('S7c-3 preserves a literal leading apostrophe in partNo and description on import and round-trip', () => {
    const quoted: Preset[] = [{
      kind: 'BodyTube',
      manufacturer: 'ACME',
      partNo: "'67",
      description: "'Classic' tube",
      outsideDiameter: 0.024,
    } as Preset];
    const handCsv = "kind,manufacturer,partNo,description,outsideDiameter\nBodyTube,ACME,'67,'Classic' tube,0.024\n";
    const fromHand = csvToPresets(handCsv);
    expect(fromHand).toHaveLength(1);
    expect(fromHand[0]!.partNo).toBe("'67");
    expect(fromHand[0]!.description).toBe("'Classic' tube");
    const back = csvToPresets(presetsToCsv(quoted));
    expect(back).toHaveLength(1);
    expect(back[0]!.partNo).toBe("'67");
    expect(back[0]!.description).toBe("'Classic' tube");
  });

  it('export → import preserves the essentials', () => {
    const sample = db.filter((p) => p.kind === 'BodyTube').slice(0, 5);
    const back = csvToPresets(presetsToCsv(sample));
    expect(back).toHaveLength(5);
    for (let i = 0; i < 5; i++) {
      expect(back[i]!.partNo).toBe(sample[i]!.partNo);
      expect(back[i]!.manufacturer).toBe(sample[i]!.manufacturer);
      expect(back[i]!['outsideDiameter']).toBeCloseTo(sample[i]!['outsideDiameter'] as number, 9);
      expect(back[i]!.material?.density).toBeCloseTo(sample[i]!.material!.density, 6);
    }
  });

  it('handles quoted descriptions with commas', () => {
    const p: Preset = {
      kind: 'BodyTube', manufacturer: 'Me', partNo: 'X1',
      description: 'Tube, big, "the best"', length: 0.3, outsideDiameter: 0.025,
    };
    const back = csvToPresets(presetsToCsv([p]));
    expect(back[0]!.description).toBe('Tube, big, "the best"');
  });

  it('handles NEWLINES inside quoted cells (the export writes them)', () => {
    const p: Preset = {
      kind: 'BodyTube', manufacturer: 'Me', partNo: 'X2',
      description: 'line one\nline two', length: 0.25, outsideDiameter: 0.02,
    };
    const q: Preset = { kind: 'BodyTube', manufacturer: 'Me', partNo: 'X3', description: 'plain' };
    const back = csvToPresets(presetsToCsv([p, q]));
    expect(back).toHaveLength(2);
    expect(back[0]!.description).toBe('line one\nline two');
    expect(back[0]!['length']).toBeCloseTo(0.25, 9);
    expect(back[1]!.partNo).toBe('X3');
  });

  it.each([
    ['materialName', 'materialDensity'],
    ['lineMaterialName', 'lineMaterialDensity'],
  ] as const)('S1a-13 gives comma guidance for %s and %s', (nameColumn, densityColumn) => {
    const notes: string[] = [];
    const rows = csvToPresets(`kind,manufacturer,partNo,${nameColumn},${densityColumn}\n`
      + 'parachute,Test,decimal,My mix,"0,067"\nparachute,Test,ambiguous,My mix,"1,850"\n'
      + 'parachute,Test,negative,My mix,"-1,5"\nparachute,Test,zero,My mix,"0,0"\n'
      + 'parachute,Test,valid,My mix,1.5\n', notes);
    expect(notes).toEqual([
      expect.stringMatching(new RegExp(`row 2, decimal: ${densityColumn}.*decimal point.*0\\.067`)),
      expect.stringMatching(new RegExp(`row 3, ambiguous: ${densityColumn}.*could mean 1\\.85 or 1850.*decimal point and no thousands separator`)),
    ]);
    expect(notes.join(' ')).not.toMatch(/remove/i);
    expect(rows.map(row => row.partNo)).toEqual(['negative', 'zero', 'valid']);
    const field = densityColumn === 'materialDensity' ? 'material' : 'lineMaterial';
    expect(rows.slice(0, 2).every(row => Number.isNaN(row[field]?.density))).toBe(true);
    expect(rows[2]?.[field]?.density).toBe(1.5);
  });

  it('round-trips parachute shroud-line material through the CSV', () => {
    const chute: Preset = {
      kind: 'parachute', manufacturer: 'Test', partNo: 'PC-1', description: 'Chute',
      material: { name: 'Ripstop nylon', type: 'SURFACE', density: 0.067 },
      lineMaterial: { name: 'Braided Kevlar', type: 'LINE', density: 0.0018 },
      diameter: 0.45, lineCount: 8, lineLength: 0.5,
    };
    const back = csvToPresets(presetsToCsv([chute]));
    expect(back).toHaveLength(1);
    expect(back[0]!.lineMaterial?.name).toBe('Braided Kevlar');
    expect(back[0]!.lineMaterial?.density).toBeCloseTo(0.0018, 9);
    expect(back[0]!.lineMaterial?.type).toBe('LINE');
  });
});

/**
 * v0.089 — the Composite Warehouse G12 tubes (owner request, 2026-08-31b) and
 * the inner-tube preset gate they exposed.
 */
describe('Composite Warehouse tubes', () => {
  const cw = db.filter((p) => p.manufacturer === 'Composite Warehouse');

  it('all 26 tubes are present, as BodyTube rows', () => {
    expect(cw).toHaveLength(26);
    expect(cw.every((p) => p.kind === 'BodyTube')).toBe(true);
  });

  /**
   * v0.090, Eric's ruling: EVERY row sits at handbook G12, including the four
   * the manufacturer publishes a weight for — all four of those weights imply
   * a density outside any real G12 laminate (2283/1209/1092/965 kg/m³ against
   * a handbook 1850–1940), and anchoring only the 22 unclaimed rows made the
   * catalogue non-monotonic: the 8" tube came out lighter per foot than the
   * smaller 7.5" on an identical 0.095" wall.
   *
   * This is the assertion the previous version of this suite did not have.
   * The old suite could not see a density change at all — it pinned the 4.5"
   * row's claimed weight (unmoved under the old policy) and otherwise only
   * asserted `density > 900`, which 2283, 1900 and 1092 all satisfy.
   */
  it('every row sits at the handbook G12 anchor, claimed or not', () => {
    expect(cw.map((p) => p.material!.density)).toEqual(Array(26).fill(1900));
  });

  it('the four cliffs the published weights created are gone', () => {
    // NOT "monotonic in size" — that would be false and the earlier name for
    // this test said it anyway. Seven of the 25 adjacent pairs still step
    // down, every one where a thinner-walled larger tube follows a thicker
    // smaller one (29 mm -> 38 mm Thin, 4" Thick -> 4.5", 8.25" -> 9"). That
    // is real: a thinner tube weighs less.
    //
    // What the anchor DID fix is the four cliffs at the four published sizes,
    // and that is what this pins — the 8" no longer coming out lighter than
    // the smaller 7.5" on an identical 0.095" wall.
    const perFoot = (p: (typeof cw)[number]) => {
      const ri = (p['insideDiameter'] as number) / 2;
      const ro = (p['outsideDiameter'] as number) / 2;
      return p.material!.density * Math.PI * (ro * ro - ri * ri) * 0.3048;
    };
    const bySize = [...cw].sort(
      (a, b) => (a['outsideDiameter'] as number) - (b['outsideDiameter'] as number));
    const at = (n: string) => perFoot(cw.find((p) => p.partNo === n)!);
    expect(at('8 Inch Airframe')).toBeGreaterThan(at('7.5 Inch Airframe'));
    expect(at('9 Inch Airframe')).toBeGreaterThan(at('8 Inch Airframe'));
    expect(at('11.67 Inch Airframe')).toBeGreaterThan(at('9 Inch Airframe'));
    expect(perFoot(bySize.at(-1)!)).toBeGreaterThan(perFoot(bySize[0]!));
  });

  it('the four published weights are reported, not used as mass', () => {
    const claimed = cw.filter((p) => /Composite Warehouse states/.test(p.description));
    expect(claimed.map((p) => p.partNo).sort()).toEqual(
      ['11.67 Inch Airframe', '4.5 Inch Airframe', '8 Inch Airframe', '9 Inch Airframe']);
    // Each says the figure AND the impossible density it implies, so a reader
    // can see both numbers. 4.5": 13.8 oz/ft would need 2283 kg/m³.
    const t = cw.find((p) => p.partNo === '4.5 Inch Airframe')!;
    expect(t.description).toContain('13.8 oz/ft');
    expect(t.description).toContain('2283 kg/m3');
    // And the row does NOT weigh what the claim says: at 1900 it is lighter.
    const ri = (t['insideDiameter'] as number) / 2;
    const ro = (t['outsideDiameter'] as number) / 2;
    const ozPerFt = (t.material!.density * Math.PI * (ro * ro - ri * ri) * 0.3048) / 0.0283495;
    expect(ozPerFt).toBeCloseTo(11.48, 2);
  });

  it('carries neither length nor mass — the user keeps their cut', () => {
    // No length: CW cuts to order. No mass: a row mass would become an
    // overrideMass freezing one arbitrary length's weight onto the node.
    expect(cw.every((p) => p['length'] === undefined && p.mass === undefined)).toBe(true);
    const patch = presetPatch('bodytube', cw[0]!);
    expect(patch['length']).toBeUndefined();
    expect(patch['overrideMass']).toBeUndefined();
    expect(patch['density']).toBeGreaterThan(900);
  });

  it('an inner tube gets the BodyTube catalogue — desktop\'s own rule', () => {
    expect(KIND_FOR_TYPE['innertube']).toBe('BodyTube');
    // …and a 54 mm motor-mount tube patchs onto an innertube node cleanly.
    const t = cw.find((p) => p.partNo === '54mm Airframe')!;
    const patch = presetPatch('innertube', t);
    expect(patch['outerRadius']).toBeCloseTo((t['outsideDiameter'] as number) / 2, 12);
    expect(patch['thickness']).toBeCloseTo(
      ((t['outsideDiameter'] as number) - (t['insideDiameter'] as number)) / 2, 12);
  });

  it('the eleven motor-mount tubes say so in their descriptions', () => {
    const mmt = cw.filter((p) => p.description.includes('motor-mount tube'));
    expect(mmt).toHaveLength(11);
    // Spot the ones that matter to standard cases.
    for (const name of ['24mm Airframe', '29mm Airframe', '38mm Airframe', '54mm Airframe', '6 Inch MotorMount']) {
      expect(mmt.some((p) => p.partNo === name), name).toBe(true);
    }
  });
});

describe('presetPatch — transition `filled` (ruled 2026-09-03: "Fix it.")', () => {
  const solidNoMass = db.filter((x) => x.kind === 'Transition' && x['filled'] === true && x.mass === undefined);

  it('applies filled:true on a transition exactly as the nose-cone branch always did', () => {
    const p = solidNoMass[0]!;
    const patch = presetPatch('transition', p);
    expect(patch['filled']).toBe(true);
    // No catalogue mass, so the kernel computes it — which is the whole point of the flag.
    expect(patch['overrideMass']).toBeUndefined();
  });

  it('the population the fix moves is hundreds of balsa reducers (314 measured 2026-09-03)', () => {
    // Not pinned exactly — the catalogue regenerates — but a collapse here would
    // mean the `filled` column stopped arriving from the .orc source.
    expect(solidNoMass.length).toBeGreaterThan(250);
  });

  it('a solid balsa reducer weighs like solid balsa in the kernel, not like a 2 mm shell', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    resetEngine();
    // A real-sized part: BalsaMachining's BT-20 V2 tail cone, 41 mm long, 18.7 → 12.3 mm.
    // (A 6 mm nozzle cone is nearly all wall at 2 mm, so its solid/hollow ratio is
    // only 1.5x — measured 2026-09-03 — and would not make the point.)
    const p = solidNoMass.find((x) => x.manufacturer === 'BalsaMachining' && x.partNo === 'BMS20V2B')!;
    expect(p).toBeTruthy();
    // Isolate the body's filled flag. Solid preset shoulders now have their own
    // mass, checked analytically in presetShoulders.test.ts.
    const patch = { ...presetPatch('transition', p), foreShoulderLength: 0, aftShoulderLength: 0 } as Record<string, unknown>;
    const massOf = (children: unknown[]) => {
      const tree = { name: 't', components: [{ type: 'stage', id: 's', children: [
        { type: 'bodytube', id: 'b', length: 0.1, outerRadius: 0.012, thickness: 0.0005, density: 680 },
        ...children,
      ] }] } as unknown as Parameters<typeof engineTree>[0];
      return OrkRocket.buildTree(engineTree(tree)).staticInfo().mass;
    };
    const base = massOf([]);
    const hollow: Record<string, unknown> = { ...patch };
    delete hollow['filled'];
    const solid = massOf([{ type: 'transition', id: 'x', ...patch }]) - base;
    const shell = massOf([{ type: 'transition', id: 'x', ...hollow }]) - base;
    // Measured 2026-09-03: solid 1.013 g, hollow 0.426 g (2.4x). The solid figure
    // sits within a conical-frustum estimate of the ogive body (0.887 g), so
    // `filled` is reaching the kernel and doing what it says.
    expect(shell).toBeGreaterThan(0);
    expect(solid).toBeGreaterThan(shell * 2);
    const r1 = (p['foreOutsideDiameter'] as number) / 2, r2 = (p['aftOutsideDiameter'] as number) / 2;
    const frustum = Math.PI / 3 * (p['length'] as number) * (r1 * r1 + r1 * r2 + r2 * r2) * p.material!.density;
    expect(solid).toBeGreaterThan(frustum * 0.9);
    expect(solid).toBeLessThan(frustum * 1.5);
  }, 60000);
});

describe('presetPatch — a canopy Cd travels with its spill hole (2026-09-03)', () => {
  it('applies both, because the Cd is referenced to the vented area', () => {
    const p = db.find((x) => x.kind === 'Parachute' && x.partNo === 'IFC-084-S')!;
    expect(p, 'IFC-084-S has gone from the database').toBeTruthy();
    const patch = presetPatch('parachute', p);
    expect(patch['cd']).toBe(2.2);
    expect(patch['spillHoleDiameter']).toBeCloseTo(84 * 0.176 * 0.0254, 6);
  });

  it('every Fruity Chutes row patches both or neither — never a bare Cd', () => {
    for (const p of db.filter((x) => x.kind === 'Parachute' && /fruity/i.test(x.manufacturer))) {
      const patch = presetPatch('parachute', p) as Record<string, unknown>;
      expect(typeof patch['cd'], String(p.partNo)).toBe('number');
      expect(typeof patch['spillHoleDiameter'], `${p.partNo} got a Cd with no spill hole`).toBe('number');
    }
  });
});

describe('the launch report states the Cd each device FLEW (2026-09-03b)', () => {
  // Two landing-rate reports in one day came down to "which Cd did that run
  // use?", and neither the results page nor the report could answer it. It now
  // comes off the ENGINE tree — what the kernel was handed — so it stays true
  // even if the design and the flight ever disagree.
  it('reports the flown coefficient, and shows a vent doing its work', async () => {
    const { engineTree, flownRecoveryDevices } = await import('../tree/treeModel.js');
    const tree = { name: 'T', components: [{ type: 'stage', id: 's', children: [
      { type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.05, thickness: 0.001, density: 1800, children: [
        { type: 'parachute', id: 'm', name: 'Main', diameter: 2.1336, cd: 2.2 },
        { type: 'parachute', id: 'd', name: 'Drogue', diameter: 0.6096, cd: 1.5, spillHoleDiameter: 0.12192 },
      ] },
    ] }] } as unknown as Parameters<typeof engineTree>[0];
    const [main, drogue] = flownRecoveryDevices(engineTree(tree));

    // Unvented: what the kernel got IS the design's number.
    // cdAutomatic false: this one was TYPED, so the column prints 2.20 with
    // no "(auto)" beside it (2026-09-21).
    expect(main).toEqual({
      id: 'm', name: 'Main', cd: 2.2, cdNominal: 2.2, cdAutomatic: false, diameter: 2.1336, spillHoleDiameter: null,
    });
    // Vented: the kernel takes the reduction in the coefficient (it has no vent
    // concept), and the pre-vent figure is kept so the report can show both.
    expect(drogue!.cd).toBeCloseTo(1.44, 9);
    expect(drogue!.cdNominal).toBe(1.5);
    expect(drogue!.spillHoleDiameter).toBeCloseTo(0.12192, 9);
  });

  it('retains separate identities for duplicate device names', async () => {
    const { engineTree, flownRecoveryDevices } = await import('../tree/treeModel.js');
    const tree = { name: 'T', components: [{ type: 'stage', id: 's', children: [
      { type: 'bodytube', id: 'b', length: 0.5, outerRadius: 0.05, thickness: 0.001, density: 1800, children: [
        { type: 'parachute', id: 'a', name: 'Chute', diameter: 2.0, cd: 2.2 },
        { type: 'parachute', id: 'b2', name: 'Chute', diameter: 0.5, cd: 0.8 },
        { type: 'parachute', id: 'c', name: 'Other', diameter: 1.0, cd: 1.5 },
      ] },
    ] }] } as unknown as Parameters<typeof engineTree>[0];
    const flown = flownRecoveryDevices(engineTree(tree));
    expect(flown.map(d => [d.id, d.name, d.cd])).toEqual([
      ['a', 'Chute', 2.2], ['b2', 'Chute', 0.8], ['c', 'Other', 1.5],
    ]);
  });
});

describe('presetPatch — the catalogue identity rides with the part (2026-09-03)', () => {
  it('names its manufacturer and part number so a saved file can find the row again', () => {
    const p = db.find((x) => x.kind === 'Parachute')!;
    const patch = presetPatch('parachute', p);
    expect(patch['presetManufacturer']).toBe(p.manufacturer);
    expect(patch['presetPartNo']).toBe(p.partNo);
  });
});

describe("applyPresetLinks — a file's part matched to its catalogue row (ruled 2026-09-03)", () => {
  // The owner's own Wildman .rkt: <PartMfg>Fruity Chutes</PartMfg><PartNo>29185</PartNo>
  // on a chute whose <DragCoefficient> is RockSim's 0.75 "auto" sentinel.
  const mk = (over: Record<string, unknown> = {}): ComponentNode =>
    ({ type: 'parachute', id: 'p1', name: 'Main', diameter: 2.4384, lineCount: 6, ...over }) as ComponentNode;

  it("fills what the file left unset and leaves the file's explicit values alone", () => {
    const node = mk();
    const notes: string[] = [];
    expect(applyPresetLinks([{ node, manufacturer: 'Fruity Chutes', partNo: '29185' }], db, notes)).toBe(1);
    expect(node['cd']).toBe(2.2);                 // unset in the file → the catalogue's
    expect(node['spillHoleDiameter']).toBeGreaterThan(0); // and its spill hole, inseparably
    expect(node['lineCount']).toBe(6);            // the file said 6; the catalogue's does NOT win
    expect(node['diameter']).toBe(2.4384);        // ditto
    expect(node.name).toBe('Main');               // the file's name, not the catalogue's
    expect(node['overrideMass']).toBeUndefined(); // the catalogue never supplies the mass
    expect(node['presetManufacturer']).toBe('Fruity Chutes');
    // 29185 was DROPPED on 2026-09-03 as a duplicate; the link resolves through
    // the surviving row's altPartNos, and stamps THAT row's part number.
    expect(node['presetPartNo']).toBe('IFC-096-N');
    expect(notes[0]).toMatch(/matched the parts catalogue/);
    expect(notes[0]).toMatch(/drag coefficient/);
    // THE CONFLICT MARKER, tier (a) (approved 2026-09-07). The file said 6
    // lines; the IFC-096-N row says otherwise. The file's value STANDS — the
    // precedence ruling is unchanged — and a second sentence says so, once,
    // naming the part and the field. No stored state, nothing to dismiss.
    expect(notes).toHaveLength(2);
    expect(notes[1]).toMatch(/1 of those parts states a value that disagrees with its catalogue row/);
    expect(notes[1]).toMatch(/the file's value was kept/);
    expect(notes[1]).toMatch(/Main: line count/);
    expect(node['lineCount']).toBe(6);
  });

  it('says nothing about a conflict when the file states nothing that disagrees', () => {
    // A file that states only what the catalogue agrees with, or nothing the
    // catalogue carries, gets the one match sentence and no second one — the
    // owner's condition was "warn without nagging".
    const node = mk({ lineCount: undefined });
    const notes: string[] = [];
    expect(applyPresetLinks([{ node, manufacturer: 'Fruity Chutes', partNo: '29185' }], db, notes)).toBe(1);
    expect(notes).toHaveLength(1);
    expect(notes[0]).not.toMatch(/disagrees/);
  });

  it('compares a canopy’s Cd and spill hole only when the file states BOTH', () => {
    // Half a pair against a whole one is not a disagreement about the same
    // fact: a file stating a Cd alone (RockSim's usual case) gets no conflict
    // for the vent it never mentioned. Stating both, at values the catalogue
    // disagrees with, does.
    const half = mk({ lineCount: undefined, cd: 1.5 });
    const n1: string[] = [];
    applyPresetLinks([{ node: half, manufacturer: 'Fruity Chutes', partNo: '29185' }], db, n1);
    expect(n1.some((n) => /disagrees/.test(n))).toBe(false);

    const both = mk({ lineCount: undefined, cd: 1.5, spillHoleDiameter: 0.01 });
    const n2: string[] = [];
    applyPresetLinks([{ node: both, manufacturer: 'Fruity Chutes', partNo: '29185' }], db, n2);
    expect(n2.some((n) => /disagrees/.test(n) && /drag coefficient/.test(n))).toBe(true);
    expect(both['cd']).toBe(1.5); // kept
  });

  it('a dropped duplicate part number still finds its canopy — files outlive catalogue rows', () => {
    // Eric's own 4in WM Extreme.rkt carries <PartNo>29185</PartNo>. Dropping that
    // row must not cost his file its Cd.
    for (const [rockSim, sku] of [['29161', 'CFC-015-N'], ['29184', 'IFC-084-N'], ['29185', 'IFC-096-N']] as const) {
      const node = mk();
      expect(applyPresetLinks([{ node, manufacturer: 'Fruity Chutes', partNo: rockSim }], db, []), rockSim).toBe(1);
      expect(node['presetPartNo'], rockSim).toBe(sku);
      expect(typeof node['cd'], rockSim).toBe('number');
      expect(typeof node['spillHoleDiameter'], rockSim).toBe('number');
    }
  });

  it('matches through the alias table and part-number normalisation', () => {
    const node = mk();
    expect(applyPresetLinks([{ node, manufacturer: 'FRUITY-CHUTES', partNo: ' 29185 ' }], db, [])).toBe(1);
    expect(node['cd']).toBe(2.2);
  });

  it('an unknown part is left exactly as the file had it', () => {
    const node = mk();
    const notes: string[] = [];
    expect(applyPresetLinks([{ node, manufacturer: 'Nobody', partNo: 'X-1' }], db, notes)).toBe(0);
    expect(node['cd']).toBeUndefined();
    expect(node['presetPartNo']).toBeUndefined();
    expect(notes).toHaveLength(0);
  });

  it('does nothing at all without a catalogue', () => {
    const node = mk();
    expect(applyPresetLinks([{ node, manufacturer: 'Fruity Chutes', partNo: '29185' }], undefined, [])).toBe(0);
    expect(node['cd']).toBeUndefined();
  });

  it('a kind with no catalogue (a fin set) is skipped, not mis-matched', () => {
    const node = { type: 'trapezoidfinset', id: 'f', name: 'Fins' } as ComponentNode;
    expect(applyPresetLinks([{ node, manufacturer: 'Fruity Chutes', partNo: '29185' }], db, [])).toBe(0);
  });
});

/**
 * A catalogue engine block gets its OWN diameter, not the airframe's bore.
 *
 * The `engineblock` branch read the row's `outsideDiameter` to compute the wall
 * and then threw the diameter away, so a catalogued thrust ring reached the
 * kernel with an AUTOMATIC outer radius — the parent tube's inner radius —
 * while every other tube-like kind (bodytube / tubecoupler / innertube /
 * launchlug) got `outerRadius` set. Desktop does set it:
 * ThicknessRingComponent.loadFromPreset:21-36 clears outerRadiusAutomatic and
 * writes OD/2 whenever the row has an OUTER_DIAMETER.
 *
 * It was invisible while the bridge applied the wall pre-attach, because the
 * clamp made the part weigh 0 g whatever radius it had. Now that the wall is
 * real, an Apogee CR 10-13 ring hung in a 29 mm mount would weigh the mount's
 * bore instead of its own 12.95 mm.
 */
describe('presetPatch — a catalogue engine block carries its own outer radius', () => {
  const rows = db.filter((x) => x.kind === 'EngineBlock'
    && numOpt(x, 'outsideDiameter') !== undefined && numOpt(x, 'insideDiameter') !== undefined);

  it('is a populated catalogue, so the assertions below mean something', () => {
    expect(rows.length).toBeGreaterThan(20);
  });

  it('applies outerRadius = OD/2, exactly as the tube-coupler branch does', () => {
    const p = rows.find((x) => x.partNo === '13021') ?? rows[0]!;
    const patch = presetPatch('engineblock', p) as Record<string, unknown>;
    expect(patch['outerRadius']).toBeCloseTo((p['outsideDiameter'] as number) / 2, 12);
    // The wall it always applied stays exactly as it was.
    expect(patch['thickness']).toBeCloseTo(
      ((p['outsideDiameter'] as number) - (p['insideDiameter'] as number)) / 2, 12);
  });

  it('does it for every catalogued ring, not just the one spot-checked', () => {
    for (const p of rows) {
      const patch = presetPatch('engineblock', p) as Record<string, unknown>;
      expect(patch['outerRadius'], p.partNo).toBeCloseTo((p['outsideDiameter'] as number) / 2, 12);
    }
  });

  it('leaves a row with no outside diameter alone rather than writing zero', () => {
    const bare = { kind: 'EngineBlock', manufacturer: 'T', partNo: 'X', description: '',
      length: 0.005 } as unknown as Preset;
    const patch = presetPatch('engineblock', bare) as Record<string, unknown>;
    expect(patch['outerRadius']).toBeUndefined();
    expect(patch['length']).toBeCloseTo(0.005, 12);
  });
});

describe('presetPatch — catalogue centering rings and bulkheads carry their own radii (S7c-1)', () => {
  const ringRows = db.filter((x) => x.kind === 'CenteringRing'
    && numOpt(x, 'outsideDiameter') !== undefined && numOpt(x, 'insideDiameter') !== undefined);
  const bulkheadRows = db.filter((x) => x.kind === 'BulkHead'
    && numOpt(x, 'outsideDiameter') !== undefined);

  it('is a populated catalogue for both centering rings and bulkheads', () => {
    expect(ringRows.length).toBeGreaterThan(20);
    expect(bulkheadRows.length).toBeGreaterThan(10);
  });

  it('applies outerRadius = OD/2 and innerRadius = ID/2 for every catalogued centering ring, and outerRadius = OD/2 for every bulkhead', () => {
    for (const p of ringRows) {
      const patch = presetPatch('centeringring', p) as Record<string, unknown>;
      if ((p['insideDiameter'] as number) < (p['outsideDiameter'] as number)) {
        expect(patch['outerRadius'], p.partNo).toBeCloseTo((p['outsideDiameter'] as number) / 2, 12);
        expect(patch['innerRadius'], p.partNo).toBeCloseTo((p['insideDiameter'] as number) / 2, 12);
      } else {
        expect(patch).not.toHaveProperty('outerRadius');
        expect(patch).not.toHaveProperty('innerRadius');
      }
    }
    for (const p of bulkheadRows) {
      const patch = presetPatch('bulkhead', p) as Record<string, unknown>;
      expect(patch['outerRadius'], p.partNo).toBeCloseTo((p['outsideDiameter'] as number) / 2, 12);
      expect(patch['innerRadius'], p.partNo).toBeUndefined();
    }
  });

  it('picking a ring over stored radii updates ringOuterRadius and centeringRingBore, and flags differing radii via catalogueDifferences', () => {
    const cr = ringRows.find((x) => x.partNo === 'CR5060-W') ?? ringRows[0]!;
    const wantOuter = (cr['outsideDiameter'] as number) / 2;
    const wantInner = (cr['insideDiameter'] as number) / 2;
    const imported: ComponentNode = {
      type: 'centeringring', id: 'cr1', length: 0.003175, outerRadius: 0.030, innerRadius: 0.019,
    };
    const picked: ComponentNode = { ...imported, ...presetPatch('centeringring', cr, { node: imported, presets: db }) };
    const ctx = { parentInnerRadius: 0.03245, mountOuterRadius: 0.019 };
    const outer = ringOuterRadius(picked, ctx);
    expect(outer).toEqual({ r: wantOuter, assumed: false });
    expect(centeringRingBore(picked, ctx, outer.r)).toBeCloseTo(wantInner, 12);
    expect(catalogueDifferences(picked, cr)).toEqual([]);
    const mismatched = { ...picked, outerRadius: 0.030, innerRadius: 0.019 };
    expect(catalogueDifferences(mismatched, cr).map((d) => d.key)).toEqual(['outerRadius', 'innerRadius']);
  });
});

/**
 * The pair rule, at the IMPORT boundary (critic-2, 2026-09-04).
 *
 * `presetPatch` has written `cd` and `spillHoleDiameter` together since the
 * 2026-09-03 ruling, but `applyPresetLinks` then applied the patch key by key
 * under an independent `node[key] === undefined` gate — so a file that stated
 * one half of the pair took the catalogue's other half. Fruity Chutes CFC-015-N
 * is the worked case: a 15 in canopy whose maker's Cd 1.5 is measured against
 * their own 3 in (20 %) vent.
 */
describe('applyPresetLinks — the canopy Cd and its spill hole move together', () => {
  const CFC15 = { manufacturer: 'Fruity Chutes', partNo: 'CFC-015-N' };
  const row = db.find((p) => p.kind === 'Parachute' && p.partNo === CFC15.partNo)!;
  const chute = (over: Record<string, unknown> = {}): ComponentNode =>
    ({ type: 'parachute', id: 'p1', name: 'Main', diameter: 0.381, ...over }) as ComponentNode;

  it('the catalogue row this rests on is still a vented one', () => {
    expect(row, 'CFC-015-N has gone from the database').toBeTruthy();
    expect(row['dragCoefficient']).toBe(1.5);
    // 3 in vent on a 15 in canopy — the worst ratio in the catalogue, 0.20.
    expect((row['spillHoleDiameter'] as number) / (row['diameter'] as number)).toBeCloseTo(0.2, 6);
  });

  it('takes BOTH when the file states neither, and names both in the note', () => {
    const node = chute();
    const notes: string[] = [];
    expect(applyPresetLinks([{ node, ...CFC15 }], db, notes)).toBe(1);
    expect(node['cd']).toBe(1.5);
    expect(node['spillHoleDiameter']).toBeCloseTo(0.0762, 9);
    expect(notes[0]).toMatch(/drag coefficient/);
    expect(notes[0]).toMatch(/spill hole/);
  });

  it('takes NEITHER when the file states its own vent — the 3.1 % CdA error', () => {
    // The author typed a 1.5 in vent on the 15 in canopy. Taking the maker's
    // Cd (measured against their 20 % vent) onto that 10 % vent applied a
    // factor of 0.99 where 0.96 was meant.
    const node = chute({ spillHoleDiameter: 0.0381 });
    const notes: string[] = [];
    expect(applyPresetLinks([{ node, ...CFC15 }], db, notes)).toBe(1);
    expect(node['cd'], 'took a Cd referenced to a vent the file does not have').toBeUndefined();
    expect(node['spillHoleDiameter']).toBe(0.0381);   // the file's own, untouched
    expect(notes[0]).toMatch(/left the catalogue’s drag coefficient and spill hole out/);
    // The size of the error the refusal avoids, stated so it cannot be argued
    // away as rounding: 0.99 / 0.96 on Cd·A, and sqrt of that on descent rate.
    const bad = 1.5 * (1 - 0.1 ** 2);
    const good = 1.5 * (1 - 0.2 ** 2);
    expect(bad / good).toBeCloseTo(1.03125, 5);
    expect(Math.sqrt(good / bad)).toBeCloseTo(0.98473, 5);
  });

  it('takes NEITHER in reverse — the catalogue vent never lands on a file-stated Cd', () => {
    const node = chute({ cd: 0.97 });
    expect(applyPresetLinks([{ node, ...CFC15 }], db, [])).toBe(1);
    expect(node['cd']).toBe(0.97);
    expect(node['spillHoleDiameter'],
      'grafted the maker’s vent onto a Cd that was never measured against it').toBeUndefined();
  });

  it('an UNVENTED catalogue row is a whole fact and still supplies its Cd', () => {
    // 188 of the catalogue's parachutes publish a Cd and no vent; refusing
    // those would drop a real 0.97 back to the kernel's 0.8 for nothing.
    const unvented = db.find((p) => {
      const vent = p['spillHoleDiameter'];
      return p.kind === 'Parachute'
        && typeof p['dragCoefficient'] === 'number' && (p['dragCoefficient'] as number) > 0
        && !(typeof vent === 'number' && vent > 0);
    })!;
    expect(unvented).toBeTruthy();
    const node = chute();
    expect(applyPresetLinks([{
      node, manufacturer: unvented.manufacturer, partNo: unvented.partNo,
    }], db, [])).toBe(1);
    expect(node['cd']).toBe(unvented['dragCoefficient']);
    expect(node['spillHoleDiameter']).toBeUndefined();
  });

  it('the rest of the catalogue row still fills normally around the pair', () => {
    const node = chute({ spillHoleDiameter: 0.0381 });
    applyPresetLinks([{ node, ...CFC15 }], db, []);
    expect(node['lineCount']).toBe(8);
    expect(node['presetPartNo']).toBe('CFC-015-N');
  });
});

describe('csvToPresets — a blank cell is blank, whatever whitespace is in it', () => {
  it('does not turn a space into the number zero', () => {
    // `Number(' ') === 0` and `' ' !== ''`, so an untrimmed guard stored a
    // spreadsheet's leftover space as a real 0 — a zero mass, a zero diameter.
    const csv = 'kind,manufacturer,partNo,description,mass,length,outsideDiameter\n'
      + 'BodyTube,Custom,BT-X,test, ,  ,0.0254\n';
    const [p] = csvToPresets(csv);
    expect(p!.mass).toBeUndefined();
    expect(p!['length']).toBeUndefined();
    expect(p!['outsideDiameter']).toBe(0.0254);
  });

  it('still reads a padded number as that number', () => {
    const csv = 'kind,manufacturer,partNo,description,mass\nBodyTube,Custom,BT-X,test, 0.012 \n';
    expect(csvToPresets(csv)[0]!.mass).toBe(0.012);
  });

  it('gives a material from a file with no name COLUMN an empty name, never undefined', () => {
    // Audit 2026-09-22: `name: undefined` made PresetPicker's soundness check
    // throw on `.trim()`, failing the whole import without naming a row.
    const csv = 'kind,manufacturer,partNo,description,materialDensity,lineMaterialDensity\n'
      + 'Parachute,Custom,CH-1,test,50,0.002\n';
    const [p] = csvToPresets(csv);
    expect(p!.material?.name).toBe('');
    expect(p!.lineMaterial?.name).toBe('');
  });

  it('a literal zero mass never becomes an overrideMass of zero', () => {
    // A component that contributes no mass at all, silently, while every other
    // field looks right is a CG and stability-margin error nobody can see.
    const p = { kind: 'NoseCone', manufacturer: 'Custom', partNo: 'X', description: '',
      mass: 0 } as Preset;
    expect((presetPatch('nosecone', p) as Record<string, unknown>)['overrideMass']).toBeUndefined();
    expect((presetPatch('nosecone', { ...p, mass: 0.01 }) as Record<string, unknown>)['overrideMass'])
      .toBe(0.01);
  });
});

/**
 * The custom-preset CSV round trip (his 18 September item 28), fixed
 * 2026-09-21. Four defects, three of them silent: a lower-case kind imported
 * and then appeared in no picker; a blank material type made a canopy BULK and
 * threw its fabric weight away; a material name with no density skipped the
 * material block and imported as a clean success; and a parachute's packed
 * size had no columns at all, so an exported canopy came back unable to be
 * fit-checked against the airframe it came out of.
 */
describe('preset CSV round trip', () => {
  const HEAD = 'kind,manufacturer,partNo,description,materialName,materialType,'
    + 'materialDensity,diameter,packedDiameter,packedLength';
  const csvOf = (row: string) => `${HEAD}\n${row}`;

  it('canonicalises a lower-case kind, so the row reaches its picker', () => {
    const [p] = csvToPresets(csvOf('parachute,Acme,X1,Chute,Ripstop,,0.067,0.6,0.05,0.12'));
    expect(p!.kind).toBe('Parachute');
  });

  it('skips an unsupported kind and names the affected CSV row', () => {
    const notes: string[] = [];
    expect(csvToPresets(csvOf('\nWidget,Acme,X1,Thing,,,,,,'), notes)).toEqual([]);
    expect(notes).toEqual([expect.stringMatching(/row 3.*X1.*unsupported kind Widget.*skipped/)]);
  });

  it('ignores repeated headers for extra columns it does not read', () => {
    expect(csvToPresets('kind,partNo,extra,extra\nBodyTube,T,left,right\n'))
      .toEqual([{ kind: 'BodyTube', partNo: 'T', manufacturer: 'Custom', description: '' }]);
  });

  it('gives a canopy SURFACE material when the type cell is blank', () => {
    // BULK on a parachute threw the fabric weight away and wrote a
    // meaningless bulk density onto the part instead.
    const [p] = csvToPresets(csvOf('Parachute,Acme,X1,Chute,Ripstop,,0.067,0.6,0.05,0.12'));
    expect(p!.material!.type).toBe('SURFACE');
  });

  it('still gives a body tube BULK', () => {
    const [p] = csvToPresets(csvOf('BodyTube,Acme,BT-50,Tube,Kraft,,680,0.024,,'));
    expect(p!.material!.type).toBe('BULK');
  });

  it('keeps an explicit material type over the derived one', () => {
    const [p] = csvToPresets(csvOf('Parachute,Acme,X1,Chute,Ripstop,BULK,0.067,0.6,,'));
    expect(p!.material!.type).toBe('BULK');
  });

  it('carries a half-filled material through so the picker can REFUSE it', () => {
    // The old `&&` skipped the block entirely: the row imported clean and the
    // part kept its old weight under a new material's name.
    const [named] = csvToPresets(csvOf('BodyTube,Acme,BT-50,Tube,Kraft,BULK,,0.024,,'));
    expect(named!.material).toBeDefined();
    expect(named!.material!.density).toBeNaN();
    const [numbered] = csvToPresets(csvOf('BodyTube,Acme,BT-51,Tube,,BULK,680,0.024,,'));
    expect(numbered!.material).toBeDefined();
    expect(numbered!.material!.name).toBe('');
  });

  it('round-trips a canopy packed size', () => {
    const csv = presetsToCsv([{
      kind: 'Parachute', manufacturer: 'Acme', partNo: 'X1', description: 'Chute',
      diameter: 0.6, packedDiameter: 0.05, packedLength: 0.12,
    } as never]);
    expect(csv.split('\n')[0]).toContain('packedDiameter');
    const [back] = csvToPresets(csv);
    expect(back!['packedDiameter']).toBeCloseTo(0.05, 12);
    expect(back!['packedLength']).toBeCloseTo(0.12, 12);
  });

  /**
   * A SPREADSHEET'S TRUE IS TRUE (audit 2026-09-30). A spreadsheet saves a
   * `true` cell back as `TRUE` (Excel does), and the reader took only the
   * lower-case word, so every solid part in an edited export came back hollow.
   * 653 solid nose cones and 314 solid transitions in the catalogue carry no
   * catalogue mass, so what they weigh is their geometry, solid or shell.
   * Measured 2026-10-01 on the first of each: a BNC80S balsa nose, 34.78 g
   * solid and 4.95 g as the default shell; a BMS20V2B balsa tail cone, 1.01 g
   * and 0.43 g.
   */
  it('reads a spreadsheet’s TRUE as solid, however it is cased or padded', () => {
    const solid = (kind: string) => db.find(({ kind: partKind, filled, mass }) => partKind === kind && filled === true
      && !(typeof mass === 'number' && mass > 0))!;
    const [nose, tail] = [solid('NoseCone'), solid('Transition')];
    // What the spreadsheet writes back: the boolean column upper-cased, every other cell as it was.
    const resaved = presetsToCsv([nose, tail]).replace(/,true,/g, ',TRUE,');
    expect(resaved.match(/,TRUE,/g)).toHaveLength(2);
    const [n, t] = csvToPresets(resaved);
    expect(presetPatch('nosecone', n!)['filled']).toBe(true);
    expect(presetPatch('transition', t!)['filled']).toBe(true);
    const filledOf = (cell: string) =>
      csvToPresets(`kind,manufacturer,partNo,description,filled\nNoseCone,Acme,N1,Nose,${cell}\n`)[0]!['filled'];
    for (const cell of ['TRUE', 'True', ' true ', 'true']) expect(filledOf(cell), JSON.stringify(cell)).toBe(true);
    for (const cell of ['FALSE', 'false', '', ' ']) expect(filledOf(cell), JSON.stringify(cell)).toBeUndefined();
  });

  it('reads a typed material type whatever its case, so a canopy keeps its fabric weight', () => {
    // A lower-case `surface` passed the picker's soundness check and then
    // wrote no surface density: the canopy flew weightless.
    const [chute] = csvToPresets(csvOf('Parachute,Acme,X1,Chute,Ripstop,surface,0.067,0.6,0.05,0.12'));
    expect(chute!.material!.type).toBe('SURFACE');
    expect(presetPatch('parachute', chute!)['surfaceDensity']).toBe(0.067);
    // And a `bulk` one applied no density to a tube.
    const [tube] = csvToPresets(csvOf('BodyTube,Acme,BT-50,Tube,Kraft, bulk ,680,0.024,,'));
    expect(tube!.material!.type).toBe('BULK');
    expect(presetPatch('bodytube', tube!)['density']).toBe(680);
    // A cell holding only a space is blank: the kind decides, as for an empty cell.
    const [spaced] = csvToPresets(csvOf('Parachute,Acme,X2,Chute,Ripstop, ,0.067,0.6,,'));
    expect(spaced!.material!.type).toBe('SURFACE');
  });

  it('reads a typed shape trimmed: a padded cell keeps its shape, a lone space is blank', () => {
    // The kernel reads any shape name it does not know as an ogive, so a
    // padded `conical ` flew a different nose, and a cell holding only a space
    // changed the part's shape on a pick where an empty cell leaves it alone.
    const head = 'kind,manufacturer,partNo,description,length,outsideDiameter,shape\n';
    const [padded] = csvToPresets(`${head}NoseCone,Acme,N1,Nose,0.1,0.025, Conical \n`);
    expect(presetPatch('nosecone', padded!)['shape']).toBe('conical');
    const [spaced] = csvToPresets(`${head}NoseCone,Acme,N2,Nose,0.1,0.025, \n`);
    expect(spaced!['shape']).toBeUndefined();
    expect('shape' in presetPatch('nosecone', spaced!)).toBe(false);
  });
});

/**
 * Two catalogue picks in a row (audit 2026-09-22, HIGH). `presetPatch` is
 * MERGED over the node, so until this fix a field the second row lacked kept
 * whatever the first row had put there. Measured through the kernel before the
 * fix: Fruity Chutes IFC-030-S then Apogee 29093 flew a Cd of 2.09 (the Fruity
 * Chutes rating over its own vent, on the Apogee canopy) and landed at 1.14 m/s
 * where the same canopy picked fresh lands at 1.84; an Apogee 19490 thin-wall
 * nose picked after a solid cone weighed 975.8 g instead of 86.5 g.
 */
describe('presetPatch describes the whole part — a second pick keeps nothing of the first', () => {
  const row = (kind: string, pn: string) => {
    const p = db.find((x) => x.kind === kind && x.partNo === pn);
    expect(p, `${kind} ${pn} has gone from the database`).toBeTruthy();
    return p!;
  };
  /** A pick the way PresetPicker makes one: the node it replaces and the catalogue it shows. */
  const pick = (node: ComponentNode, p: Preset): ComponentNode =>
    ({ ...node, ...presetPatch(node.type, p, { node, presets: db }) }) as ComponentNode;
  const fresh = (type: ComponentNode['type'], p: Preset) => pick({ type, id: 'x' } as ComponentNode, p);

  it('IFC-030-S then Apogee 29093: the Apogee canopy flies the default Cd with no vent', () => {
    const ifc = row('Parachute', 'IFC-030-S');
    const apogee = row('Parachute', '29093');
    expect(apogee['dragCoefficient']).toBeUndefined(); // the premise: a row with no rated Cd
    const first = fresh('parachute', ifc);
    expect(first['cd']).toBe(2.2);
    expect(first['spillHoleDiameter']).toBeGreaterThan(0);
    const second = pick(first, apogee);
    // Exactly what picking 29093 on a fresh canopy gives — nothing of IFC-030-S.
    const direct = fresh('parachute', apogee);
    for (const k of ['cd', 'spillHoleDiameter', 'lineCount', 'lineLength', 'overrideMass',
      'surfaceDensity', 'lineDensity', 'diameter']) {
      expect(second[k], k).toEqual(direct[k]);
    }
    expect(second['cd']).toBeUndefined();
    expect(second['spillHoleDiameter']).toBeUndefined();
  });

  it('the Cd and its vent still move together — a vented row after an unvented one takes both', () => {
    const ifc = row('Parachute', 'IFC-030-S');
    const second = pick(fresh('parachute', row('Parachute', '29093')), ifc);
    expect(second['cd']).toBe(2.2);
    expect(second['spillHoleDiameter']).toBeCloseTo(ifc['spillHoleDiameter'] as number, 12);
  });

  it('line data and materials the second row lacks go back to the defaults', () => {
    const noLine = db.find((x) => x.kind === 'Parachute' && !x.lineMaterial);
    expect(noLine, 'no canopy row without a line material left to test with').toBeTruthy();
    const second = pick(fresh('parachute', row('Parachute', 'IFC-030-S')), noLine!);
    expect(second['lineMaterialName']).toBeUndefined();
    expect(second['lineDensity']).toBeUndefined();
  });

  it('a row with no mass clears the previous part’s catalogue mass', () => {
    const massed = db.find((x) => x.kind === 'NoseCone' && numOpt(x, 'mass') !== undefined)!;
    const unmassed = row('NoseCone', '19490');
    expect(unmassed.mass).toBeUndefined();
    const first = { ...fresh('nosecone', massed), overrideSubcomponentsMass: true } as ComponentNode;
    expect(first['overrideMass']).toBe(massed.mass);
    const second = pick(first, unmassed);
    expect(second['overrideMass']).toBeUndefined();
    expect(second['overrideSubcomponentsMass']).toBeUndefined();
  });

  /**
   * DETACH IS NOT A WEIGHING (wave 3 verifier). Detach unlinks a part and keeps
   * every value it has, its catalogue mass included, but that mass is still
   * the old part's catalogue weight, which a pick owes a clear of. Measured:
   * Apogee 10063 (5.8 g), Detach, then Always Ready Rocketry BT_1.15_12_MMT (no
   * catalogue mass), and the new tube flew 5.8 g whatever its length, where the
   * same re-pick without Detach cleared it.
   */
  it('a row with no mass clears a catalogue mass that Detach left on the part', () => {
    const tube = row('BodyTube', '10063');
    const noMass = row('BodyTube', 'BT_1.15_12_MMT');
    expect(noMass.mass).toBeUndefined();
    const detached = { ...fresh('bodytube', tube), ...detachPatch() } as ComponentNode;
    expect(detached['overrideMass']).toBe(tube.mass); // Detach keeps every value
    expect(detached['presetPartNo']).toBeUndefined();
    expect(pick(detached, noMass)['overrideMass']).toBeUndefined();
    // Re-weighed after Detach, the figure is the user's and stays …
    const weighed = { ...detached, overrideMass: 0.0071 } as ComponentNode;
    expect(pick(weighed, noMass)['overrideMass']).toBe(0.0071);
    // … and so does one on a part renamed after Detach: with the link gone,
    // the name the pick gave it is the only sign of which row it was.
    const renamed = { ...detached, name: 'Booster airframe' } as ComponentNode;
    expect(pick(renamed, noMass)['overrideMass']).toBe(tube.mass);
  });

  /**
   * Review of the audit 2026-09-22 fix: it cleared EVERY override on a row with
   * no mass, so a weight the user typed went with the old part's catalogue
   * mass — on 1,197 of the 1,308 body-tube rows. Desktop never touches the mass
   * of anything but a parachute on a preset load; the app clears only the
   * catalogue mass it wrote itself.
   */
  it('a mass the user typed survives a pick of a part with none — desktop keeps it too', () => {
    const noMassTube = db.find((x) => x.kind === 'BodyTube' && x.mass === undefined)!;
    const weighed = { type: 'bodytube', id: 'b', overrideMass: 0.25, overrideSubcomponentsMass: true } as ComponentNode;
    const after = pick(weighed, noMassTube);
    expect(after['overrideMass']).toBe(0.25);
    expect(after['overrideSubcomponentsMass']).toBe(true);
    // Linked to a massed row, but not at that row's mass: the user retyped it.
    const massed = db.find((x) => x.kind === 'NoseCone' && numOpt(x, 'mass') !== undefined)!;
    const retyped = { ...fresh('nosecone', massed), overrideMass: massed.mass! * 1.3 } as ComponentNode;
    expect(pick(retyped, row('NoseCone', '19490'))['overrideMass']).toBeCloseTo(massed.mass! * 1.3, 12);
  });

  it('a parachute goes back to its computed mass on a row with none, as desktop’s does', () => {
    const noMass = db.find((x) => x.kind === 'Parachute' && x.mass === undefined)!;
    const typed = { type: 'parachute', id: 'p', overrideMass: 0.045 } as ComponentNode;
    expect(pick(typed, noMass)['overrideMass']).toBeUndefined();
  });

  it('a catalogue mass is never a subtree’s mass, and never replaces an assembly the user weighed', () => {
    const tube = row('BodyTube', '10063');
    expect(tube.mass).toBeGreaterThan(0);
    // The flag riding on the PREVIOUS part's catalogue mass (the state the
    // unfixed patch left): the new part's mass lands and the flag goes, or the
    // tube's 5.8 g would be the weight of everything under it.
    const prevTube = db.find((x) => x.kind === 'BodyTube' && numOpt(x, 'mass') !== undefined && x.partNo !== '10063')!;
    const flagged = { ...fresh('bodytube', prevTube), overrideSubcomponentsMass: true } as ComponentNode;
    const next = pick(flagged, tube);
    expect(next['overrideMass']).toBe(tube.mass);
    expect(next['overrideSubcomponentsMass']).toBeUndefined();
    // A section the user weighed as a whole keeps their figure.
    const section = { type: 'bodytube', id: 'b', overrideMass: 0.25, overrideSubcomponentsMass: true } as ComponentNode;
    const kept = pick(section, tube);
    expect(kept['overrideMass']).toBe(0.25);
    expect(kept['overrideSubcomponentsMass']).toBe(true);
    // With nothing to go on, the patch still never leaves the flag under a catalogue mass.
    const bare = presetPatch('bodytube', tube);
    expect('overrideSubcomponentsMass' in bare && bare['overrideSubcomponentsMass'] === undefined).toBe(true);
  });

  it('holdsCatalogueMass: the linked row’s own mass, through an alternate part number, to 0.01 %', () => {
    const massed = db.find((x) => x.kind === 'NoseCone' && numOpt(x, 'mass') !== undefined)!;
    const linked = fresh('nosecone', massed);
    expect(holdsCatalogueMass(linked, db)).toBe(true);
    expect(holdsCatalogueMass({ ...linked, overrideMass: massed.mass! * (1 + 5e-5) } as ComponentNode, db)).toBe(true);
    expect(holdsCatalogueMass({ ...linked, overrideMass: massed.mass! * 1.01 } as ComponentNode, db)).toBe(false);
    expect(holdsCatalogueMass({ type: 'nosecone', id: 'n', overrideMass: massed.mass } as ComponentNode, db)).toBe(false);
    const alt = db.find((x) => Array.isArray(x['altPartNos']) && numOpt(x, 'mass') !== undefined
      && KIND_FOR_TYPE.parachute === x.kind)!;
    expect(alt, 'no massed canopy with an alternate part number left to test with').toBeTruthy();
    const viaAlt = {
      type: 'parachute', id: 'p', overrideMass: alt.mass,
      presetManufacturer: alt.manufacturer, presetPartNo: (alt['altPartNos'] as string[])[0],
    } as ComponentNode;
    expect(holdsCatalogueMass(viaAlt, db)).toBe(true);
  });

  it('a hollow row after a solid one is hollow: `filled` is written either way', () => {
    const solid = db.find((x) => x.kind === 'NoseCone' && x['filled'] === true && x.mass === undefined)!;
    expect(pick(fresh('nosecone', solid), row('NoseCone', '19490'))['filled']).toBe(false);
    const solidTr = db.find((x) => x.kind === 'Transition' && x['filled'] === true)!;
    const hollowTr = db.find((x) => x.kind === 'Transition' && x['filled'] !== true)!;
    expect(pick(fresh('transition', solidTr), hollowTr)['filled']).toBe(false);
  });

  it('a named shape brings its own default parameter, as desktop’s loadFromPreset does', () => {
    const cone = { type: 'nosecone', id: 'n', shape: 'power', shapeParameter: 0.5 } as ComponentNode;
    const second = pick(cone, row('NoseCone', '19490'));
    expect(second['shape']).toBe('ogive');
    expect(second['shapeParameter']).toBeUndefined();
    const tr = { type: 'transition', id: 't', shape: 'haack', shapeParameter: 0.33, clipped: false } as ComponentNode;
    const tr2 = pick(tr, db.find((x) => x.kind === 'Transition')!);
    expect(tr2['shapeParameter']).toBeUndefined();
    expect(tr2['clipped']).toBeUndefined();
  });

  it('the 19490 body weighs as a thin wall after a solid cone, through the kernel', async () => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    const { engineTree } = await import('../tree/treeModel.js');
    resetEngine();
    const solid = db.find((x) => x.kind === 'NoseCone' && x['filled'] === true && x.mass === undefined
      && Math.abs((x['outsideDiameter'] as number) - 0.0762) < 0.002)!;
    const massOf = (n: ComponentNode) => OrkRocket.buildTree(engineTree({
      // Desktop leaves shoulder thickness alone on a hollow pick, so compare
      // bodies only; the retained shoulder is covered in presetShoulders.test.ts.
      name: 't', components: [{ type: 'stage', id: 's', children: [{ ...n, shoulderLength: 0 }] } as ComponentNode],
    })).staticInfo().mass;
    const twice = massOf(pick(fresh('nosecone', solid), row('NoseCone', '19490')));
    const once = massOf(fresh('nosecone', row('NoseCone', '19490')));
    // Measured 2026-09-22: 86.5 g either way (975.8 g after the solid cone before the fix).
    expect(twice).toBeCloseTo(once, 9);
    expect(twice).toBeLessThan(0.1);
  }, 60000);

  it('a catalogue LINK on import still only fills — the clears never erase a file value', () => {
    // applyPresetLinks feeds on the same patch; an undefined entry must be a
    // no-op there, or linking a no-Cd row would wipe the Cd a file stated.
    const node = { type: 'parachute', id: 'p', name: 'Main', cd: 1.3, lineCount: 8 } as ComponentNode;
    applyPresetLinks([{ node, manufacturer: 'Apogee', partNo: '29093' }], db, []);
    expect(node['cd']).toBe(1.3);
    expect(node['lineCount']).toBe(8);
    expect('spillHoleDiameter' in node).toBe(false);
  });
});

/**
 * A stated wall thickness is a statement that the part is HOLLOW (audit
 * 2026-09-22). The .ork reader marks a hollow nose only by its numeric
 * <thickness> (desktop's setThickness clears `filled`), so "filled is unset" on
 * such a node is not "the file left it unset" — and the catalogue's
 * `filled: true` used to land on it: 96.1 g → 377.2 g, measured on the desktop
 * fixture rocksimTestRocket1.rkt's nose re-badged as Madcow's 2.6" fiberglass
 * cone with its known mass switched off.
 */
describe('applyPresetLinks never makes a hollow part solid', () => {
  const madcow = () => {
    const p = db.find((x) => x.kind === 'NoseCone' && x.manufacturer === 'Madcow'
      && x['filled'] === true && /2\.6" Fiberglass/.test(x.partNo));
    expect(p, 'the filled Madcow 2.6" cone has gone from the database').toBeTruthy();
    return p!;
  };

  it('an .ork-shaped hollow nose (thickness stated, filled unset) stays hollow, and the note says so', () => {
    const row = madcow();
    const node = { type: 'nosecone', id: 'n', name: 'Nose', thickness: 0.002 } as ComponentNode;
    const notes: string[] = [];
    expect(applyPresetLinks([{ node, manufacturer: row.manufacturer, partNo: row.partNo }], db, notes)).toBe(1);
    expect(node['filled']).toBeUndefined();
    expect(notes[0]).not.toMatch(/took[^;]*solid/);
    // A disagreement about the same fact, so the conflict marker names it.
    expect(notes.some((n) => /disagrees/.test(n) && /Nose: [^;]*solid/.test(n))).toBe(true);
  });

  it('a node with neither a wall nor a flag still takes the catalogue’s solid', () => {
    const row = madcow();
    const node = { type: 'nosecone', id: 'n', name: 'Nose' } as ComponentNode;
    applyPresetLinks([{ node, manufacturer: row.manufacturer, partNo: row.partNo }], db, []);
    expect(node['filled']).toBe(true);
  });

  it('a hollow row never writes `filled: false` onto an unset node, and never notes it', () => {
    const hollow = db.find((x) => x.kind === 'NoseCone' && x.partNo === '19490')!;
    const node = { type: 'nosecone', id: 'n', name: 'Nose' } as ComponentNode;
    const notes: string[] = [];
    applyPresetLinks([{ node, manufacturer: hollow.manufacturer, partNo: hollow.partNo }], db, notes);
    expect('filled' in node).toBe(false);
    expect(notes[0]).not.toMatch(/solid/);
  });
});

/**
 * THE CONFLICT MARKER, tiers (b) and (c) (approved 2026-09-07; design in
 * docs/testing/response-2026-09-03b.md §3). `catalogueDifferences` is what the
 * property panel's ≠ chips and Catalogue line are drawn from, and the one
 * table under it (`catalogueField`) is the one tier (a)'s import note reads, so
 * the note and the chips cannot disagree about what counts as a difference.
 */
describe('the conflict marker — one table, per-field thresholds', () => {
  /** A synthetic vented canopy, so every threshold below is measured against known figures. */
  const CHUTE: Preset = {
    kind: 'Parachute', manufacturer: 'Test Chutes', partNo: 'TC-36', description: '36 in',
    diameter: 0.9144, dragCoefficient: 1.5, spillHoleDiameter: 0.0762, lineCount: 12, lineLength: 0.9144,
    material: { name: 'Ripstop nylon', type: 'SURFACE', density: 0.067 },
    lineMaterial: { name: 'Nylon line', type: 'LINE', density: 0.002 },
  };
  /** The same canopy with a catalogued weight, which a pick writes as the mass override. */
  const WEIGHED: Preset = { ...CHUTE, partNo: 'TC-36W', mass: 0.1 };
  /** The node a pick of `row` leaves — then edited per test. */
  const picked = (over: Record<string, unknown> = {}, row: Preset = CHUTE): ComponentNode => ({
    type: 'parachute', id: 'p', name: 'Main',
    ...(presetPatch('parachute', row) as Record<string, unknown>), ...over,
  }) as ComponentNode;
  const keys = (node: ComponentNode, row: Preset = CHUTE) => catalogueDifferences(node, row).map((d) => d.key);

  it('names every field a pick can write, so no raw key ever reaches a sentence', () => {
    // The mechanism behind the plain words. Tier (a) shipped a FIELD_WORDS list
    // that lacked a transition's four shoulder keys, and the import note for
    // the corpus file 2,4-D.rkt printed "foreShoulderRadius, foreShoulderLength,
    // aftShoulderRadius, aftShoulderLength" to a user. Every key presetPatch
    // writes, for every catalogue row and every type that consumes its kind,
    // must have words and a stated rule (compared, or deliberately not).
    const typesFor = new Map<string, string[]>();
    for (const [type, kind] of Object.entries(KIND_FOR_TYPE)) {
      if (kind) typesFor.set(kind, [...(typesFor.get(kind) ?? []), type]);
    }
    const unnamed = new Set<string>();
    for (const row of db) {
      for (const type of typesFor.get(row.kind) ?? []) {
        for (const key of Object.keys(presetPatch(type as ComponentNode['type'], row))) {
          if (!catalogueField(type, key)) unnamed.add(`${type}.${key}`);
        }
      }
    }
    for (const type of Object.keys(KIND_FOR_TYPE) as ComponentNode['type'][]) {
      const row = componentToPreset({ type });
      for (const place of [undefined, { parentRadius: 0.04 }]) {
        for (const key of Object.keys(presetPatch(type, row, undefined, place, { saved: true }))) {
          if (!catalogueField(type, key)) unnamed.add(type + '.' + key);
        }
      }
    }
    expect([...unnamed]).toEqual([]);
  });

  it('a part that matches its row has nothing to show', () => {
    expect(catalogueDifferences(picked(), CHUTE)).toEqual([]);
  });

  it('a line count differs by one line; a count has no rounding', () => {
    const d = catalogueDifferences(picked({ lineCount: 6 }), CHUTE);
    expect(d.map((x) => x.key)).toEqual(['lineCount']);
    expect(d[0]!.have).toBe(6);
    expect(d[0]!.want).toBe(12);
    expect(d[0]!.patch).toEqual({ lineCount: 12 });
    expect(d[0]!.words).toBe('line count');
    expect(keys(picked({ lineCount: 11 }))).toEqual(['lineCount']);
  });

  it('a Cd inside the catalogue’s own two published decimals is the same figure', () => {
    expect(keys(picked({ cd: 1.504 }))).toEqual([]);
    expect(keys(picked({ cd: 1.55 }))).toContain('cd');
  });

  it('a canopy typed in whole millimetres is the same 36 in canopy; a 34 in one is not', () => {
    expect(keys(picked({ diameter: 0.914 }))).toEqual([]);
    expect(keys(picked({ diameter: 0.8636 }))).toEqual(['diameter']);
  });

  it('a 0.1 mm rounding in a shoulder length is not a difference; a millimetre is', () => {
    // The design's own example (response-2026-09-03b §3).
    const NOSE: Preset = {
      kind: 'NoseCone', manufacturer: 'Test Cones', partNo: 'NC-1', description: '',
      length: 0.2, outsideDiameter: 0.066, shoulderDiameter: 0.0635, shoulderLength: 0.05, shape: 'OGIVE',
      thickness: 0.002, material: { name: 'Polystyrene PS', type: 'BULK', density: 1050 },
    };
    const nose = (over: Record<string, unknown> = {}) => ({
      type: 'nosecone', id: 'n', ...(presetPatch('nosecone', NOSE) as Record<string, unknown>), ...over,
    }) as ComponentNode;
    expect(keys(nose(), NOSE)).toEqual([]);
    expect(keys(nose({ shoulderLength: 0.0501 }), NOSE)).toEqual([]);
    expect(keys(nose({ shoulderLength: 0.051 }), NOSE)).toEqual(['shoulderLength']);
    // Across a part a tenth of a millimetre is past any typed rounding of a
    // diameter stated to a thousandth of an inch.
    expect(keys(nose({ aftRadius: 0.03305 }), NOSE)).toEqual([]);
    expect(keys(nose({ aftRadius: 0.0332 }), NOSE)).toEqual(['aftRadius']);
    // Shape and solidity are facts, not figures.
    const shape = catalogueDifferences(nose({ shape: 'conical' }), NOSE);
    expect(shape.map((x) => x.key)).toEqual(['shape']);
    // Taking the catalogue's shape takes its default parameter with it, as a
    // pick does — strictly: the `undefined` IS the reset.
    expect(shape[0]!.patch).toStrictEqual({ shape: 'ogive', shapeParameter: undefined });
    expect(keys(nose({ filled: true }), NOSE)).toEqual(['filled']);
    // A material is its density: the same figure under another name does not matter.
    expect(keys(nose({ materialName: 'Styrene' }), NOSE)).toEqual([]);
    const mat = catalogueDifferences(nose({ density: 1250, materialName: 'PETG' }), NOSE);
    expect(mat.map((x) => x.key)).toEqual(['density']);
    expect(mat[0]!.patch).toEqual({ density: 1050, materialName: 'Polystyrene PS' });
  });

  it.each([undefined, 0.003])('compares only solidity for a filled nose with wall %s', thickness => {
    const row: Preset = {
      kind: 'NoseCone', manufacturer: 'Test Cones', partNo: 'NC-solid', description: '',
      length: 0.2, outsideDiameter: 0.066, shape: 'OGIVE', thickness: 0.001,
    };
    const node = { type: 'nosecone', id: 'n',
      ...presetPatch('nosecone', row), filled: true, thickness } as ComponentNode;
    expect(linkedPreset(node, [row])).toBe(row);
    expect(catalogueDifferences(node, row).map(d => d.key)).toEqual(['filled']);
    // Unticking Solid must still compare the now-operative default/stated wall.
    expect(catalogueDifferences({ ...node, filled: false }, row).map(d => d.key)).toEqual(['thickness']);
  });

  it('a body tube cut to length is not a disagreement — desktop’s own rule', () => {
    // BodyTube and LaunchLug keep their preset when their length changes
    // (desktop 24.12 BodyComponent.setLength, LaunchLug.setLength: no
    // clearPreset) because tubes are sold long and cut; an inner tube takes the
    // same body-tube catalogue. A coupler's length IS the part.
    const TUBE: Preset = {
      kind: 'BodyTube', manufacturer: 'Test Tubes', partNo: 'BT-98', description: '',
      length: 1.2192, outsideDiameter: 0.1024, insideDiameter: 0.0986,
      material: { name: 'Kraft phenolic', type: 'BULK', density: 943 },
    };
    for (const type of ['bodytube', 'innertube'] as const) {
      const cut = { type, id: 't', ...(presetPatch(type, TUBE) as Record<string, unknown>), length: 0.3 } as ComponentNode;
      expect(keys(cut, TUBE), type).toEqual([]);
      expect(keys({ ...cut, outerRadius: 0.052 } as ComponentNode, TUBE), type).toEqual(['outerRadius']);
    }
    expect(catalogueField('bodytube', 'length')!.differs).toBeNull();
    expect(catalogueField('tubecoupler', 'length')!.differs).not.toBeNull();
    expect(catalogueField('launchlug', 'length')!.differs).toBeNull();
  });

  it('the canopy pair is one fact: either half differing offers both halves', () => {
    // The desktop-file case (LEM-IV.ork, ninja_4in_*.ork): desktop states a Cd
    // and has no vent at all, so the import's pairing rule left the maker's
    // pair out. The part flies Cd 1.55 on the full canopy; the maker's figure
    // is 1.5 on the vented one.
    const desk = picked({ cd: 1.55, spillHoleDiameter: undefined });
    const d = catalogueDifferences(desk, CHUTE);
    expect(d.map((x) => x.key)).toEqual(['cd', 'spillHoleDiameter']);
    for (const x of d) expect(x.patch).toEqual({ cd: 1.5, spillHoleDiameter: 0.0762 });
    expect(d[1]!.have).toBe(0); // no vent flies as none
    // A vent alone off the maker's is still the pair.
    const vent = catalogueDifferences(picked({ spillHoleDiameter: 0.05 }), CHUTE);
    expect(vent.map((x) => x.key)).toEqual(['spillHoleDiameter']);
    expect(vent[0]!.patch).toEqual({ cd: 1.5, spillHoleDiameter: 0.0762 });
  });

  it('an automatic Cd against a rated one is a difference, and says so', () => {
    const d = catalogueDifferences(picked({ cd: undefined }), CHUTE);
    expect(d.map((x) => x.key)).toEqual(['cd']);
    expect(d[0]!.have).toBeUndefined();
    // A row with no rated Cd states no pair, so it has nothing to say about either half.
    const unrated: Preset = { ...CHUTE, dragCoefficient: undefined };
    expect(keys(picked({ cd: undefined, spillHoleDiameter: 0.05 }), unrated)).toEqual([]);
  });

  it('a stated part mass is compared; a computed one and an assembly’s are not', () => {
    // Masses are published to 0.1 g or 0.01 oz: half a gram or 2 % is the same part.
    const weighed = (over: Record<string, unknown>) => keys(picked(over, WEIGHED), WEIGHED);
    expect(weighed({})).toEqual([]);
    expect(weighed({ overrideMass: 0.1004 })).toEqual([]);
    expect(weighed({ overrideMass: 0.13 })).toEqual(['overrideMass']);
    expect(catalogueDifferences(picked({ overrideMass: 0.13 }, WEIGHED), WEIGHED)[0]!.patch)
      .toEqual({ overrideMass: 0.1 });
    expect(weighed({ overrideMass: undefined })).toEqual([]);
    expect(weighed({ overrideMass: 0.5, overrideSubcomponentsMass: true })).toEqual([]);
  });

  it('materials are compared by density and taken whole, name and density together', () => {
    const d = catalogueDifferences(picked({ surfaceDensity: 0.04, surfaceMaterialName: 'Thin nylon' }), CHUTE);
    expect(d.map((x) => x.key)).toEqual(['surfaceDensity']);
    expect(d[0]!.patch).toEqual({ surfaceDensity: 0.067, surfaceMaterialName: 'Ripstop nylon' });
    expect(keys(picked({ lineDensity: 0.002015 }))).toEqual([]); // 0.75 %: the same line
  });

  it('a density is compared only while it decides the weight', () => {
    // goblin-256.ork: desktop derives a catalogued nose's density from its
    // mass (145.6 kg/m³ for the same 76 g part this catalogue carries as HIPS
    // 950 plus the mass), so the figure differs and the part does not.
    const thin = { surfaceDensity: 0.04 };
    expect(keys(picked(thin))).toEqual(['surfaceDensity']);                 // both by density
    expect(keys(picked({ ...thin, overrideMass: 0.1 }))).toEqual([]);        // the part states its mass
    expect(keys(picked({ ...thin, overrideMass: undefined }, WEIGHED), WEIGHED)).toEqual([]); // the row does
  });

  it('differsFromCatalogue: numbers by the field’s tolerance, words and flags exactly', () => {
    const tol = catalogueField('parachute', 'lineLength')!.differs!;
    expect(differsFromCatalogue(tol, 0.9144, 0.9144)).toBe(false);
    expect(differsFromCatalogue(tol, 0.9, 0.9144)).toBe(true);
    const text = catalogueField('nosecone', 'shape')!.differs!;
    expect(differsFromCatalogue(text, ' Ogive ', 'ogive')).toBe(false);
    expect(differsFromCatalogue(text, 'haack', 'ogive')).toBe(true);
    expect(differsFromCatalogue(catalogueField('nosecone', 'filled')!.differs!, false, true)).toBe(true);
  });

  it('linkedPreset finds the row through the alias table and a dropped duplicate’s part number', () => {
    const node = { type: 'parachute', id: 'p', presetManufacturer: 'FRUITY-CHUTES', presetPartNo: '29185' } as ComponentNode;
    expect(linkedPreset(node, db)?.partNo).toBe('IFC-096-N');
    expect(linkedPreset({ type: 'parachute', id: 'q' } as ComponentNode, db)).toBeUndefined();
    expect(linkedPreset({ ...node, presetPartNo: 'NO-SUCH-PART' } as ComponentNode, db)).toBeUndefined();
  });

  it('Detach clears the link and nothing else — every value on the part stays', () => {
    const node = picked({ lineCount: 6 });
    const after = { ...node, ...detachPatch() } as ComponentNode;
    for (const key of CATALOGUE_LINK_KEYS) expect(after[key], key).toBeUndefined();
    expect(after['lineCount']).toBe(6);
    expect(after['cd']).toBe(1.5);
    expect(linkedPreset(after, [CHUTE])).toBeUndefined();
  });
});

/**
 * Tier (a) reads the same table as the chips, so the import note says the
 * same thing the panel shows: plain words for every field, and no line for a
 * difference the design said not to flag.
 */
describe('tier (a): the import note reads the conflict marker’s table', () => {
  it('names a transition’s shoulders in words, never as raw keys', () => {
    const REDUCER: Preset = {
      kind: 'Transition', manufacturer: 'Test Reducers', partNo: 'TR-1', description: '',
      length: 0.08, foreOutsideDiameter: 0.066, aftOutsideDiameter: 0.1024,
      foreShoulderDiameter: 0.0635, foreShoulderLength: 0.03, aftShoulderDiameter: 0.0986, aftShoulderLength: 0.04,
      shape: 'CONICAL',
    };
    const node = {
      type: 'transition', id: 't', name: 'Transition', length: 0.08, foreRadius: 0.033, aftRadius: 0.0512,
      foreShoulderRadius: 0.031, foreShoulderLength: 0.025, aftShoulderRadius: 0.0493, aftShoulderLength: 0.04,
    } as ComponentNode;
    const notes: string[] = [];
    applyPresetLinks([{ node, manufacturer: 'Test Reducers', partNo: 'TR-1' }], [REDUCER], notes);
    expect(notes[1]).toMatch(/Transition: fore shoulder radius, fore shoulder length\./);
    expect(notes.join(' ')).not.toMatch(/[a-z]+Shoulder[A-Z]/);
  });

  it('a body tube the file cut to length is not reported as disagreeing', () => {
    const TUBE: Preset = {
      kind: 'BodyTube', manufacturer: 'Test Tubes', partNo: 'BT-98', description: '',
      length: 1.2192, outsideDiameter: 0.1024, insideDiameter: 0.0986,
    };
    const node = { type: 'bodytube', id: 'b', name: 'Booster', length: 0.4, outerRadius: 0.0512, thickness: 0.0019 } as ComponentNode;
    const notes: string[] = [];
    expect(applyPresetLinks([{ node, manufacturer: 'Test Tubes', partNo: 'BT-98' }], [TUBE], notes)).toBe(1);
    expect(notes).toHaveLength(1);
    expect(notes[0]).not.toMatch(/disagrees/);
  });
});

/**
 * A CANOPY'S PACKED SIZE ON A PICK (board Tier 2, v0.147), as desktop's
 * Parachute.loadFromPreset: the row's packed length and radius, then an
 * automatic radius — the parent's, the bundle's volume (r² × length) kept.
 */
describe('presetPatch — a picked canopy fills its packed size', () => {
  const cl20 = db.find((x) => x.kind === 'Parachute' && x.manufacturer === 'b2 Rocketry Company' && x.partNo === 'CL-20')!;
  const bare = db.find((x) => x.kind === 'Parachute' && x['packedLength'] === undefined)!;
  const L = cl20['packedLength'] as number;
  const r = (cl20['packedDiameter'] as number) / 2;

  it('sizes the bundle to the parent, keeping its volume', () => {
    expect(L).toBeGreaterThan(0);
    const patch = presetPatch('parachute', cl20, undefined, { parentRadius: 0.049 });
    expect(patch['packedRadius']).toBe(0.049);
    expect(patch['packedLength']).toBeCloseTo((r * r * L) / 0.049 ** 2, 12);
  });

  it('keeps the row’s own size where the parent gives no radius', () => {
    const patch = presetPatch('parachute', cl20, undefined, { parentRadius: 0 });
    expect(patch['packedRadius']).toBeCloseTo(r, 12);
    expect(patch['packedLength']).toBeCloseTo(L, 12);
  });

  it('a row with no packed size writes none, so the size already there stays', () => {
    const patch = presetPatch('parachute', bare, undefined, { parentRadius: 0.049 });
    expect(patch).not.toHaveProperty('packedRadius');
    expect(patch).not.toHaveProperty('packedLength');
  });

  it('only on a pick: a file’s catalogue link and the conflict marker never see it', () => {
    const patch = presetPatch('parachute', cl20);
    expect(patch).not.toHaveProperty('packedRadius');
    expect(patch).not.toHaveProperty('packedLength');
  });
});


describe('Round 1 preset regressions', () => {
  it('strips spreadsheet apostrophes from enums but retains free text', () => {
    const [p] = csvToPresets("kind,manufacturer,partNo,description,shape,materialName,materialType,materialDensity\n'NoseCone,EX,'67,'Classic','conical,'Wood','BULK,680\n");
    expect(p).toMatchObject({ kind: 'NoseCone', partNo: "'67", description: "'Classic'", shape: 'CONICAL',
      material: { name: "'Wood'", type: 'BULK', density: 680 } });
    expect(presetPatch('nosecone', p!)['shape']).toBe('conical');
    expect(csvToPresets("kind,manufacturer,partNo\n'BodyTube,EX,TUBE\n")[0]?.kind).toBe('BodyTube');
  });
  it('applies a custom inside-only ring bore without an inverted-diameter note', () => {
    const [p] = csvToPresets('kind,manufacturer,partNo,insideDiameter\nCenteringRing,EX,ID-ONLY,0.024\n');
    const notes: string[] = [];
    const patch = presetPatch('centeringring', p!, undefined, undefined, { notes });
    expect(patch['innerRadius']).toBeCloseTo(0.012, 12);
    expect(patch).not.toHaveProperty('outerRadius');
    expect(notes).toEqual([]);
  });
  it.each([undefined, { outerRadius: 0.03, innerRadius: 0.019 }])('leaves both radii intact for an inverted row (%j)', radii => {
    const row: Preset = { kind: 'CenteringRing', manufacturer: 'EX', partNo: 'INVERTED', description: '',
      outsideDiameter: 0.025, insideDiameter: 0.029 };
    const node: ComponentNode = { id: 'ring', type: 'centeringring', ...radii };
    const notes: string[] = [];
    const patch = presetPatch('centeringring', row, { node, presets: [row] }, undefined, { notes });
    expect({ ...node, ...patch }).toMatchObject(node);
    expect(patch).not.toHaveProperty('outerRadius');
    expect(patch).not.toHaveProperty('innerRadius');
    expect(notes.join(' ')).toContain('Both diameters were left unchanged');
  });
  it('summarizes repaired rows once, including kind and manufacturer', () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ kind: 'Parachute', manufacturer: 'EX', partNo: `P-${i}`,
      description: '', material: {}, lineMaterial: {} }));
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(rows) });
    try {
      const notes: string[] = [];
      expect(loadCustomPresets(notes)).toHaveLength(300);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toContain('300 stored preset(s)');
      expect(notes[0]).toContain('first: Parachute: EX P-0');
      expect(notes[0]).not.toContain('P-1');
      expect(notes[0]).toContain("Check the part's material after applying it");
    } finally { vi.unstubAllGlobals(); }
  });
  it('S7c-3 reads apostrophe-prefixed numeric cells and preserves literal text apostrophes', () => {
    const [p] = csvToPresets("kind,manufacturer,partNo,description,outsideDiameter,length,materialName,materialType,materialDensity\nBodyTube,EX,'67,'Classic' tube,'0.024,'0.3,Cardboard,BULK,'680\n");
    expect(p).toMatchObject({ partNo: "'67", description: "'Classic' tube", outsideDiameter: 0.024,
      length: 0.3, material: { name: 'Cardboard', type: 'BULK', density: 680 } });
  });
  it.each(['CR2924, Q14022', 'RA-55-70'])('S7c-1 refuses inverted catalogue bore for %s with a note', partNo => {
    const row = db.find(p => p.kind === 'CenteringRing' && p.partNo === partNo)!;
    expect(row).toBeDefined();
    const notes: string[] = [];
    const patch = presetPatch('centeringring', row, undefined, undefined, { notes });
    expect(patch).not.toHaveProperty('outerRadius');
    expect(patch).not.toHaveProperty('innerRadius');
    expect(notes.join(' ')).toContain('inside diameter is not smaller');
  });
  it.each(['centeringring', 'bulkhead'] as const)('S7c-1 keeps automatic foreign %s radii while comparing stated radii', type => {
    const row = db.find(p => p.kind === KIND_FOR_TYPE[type] && numOpt(p, 'outsideDiameter') !== undefined)!;
    const node: ComponentNode = { type, name: 'Ring', ...presetPatch(type, row) };
    delete node['outerRadius'];
    delete node['innerRadius'];
    const notes: string[] = [];
    applyPresetLinks([{ node, manufacturer: row.manufacturer, partNo: row.partNo }], db, notes);
    expect(node['outerRadius']).toBeUndefined();
    expect(node['innerRadius']).toBeUndefined();
    expect(notes.join(' ')).not.toMatch(/took [^.]*radius/);
    node['outerRadius'] = 1;
    const conflicts: string[] = [];
    applyPresetLinks([{ node, manufacturer: row.manufacturer, partNo: row.partNo }], db, conflicts);
    expect(node['outerRadius']).toBe(1);
    expect(conflicts.join(' ')).toContain('outer radius');
  });
});

it('marks a parachute saved with the Cd that the catalogue had before v0.285, and offers the new one', () => {
  const db = presetsJson.presets as unknown as Preset[];
  const row = db.find(p => p.partNo === 'CL-44')!;
  const saved = { id: 'c', type: 'parachute', presetManufacturer: row.manufacturer, presetPartNo: 'CL-44',
    ...presetPatch('parachute', row), cd: 1.87 } as unknown as ComponentNode;
  expect(catalogueDifferences(saved, row).map(d => d.key)).toEqual(['cd']);
  expect(catalogueDifferences({ ...saved, cd: 1.21 } as ComponentNode, row)).toEqual([]);
});

it('S7c-10 calls out a short row before its split decimal is mistaken for two fields', () => {
  const notes: string[] = [];
  const [row] = csvToPresets('kind,manufacturer,partNo,length,mass,description\nBodyTube,Fixture,Test,1,5\n', notes);
  expect(row).toMatchObject({ length: 1, mass: 5 });
  expect(notes.join(' ')).toMatch(/row 2.*unquoted decimal comma/i);
});

it.each([['transition', 'Transition'], ['nosecone', 'NoseCone']] as const)(
  'S10b-b3 explains the solid balsa assumption for a bored %s only when computing its mass', (type, kind) => {
    const cone: Preset = { kind, manufacturer: 'Fixture', partNo: 'Cone', filled: true,
      description: 'Balsa cone bored for BT50', length: 0.09, outsideDiameter: 0.04,
      foreOutsideDiameter: 0.04, aftOutsideDiameter: 0.026 };
    const notes: string[] = [];
    const measuredNotes: string[] = [];
    expect(presetPatch(type, cone, undefined, undefined, { notes })).toMatchObject({ filled: true });
    expect.soft(notes.join(' ')).toContain('computed mass assumes solid balsa');
    expect(presetPatch(type, cone, { node: { type, overrideMass: 0.005, massOverridden: true }, presets: [] },
      undefined, { notes: measuredNotes })).not.toHaveProperty('overrideMass');
    expect(measuredNotes).toEqual([]);
  },
);
