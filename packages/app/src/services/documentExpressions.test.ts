// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocumentExpression, FlightTree } from '../model/design.js';
import { engineTree } from '../tree/treeModel.js';
import { sanitizeTree } from '../tree/sanitize.js';
import { cleanDocumentExpressions, sanitizeDocumentExpressions } from './documentExpressions.js';
import { checkFormatLoss, type FormatLossInput } from './formatLoss.js';
import { noteFlags } from './importNotes.js';
import { DEFAULT_CONDITIONS } from './launchConditions.js';
import { exportOrk, importOrk } from './orkFile.js';
import { decodeShareFragment, encodeShareFragment } from './shareLink.js';
import { flushSession, loadSession, saveSessionDebounced } from './session.js';
import { parseXml } from './xmlParse.js';

// As desktop 24.12 writes them (OpenRocketSaver.saveCustomExpressionDatatype).
const type = (name: string, symbol: string, unit: string, expression: string) => '<type source="customexpression">'
  + `<name>${name}</name><symbol>${symbol}</symbol><unit unittype="auto">${unit}</unit><expression>${expression}</expression></type>`;
const desktop = (blocks: string) => '<openrocket version="1.10" creator="OpenRocket 24.12"><rocket><name>Desktop</name><subcomponents>'
  + '<stage><name>S</name><subcomponents><bodytube><name>Body</name></bodytube></subcomponents></stage>'
  + `</subcomponents></rocket>${blocks}<simulations></simulations></openrocket>`;
const pressure: DocumentExpression = { name: 'Dynamic Pressure', symbol: 'Q', unit: 'Pa', expression: '0.5 * Vt^2 * P / (T*287)' };
const slow: DocumentExpression = { name: 'Drag & "lift"', symbol: 'DL', unit: '', expression: 'max(Fd[1:3]) < 5' };
const file = desktop(`<datatypes>${type('Dynamic Pressure', 'Q', 'Pa', '0.5 * Vt^2 * P / (T*287)')}`
  + `${type('Drag &amp; "lift"', 'DL', '', 'max(Fd[1:3]) &lt; 5')}</datatypes>`);
const tree = (documentExpressions?: unknown): FlightTree => ({ name: 'T', ...(documentExpressions === undefined ? {} : { documentExpressions }),
  components: [{ type: 'stage', id: 's', children: [
    { type: 'nosecone', id: 'n', length: 0.1, aftRadius: 0.02 }, { type: 'bodytube', id: 'b', length: 0.3, outerRadius: 0.02 }] }] }) as FlightTree;
const input = (t: FlightTree): FormatLossInput => ({ tree: t, motors: {}, launch: DEFAULT_CONDITIONS, configs: [],
  activeConfigId: null, measured: { massKg: null, cgM: null }, flightData: {} });
const save = (t: FlightTree, notes?: string[]) => exportOrk({ name: t.name!, tree: t, ...(notes ? { notes } : {}) });
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); });

describe('desktop custom expressions', () => {
  it('survive opening and saving an .ork, in the desktop place and form, with their text escaped', () => {
    const opened = importOrk(file);
    expect(opened.tree.documentExpressions).toEqual([pressure, slow]);
    const written = save(opened.tree);
    const root = parseXml(written.replace(/^<\?xml[^?]*\?>/, ''), 'bad').documentElement;
    expect(Array.from(root.children).map(e => e.tagName).slice(0, 3)).toEqual(['rocket', 'datatypes', 'simulations']);
    const first = root.querySelector('datatypes > type')!;
    expect(first.getAttribute('source')).toBe('customexpression');
    expect(first.querySelector('unit')!.getAttribute('unittype')).toBe('auto');
    expect(written).toContain('<name>Drag &amp; &quot;lift&quot;</name>');
    expect(written).toContain('<expression>max(Fd[1:3]) &lt; 5</expression>');
    expect(importOrk(written).tree.documentExpressions).toEqual([pressure, slow]);
  });

  it('are named in one information line that says what the app does with them', () => {
    const { notes } = importOrk(file);
    const lines = notes.filter(n => n.includes('custom expression'));
    expect(lines).toEqual(['The file has 2 custom expressions for plots in desktop OpenRocket: “Dynamic Pressure”, “Drag & "lift"”. '
      + 'The app keeps them when you save as .ork, but does not calculate them.']);
    expect(noteFlags(notes).find(f => f.text === lines[0])).toMatchObject({ kind: 'I02.custom-expressions', tier: 'information' });
    expect(importOrk(desktop('')).notes.some(n => n.includes('custom expression'))).toBe(false);
    expect(importOrk(desktop('')).tree.documentExpressions).toBeUndefined();
    expect(save(importOrk(desktop('')).tree)).not.toContain('<datatypes>');
  });

  it('are read as the desktop reads them: the first block beside the rocket, and nothing nested', () => {
    const second = `<datatypes>${type('Later', 'L', 'm', 'h')}</datatypes>`;
    expect(importOrk(desktop(`<datatypes>${type('First', 'F', 'm', 'h')}</datatypes>${second}`)).tree.documentExpressions)
      .toEqual([{ name: 'First', symbol: 'F', unit: 'm', expression: 'h' }]);
    expect(importOrk(desktop(`<wrapper>${second}</wrapper>`)).tree.documentExpressions).toBeUndefined();
    const one = (body: string, source = 'customexpression') => importOrk(desktop(`<datatypes><type source="${source}">${body}</type></datatypes>`));
    const rest = '<name> Height </name><symbol>H</symbol>';
    // Spaces stay, the last repeated field wins, and only an automatic unit counts.
    expect(one(`${rest}<unit unittype="auto">m</unit><expression>h</expression><expression>2*h</expression>`).tree.documentExpressions)
      .toEqual([{ name: ' Height ', symbol: 'H', unit: 'm', expression: '2*h' }]);
    expect(one(`${rest}<unit unittype="manual">Pa</unit><expression>h</expression>`).tree.documentExpressions![0]!.unit).toBe('');
    expect(one(`${rest}<expression>h</expression>`).tree.documentExpressions![0]!.unit).toBe('');
    expect(one(`${rest}<expression>h</expression>`, 'foreign').tree.documentExpressions).toBeUndefined();
    // Markup inside a formula cannot be written back as it was: refused with a note, never flattened.
    const nested = one(`${rest}<expression>h<x>+2</x></expression>`);
    expect(nested.tree.documentExpressions).toBeUndefined();
    expect(nested.notes.join()).toContain('Custom expressions: 1 removed');
  });

  it('are bounded in number and in every text, with one counted note', () => {
    for (const key of ['name', 'symbol', 'unit', 'expression'] as const) {
      const notes: string[] = [];
      expect(cleanDocumentExpressions([{ ...pressure, [key]: 'x'.repeat(1_000_000) }], notes)).toEqual([]);
      expect(notes).toEqual(['Custom expressions: 1 removed because the name, symbol or formula is missing or unreadable, or a text is too long.']);
    }
    for (const key of ['name', 'symbol', 'expression'] as const) expect(cleanDocumentExpressions([{ ...pressure, [key]: '  ' }])).toEqual([]);
    expect(cleanDocumentExpressions([{ ...pressure, expression: `1${String.fromCharCode(1)}2` }])).toEqual([]);
    for (const bad of [null, 5, 'text', [], {}, { ...pressure, unit: undefined }]) expect(cleanDocumentExpressions([bad])).toEqual([]);
    const notes: string[] = [];
    expect(cleanDocumentExpressions(Array.from({ length: 130 }, () => pressure), notes)).toHaveLength(100);
    expect(notes).toEqual(['Custom expressions: 30 omitted past the limit of 100.']);
    const list: string[] = [];
    expect(cleanDocumentExpressions('nonsense', list)).toEqual([]);
    expect(list).toHaveLength(1);
  });

  it('survive an autosave and a share link, and a damaged session cannot write foreign XML', async () => {
    const good = tree([pressure, slow]);
    expect(sanitizeDocumentExpressions(good)).toBe(good);
    expect((sanitizeTree(good) as FlightTree).documentExpressions).toEqual([pressure, slow]);
    saveSessionDebounced({ tree: good, launch: DEFAULT_CONDITIONS } as never);
    flushSession();
    expect((loadSession()?.tree as FlightTree).documentExpressions).toEqual([pressure, slow]);
    const notes: string[] = [];
    localStorage.clear();
    saveSessionDebounced({ tree: tree([pressure, { ...slow, expression: '   ' }]), launch: DEFAULT_CONDITIONS } as never);
    flushSession();
    const restored = loadSession()!;
    expect((restored.tree as FlightTree).documentExpressions).toEqual([pressure]);
    notes.push(...((restored as { treeRestoreNotes?: string[] }).treeRestoreNotes ?? []));
    expect(notes.join()).toContain('Custom expressions: 1 removed');
    const shared = importOrk(await decodeShareFragment(await encodeShareFragment(save(good))));
    expect(shared.tree.documentExpressions).toEqual([pressure, slow]);
    const hostile = tree([{ ...pressure, name: '</name></type></datatypes><simulations/>', extra: '<x/>' }]);
    const written = save(hostile);
    expect(written).toContain('<name>&lt;/name&gt;');
    expect(written).not.toContain('<x/>');
    expect(importOrk(written).tree.documentExpressions![0]!.name).toBe('</name></type></datatypes><simulations/>');
  });

  it('never reach the kernel, and .rkt and .CDX1 say that they are lost', () => {
    expect(engineTree(tree([pressure]))).not.toHaveProperty('documentExpressions');
    for (const format of ['rkt', 'cdx1'] as const) {
      expect(checkFormatLoss(format, input(tree([pressure]))).losses).toContain('1 custom expression for desktop OpenRocket plots is not saved; use .ork to keep it.');
      expect(checkFormatLoss(format, input(tree([pressure, slow]))).losses).toContain('2 custom expressions for desktop OpenRocket plots are not saved; use .ork to keep them.');
      expect(checkFormatLoss(format, input(tree())).losses.join()).not.toContain('custom expression');
    }
  });
});

it('a .rkt save says when a mass override takes the place of a mass object’s own mass', () => {
  const withMass = (extra: object) => { const t = tree(); t.components[0]!.children![1]!.children = [{ type: 'masscomponent', id: 'm', name: 'Ballast', mass: 0.1, ...extra }]; return t; };
  const losses = (t: FlightTree) => checkFormatLoss('rkt', input(t)).losses.join('\n');
  expect(losses(withMass({ overrideMass: 0.5 }))).toContain('A mass override becomes the mass object’s own mass');
  expect(losses(withMass({ overrideMass: 0.5, massComponentType: 'deploymentcharge' }))).toContain('A mass override becomes the mass object’s own mass');
  expect(losses(withMass({ overrideMass: 0.1 }))).not.toContain('A mass override becomes');
  expect(losses(withMass({}))).not.toContain('A mass override becomes');
});
