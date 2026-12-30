// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, onTestFinished, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PresetPicker } from './PresetPicker.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import {
  applyPresetLinks, componentToPreset, csvToPresets, editCustomPresets, linkedPreset, loadBundledPresets, loadCustomPresets, loadPresets, presetsToCsv, saveCustomPresets, type Preset,
} from '../services/presets.js';
import type { ComponentNode } from '@online-openrocket/engine';
import { downloadBlob } from '../services/saveFile.js';
import * as presets from '../services/presets.js';
import { INITIAL_UNITS, noticeQuantity } from '../prefs/units.js';

vi.mock('../data/presets.json', () => ({ default: { presets: [
  { kind: 'BodyTube', manufacturer: 'Factory', partNo: 'B1', altPartNos: ['BT-1'], description: 'Bundled tube', length: 0.2, outsideDiameter: 0.03 },
] } }));
vi.mock('../services/saveFile.js', async original => ({
  ...(await original<typeof import('../services/saveFile.js')>()), downloadBlob: vi.fn(),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const apply = vi.fn(); const close = vi.fn();
const CUSTOM: Preset = { kind: 'BodyTube', manufacturer: 'My parts', partNo: 'M1', description: 'Homemade', length: 0.4 };
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const render = async () => {
  act(() => root.render(<PrefsProvider><PresetPicker type="bodytube" onApply={apply} onClose={close} /></PrefsProvider>));
  await flush();
};
const toggle = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const rows = () => [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')];
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!;
const deleting = () => host.querySelector<HTMLButtonElement>('[aria-label="Delete My part: My parts M1"]')!;
const importCsv = async (csv: string | File) => {
  const el = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(el, 'files', { configurable: true, value: [typeof csv === 'string' ? new File([csv], 'parts.csv') : csv] });
  await act(async () => { el.dispatchEvent(new Event('change', { bubbles: true })); });
  await flush();
};
beforeAll(async () => { await loadBundledPresets(); });
beforeEach(() => {
  localStorage.clear(); apply.mockClear(); close.mockClear(); vi.mocked(downloadBlob).mockClear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('M2.3 My parts picker', () => {
  it('S2-13 explains the CSV decimal point at the upload control', async () => {
    await render();
    const field = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const help = document.getElementById(field.getAttribute('aria-describedby') ?? '');
    expect(help?.textContent).toContain('Use a decimal point for numbers in CSV files (for example, 1.5).');
  });

  it.each(['B1', 'bt1'])('skips the edited bundled identity or alias %s and imports the remaining rows', async partNo => {
    await render();
    await importCsv(presetsToCsv([{ ...CUSTOM, manufacturer: 'Factory', partNo, outsideDiameter: 0.07 }, CUSTOM]));
    expect(loadCustomPresets()).toEqual([CUSTOM]);
    expect(host.querySelector('.message-caution')?.textContent).toContain(`Factory ${partNo}`);
    expect(host.textContent).toContain('Choose a different manufacturer or part number');
  });

  it('names the shroud-line density field when a parachute CSV row is rejected', async () => {
    await render();
    await importCsv('kind,manufacturer,partNo,lineMaterialName,lineMaterialDensity\nParachute,My parts,P1,Nylon,-1\n');
    expect(loadCustomPresets()).toEqual([]);
    expect(host.textContent).toContain('Check lineMaterialName and lineMaterialDensity.');
    expect(host.textContent).not.toContain('Use LINE');
  });

  it('O4 retains CSV field advice when the initial catalogue request later fails', async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<Preset[]>((_resolve, no) => { reject = no; });
    const load = vi.spyOn(presets, 'loadPresets').mockImplementationOnce(() => pending);
    try {
      act(() => root.render(<PrefsProvider><PresetPicker type="parachute" onApply={apply} onClose={close} /></PrefsProvider>));
      await importCsv('kind,manufacturer,partNo,lineMaterialName,lineMaterialDensity\nParachute,My parts,P1,Nylon,-1\n');
      expect(host.textContent).toContain('Check lineMaterialName and lineMaterialDensity.');
      await act(async () => reject(new Error('offline catalogue')));
      expect(host.textContent).toContain('Could not load presets: offline catalogue');
      expect(host.textContent).toContain('Check lineMaterialName and lineMaterialDensity.');
    } finally {
      load.mockRestore();
    }
  });

  it('O4 keeps bundled rows out of My parts after a CSV import recovers the catalogue', async () => {
    const load = vi.spyOn(presets, 'loadPresets').mockRejectedValueOnce(new Error('offline catalogue'));
    try {
      await render();
      expect(host.textContent).toContain('Could not load presets: offline catalogue');
      await importCsv(presetsToCsv([CUSTOM]));
      expect(host.textContent).toContain('Imported 1 preset(s)');
      expect(host.textContent).not.toContain('offline catalogue');
      const bundled = rows().find(row => row.cells[1]?.textContent === 'B1');
      expect(bundled).toBeDefined();
      expect(bundled?.textContent).not.toContain('my part');
      expect(bundled?.querySelector('button')).toBeNull();
      expect(deleting()).toBeTruthy();
      act(() => toggle().click());
      expect(rows().map(row => row.cells[1]?.textContent)).toEqual(['M1']);
    } finally {
      load.mockRestore();
    }
  });

  it('keeps shroud-line CSV advice when an earlier row had a bad main material', async () => {
    await render();
    await importCsv([
      'kind,manufacturer,partNo,materialName,materialType,materialDensity,lineMaterialName,lineMaterialDensity',
      'Parachute,My parts,CANOPY,Nylon,SURFACE,-1,,',
      'Parachute,My parts,SHROUD,Nylon,SURFACE,0.05,Nylon,-1',
      'Parachute,My parts,OTHER,Nylon,SURFACE,0.05,Nylon,-2',
    ].join('\n'));
    expect(loadCustomPresets()).toEqual([]);
    expect(host.textContent).toContain('3 row(s) skipped.');
    expect(host.textContent).toContain('Check row CANOPY. Check materialName, materialDensity and materialType.');
    expect(host.textContent).toContain('Check row SHROUD. Check lineMaterialName and lineMaterialDensity.');
    expect(host.textContent).not.toContain('Check row OTHER.');
  });

  it.each([false, true])('shows shroud-line advice with a rejecting catalogue load (valid row %s)', async hasValidRow => {
    await render();
    const load = vi.spyOn(presets, 'loadBundledPresets').mockRejectedValue(new Error('Catalogue unavailable'));
    onTestFinished(() => { load.mockRestore(); });
    const csv = 'kind,manufacturer,partNo,lineMaterialName,lineMaterialDensity\nParachute,My parts,SHROUD,Nylon,-1\n';
    await importCsv(csv + (hasValidRow ? 'Parachute,My parts,VALID,Nylon,0.01\n' : ''));
    expect(host.textContent).toContain('Check row SHROUD. Check lineMaterialName and lineMaterialDensity.');
    expect(load).toHaveBeenCalledTimes(hasValidRow ? 1 : 0);
    if (hasValidRow) expect(host.textContent).toContain('Catalogue unavailable');
    expect(loadCustomPresets()).toEqual([]);
  });

  it('J4 r4 imports valid CSV rows while preserving the stored malformed identity', async () => {
    saveCustomPresets([CUSTOM]);
    await render();
    await importCsv('kind,manufacturer,partNo,length\nBodyTube,My parts,Good,0.8\nBodyTube,My parts,M1,oops\n');
    expect(loadCustomPresets()).toEqual([CUSTOM, expect.objectContaining({ partNo: 'Good', length: 0.8 })]);
    expect(host.textContent).toContain('Imported 1 preset(s)');
    expect(host.querySelector('.message-caution')?.textContent).toMatch(/row 3.*M1.*length/);
    expect(host.textContent).not.toContain('No parts were imported');
  });
  it('S7c-6 refuses repeated exact preset identities before replacing stored parts', async () => {
    const stored = { ...CUSTOM, manufacturer: 'ACME', partNo: 'BT-1', outsideDiameter: 0.04 };
    saveCustomPresets([stored]);
    await render();
    await importCsv('kind,manufacturer,partNo,outsideDiameter\nBodyTube,ACME,BT-1,0.05\nBodyTube,ACME,BT-1,0.025\n');
    expect(loadCustomPresets()).toEqual([stored]);
    const caution = host.querySelector('.message-caution')?.textContent;
    expect(caution).toContain('BodyTube, ACME, BT-1');
    expect(caution).toContain('distinct part numbers');
  });
  it('S7c-6 r2 restores valid rows from a complete legacy backup and reports each conflict', async () => {
    const first = { ...CUSTOM, manufacturer: 'ACME', partNo: 'BT-1', outsideDiameter: 0.05 };
    const second = { ...first, outsideDiameter: 0.025 };
    const another = { ...first, partNo: 'BT-2' };
    const stored = { ...first, outsideDiameter: 0.04 };
    saveCustomPresets([first, second, another, { ...another, outsideDiameter: 0.06 }, CUSTOM]);
    await render();
    act(() => toggle().click());
    act(() => button('⬇ CSV').click());
    const backup = await vi.mocked(downloadBlob).mock.calls[0]![0].text();
    expect(csvToPresets(backup)).toHaveLength(5);
    saveCustomPresets([stored]);
    await importCsv(backup);
    expect(loadCustomPresets()).toEqual([stored, CUSTOM]);
    const caution = host.querySelector('.message-caution')?.textContent;
    expect(caution).toContain('Imported 1 preset(s)');
    expect(caution).toContain('BodyTube, ACME, BT-1');
    expect(caution).toContain('BodyTube, ACME, BT-2');
    expect(caution).toContain('distinct part numbers');
  });
  it('S7c-6 r2 restores a spelling variant without replacing the stored exact conflict', async () => {
    const stored = { ...CUSTOM, partNo: 'T1', outsideDiameter: 0.04 };
    const variant = { ...CUSTOM, partNo: 'T-1' };
    saveCustomPresets([stored]);
    await render();
    await importCsv(presetsToCsv([{ ...stored, outsideDiameter: 0.05 }, variant, { ...stored, outsideDiameter: 0.025 }]));
    expect(loadCustomPresets()).toEqual([stored, variant]);
    expect(host.querySelector('.message-caution')?.textContent).toContain('Imported 1 preset(s)');
  });
  it('Dec21:S7c-8 links the exact My part picked from a CSV with spelling variants', async () => {
    const first = { ...CUSTOM, partNo: 'AB-1', outsideDiameter: 0.05 };
    const second = { ...first, partNo: 'ab-1', outsideDiameter: 0.025 };
    await render();
    await importCsv(presetsToCsv([first, second]));
    act(() => rows().find(row => row.cells[1]!.textContent === second.partNo)!.click());
    const node: ComponentNode = { type: 'bodytube', ...apply.mock.calls[0]![0] };
    const catalogue = await loadPresets();
    expect(node['outerRadius']).toBe(0.0125);
    expect(linkedPreset(node, catalogue)).toEqual(second);
    expect(linkedPreset({ ...node, outerRadius: 0.025 }, catalogue)).toEqual(second);
    expect(applyPresetLinks([{ node, manufacturer: second.manufacturer, partNo: second.partNo }],
      catalogue, [], { ownFile: true })).toBe(1);
    expect(node['presetPartNo']).toBe(second.partNo);
  });

  it('Dec21:S7c-b8 leaves a drag area blank that no unit can show, and names a size in the chosen unit', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { length: 'in' } }));
    const huge: Preset = { kind: 'Parachute', manufacturer: 'Mine', partNo: 'HUGE', description: '',
      diameter: 1, dragCoefficient: 1e306, packedDiameter: 0.03, packedLength: 5000 };
    const mocks = [vi.spyOn(presets, 'loadPresets').mockResolvedValue([huge]), vi.spyOn(presets, 'loadBundledPresets').mockResolvedValue([huge])];
    onTestFinished(() => mocks.forEach(mock => mock.mockRestore()));
    const node: ComponentNode = { type: 'parachute', id: 'chute' };
    act(() => root.render(<PrefsProvider><PresetPicker type="parachute" node={node} parentRadius={0.02} onApply={apply} onClose={close} /></PrefsProvider>));
    await flush();
    expect([...rows()[0]!.cells].map(cell => cell.textContent).filter(text => /Infinity|∞|NaN|e\+|—/.test(text ?? ''))).toEqual([]);
    act(() => rows()[0]!.click());
    expect(apply.mock.calls[0]?.[1]).toContainEqual(expect.stringContaining(`packed length (${noticeQuantity('length', 5000, { ...INITIAL_UNITS, length: 'in' })})`));
  });

  it('Dec21:S3a-b7 imports and picks a saved zero-density My part without a storage or repair caution', async () => {
    const row: Preset = { ...CUSTOM, savedComponent: true,
      material: { name: 'Weightless', type: 'BULK', density: 0 } };
    await render();
    await importCsv(presetsToCsv([row]));
    expect(host.textContent).toContain('Imported 1 preset(s)');
    expect(host.querySelector('.message-caution')).toBeNull();
    const notes: string[] = [];
    expect(loadCustomPresets(notes)[0]?.material).toEqual(row.material);
    expect(notes).toEqual([]);
    act(() => rows().find(result => result.cells[1]?.textContent === row.partNo)!.click());
    expect(apply.mock.calls[0]).toEqual([expect.objectContaining({ density: 0, materialName: 'Weightless' })]);
  });
  it.each([false, true])('Dec21:S10b-b4 names the dimension-matched legacy My parts definition (own file=%s)', async (ownFile) => {
    const first = { ...CUSTOM, partNo: 'T1', description: 'Wide tube\u202e', outsideDiameter: 0.05 };
    const second = { ...first, description: 'Narrow tube', outsideDiameter: 0.025 };
    saveCustomPresets([first, second]);
    const node: ComponentNode = { type: 'bodytube', name: 'Main tube', outerRadius: 0.025 };
    const notes: string[] = [];
    expect(applyPresetLinks([{ node, manufacturer: first.manufacturer, partNo: first.partNo }],
      await loadPresets(), notes, { ownFile })).toBe(1);
    expect(node['outerRadius']).toBe(0.025);
    expect(notes.join('\n')).toContain('Main tube uses the My parts definition for My parts T1');
    expect(notes.join('\n')).toContain('Wide tube[U+202E]');
    expect(notes.join('\n')).not.toContain('Narrow tube');
  });
  it.each(['', 'Same description'])('S7c-6 r3 identifies the chosen CSV row with description %j', async description => {
    const first = { ...CUSTOM, manufacturer: 'ACME', partNo: 'BT-1', description, outsideDiameter: 0.05 };
    const second = { ...first, outsideDiameter: 0.025 };
    saveCustomPresets([{ ...CUSTOM, kind: 'LaunchLug' }, CUSTOM, first, second]);
    const node: ComponentNode = { type: 'bodytube', name: 'Main tube', outerRadius: 0.0125 };
    const notes: string[] = [];
    expect(applyPresetLinks([{ node, manufacturer: first.manufacturer, partNo: first.partNo }],
      await loadPresets(), notes, {})).toBe(1);
    expect(node['outerRadius']).toBe(0.0125);
    expect(notes.join('\n')).toContain('row 4 of an unfiltered My parts CSV export in its original order');
    await render();
    act(() => toggle().click());
    act(() => button('⬇ CSV').click());
    const exported = csvToPresets(await vi.mocked(downloadBlob).mock.calls[0]![0].text());
    expect(exported[2]).toMatchObject(second);
  });
  it('S7c-7 skips unsupported kinds and reports the affected row alongside imported parts', async () => {
    await render();
    await importCsv('kind,manufacturer,partNo,outsideDiameter\nBody Tube,ACME,HIDDEN,0.05\nbodytube,ACME,VISIBLE,0.025\n');
    expect(loadCustomPresets()).toEqual([expect.objectContaining({ kind: 'BodyTube', partNo: 'VISIBLE' })]);
    expect(host.textContent).toContain('Imported 1 preset(s)');
    expect(host.querySelector('.message-caution')?.textContent).toMatch(/row 2.*HIDDEN.*Body Tube.*skipped/);
  });
  it('S7c-7 r3 displays an unsupported kind caution when the other row has invalid density', async () => {
    await render();
    await importCsv('kind,manufacturer,partNo,outsideDiameter,materialName,materialType,materialDensity\n'
      + 'Body Tube,ACME,HIDDEN,0.05,,,\nBodyTube,ACME,BAD-1,0.05,Fiberglass,BULK,oops\n');
    expect(loadCustomPresets()).toEqual([]);
    const caution = host.querySelector('.message-caution')?.textContent;
    expect(caution).toContain('Nothing imported');
    expect(caution).toContain('BAD-1');
    expect(caution).toMatch(/row 2.*HIDDEN.*Body Tube.*skipped/);
  });
  it('S7c-b7 refuses a repeated measurement header before replacing stored parts', async () => {
    saveCustomPresets([{ ...CUSTOM, outsideDiameter: 0.04 }]);
    await render();
    await importCsv('kind,manufacturer,partNo,outsideDiameter, outsideDiameter \nBodyTube,My parts,M1,0.050,0.025\n');
    expect(loadCustomPresets()).toEqual([{ ...CUSTOM, outsideDiameter: 0.04 }]);
    expect(host.querySelector('.message-caution')?.textContent).toContain('repeats the outsideDiameter column');
  });
  it.each([false, true])('H1 cancels an older CSV read (close=%s)', async closing => {
    await render();
    let resolve!: (text: string) => void;
    const old = new File([], 'old.csv');
    old.text = () => new Promise(r => { resolve = r; });
    const el = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(el, 'files', { configurable: true, value: [old] });
    await act(async () => { el.dispatchEvent(new Event('change', { bubbles: true })); });
    if (closing) act(() => root.render(null));
    else await importCsv(presetsToCsv([{ ...CUSTOM, length: 0.8 }]));
    await act(async () => { resolve(presetsToCsv([{ ...CUSTOM, length: 0.2 }])); });
    expect(loadCustomPresets().map(p => p['length'])).toEqual(closing ? [] : [0.8]);
  });
  it.each(['import', 'delete'])('R4 reports a recovery copy after the %s write fails', async action => {
    const key = 'online-openrocket.custom-presets.v1';
    saveCustomPresets([CUSTOM]); await render();
    localStorage.setItem(key, 'broken JSON');
    const real = localStorage.setItem;
    onTestFinished(() => { Object.defineProperty(localStorage, 'setItem', { configurable: true, value: real }); });
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k, value) => {
      if (k === key) throw new Error('full');
      real.call(localStorage, k, value);
    });
    try {
      if (action === 'import') await importCsv(presetsToCsv([{ ...CUSTOM, partNo: 'New' }]));
      else {
        act(() => deleting().click());
        const modal = host.querySelector('[aria-label="Delete My part"]')!;
        act(() => [...modal.querySelectorAll('button')].find(b => b.textContent === 'Delete')!.click());
      }
      expect(host.querySelector('.message-caution')?.textContent).toContain('Nothing new was saved');
      expect(host.querySelector('.message-caution')?.textContent).toContain('recovery copy');
      expect(localStorage.getItem(`${key}.unreadable-backup`)).toBe('broken JSON');
    } finally { spy.mockRestore(); }
  });
  it('marks only custom rows and never offers deletion for bundled rows, even an identical imported copy', async () => {
    saveCustomPresets([CUSTOM, { ...(await loadBundledPresets())[0]! }]); await render();
    expect(rows()).toHaveLength(3);
    expect(rows()[0]!.textContent).not.toContain('my part');
    expect(rows()[0]!.querySelector('button')).toBeNull();
    expect(rows()[1]!.textContent).toContain('my part');
    expect(rows()[1]!.querySelector('button')?.textContent).toBe('Delete');
    expect(rows()[2]!.textContent).toContain('my part');
  });
  it.each(['B1', 'bt1'])('warns and refuses to apply a legacy My part with bundled identity %s', async partNo => {
    saveCustomPresets([{ ...CUSTOM, manufacturer: 'Factory', partNo, outsideDiameter: 0.07 }]);
    await render();
    act(() => toggle().click());
    act(() => rows()[0]!.click());
    expect(host.querySelector('.message-caution')?.textContent).toContain('Choose a different manufacturer or part number');
    expect(apply).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(loadCustomPresets()[0]?.outsideDiameter).toBe(0.07);
  });
  it('persists My parts only across reopening and exports only matching user rows', async () => {
    saveCustomPresets([CUSTOM, { ...CUSTOM, kind: 'NoseCone', partNo: 'N1' }]); await render();
    expect(toggle().checked).toBe(false);
    act(() => toggle().click());
    expect(rows().map((r) => r.cells[1]!.textContent)).toEqual(['M1']);
    act(() => button('⬇ CSV').click());
    const blob = vi.mocked(downloadBlob).mock.calls[0]![0];
    expect(csvToPresets(await blob.text())).toEqual([CUSTOM]);
    act(() => root.unmount()); root = createRoot(host); await render();
    expect(toggle().checked).toBe(true);
    expect(rows()).toHaveLength(1);
    act(() => toggle().click()); expect(rows()).toHaveLength(2);
  });
  it('exports all own matches beyond the table cap', async () => {
    saveCustomPresets(Array.from({ length: 301 }, (_, i) => ({ ...CUSTOM, partNo: `M${i}` })));
    await render(); act(() => toggle().click());
    expect(rows()).toHaveLength(300);
    act(() => button('⬇ CSV').click());
    expect(csvToPresets(await vi.mocked(downloadBlob).mock.calls[0]![0].text())).toHaveLength(301);
  });
  it('confirms once, cancels safely, deletes only the custom row and never applies it', async () => {
    saveCustomPresets([CUSTOM]); await render();
    act(() => deleting().click());
    expect(apply).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
    expect(loadCustomPresets()).toHaveLength(1);
    expect(host.querySelector('[role="dialog"][aria-label="Delete My part"]')).not.toBeNull();
    act(() => button('Cancel').click()); expect(loadCustomPresets()).toHaveLength(1);
    act(() => deleting().click());
    const confirm = host.querySelector('[aria-label="Delete My part"]')!;
    act(() => [...confirm.querySelectorAll('button')].find((b) => b.textContent === 'Delete')!.click());
    expect(loadCustomPresets()).toHaveLength(0);
    expect(rows()).toHaveLength(1); expect(rows()[0]!.cells[1]!.textContent).toBe('B1');
    expect(host.textContent).toContain('Deleted My parts M1');
    expect(apply).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
  });
  it('keeps a custom row and reports a failed deletion', async () => {
    saveCustomPresets([CUSTOM]); await render(); act(() => deleting().click());
    const original = localStorage.setItem;
    Object.defineProperty(localStorage, 'setItem', { configurable: true, value: () => { throw new Error('blocked'); } });
    try {
      const confirm = host.querySelector('[aria-label="Delete My part"]')!;
      act(() => [...confirm.querySelectorAll('button')].find((b) => b.textContent === 'Delete')!.click());
      expect(host.textContent).toContain('Could not delete My part');
      expect(loadCustomPresets()).toHaveLength(1); expect(rows()).toHaveLength(2);
    } finally { Object.defineProperty(localStorage, 'setItem', { configurable: true, value: original }); }
  });
  it.each([false, true])('S7c-6 deletes one chosen row with the same identity (identical=%s)', async (identical) => {
    const other = identical ? CUSTOM : { ...CUSTOM, outsideDiameter: 0.05 };
    saveCustomPresets([CUSTOM, other]);
    await render();
    act(() => rows()[2]!.querySelector('button')!.click());
    const confirm = host.querySelector('[aria-label="Delete My part"]')!;
    act(() => [...confirm.querySelectorAll('button')].find((b) => b.textContent === 'Delete')!.click());
    expect(loadCustomPresets()).toEqual([CUSTOM]);
    expect(rows()).toHaveLength(2);
  });
  it.each(['Delete', 'Backspace'])('opens deletion with %s from the roving row without adding table tab stops', async (key) => {
    saveCustomPresets([CUSTOM]); await render();
    expect(host.querySelectorAll('tbody [tabindex="0"]')).toHaveLength(1);
    const row = rows()[1]!;
    act(() => { row.focus(); row.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
    expect(host.querySelector('[aria-label="Delete My part"]')).not.toBeNull();
    expect(apply).not.toHaveBeenCalled();
    expect(deleting().title).toContain('Delete or Backspace');
    const confirm = host.querySelector('[aria-label="Delete My part"]')!;
    act(() => [...confirm.querySelectorAll('button')].find((b) => b.textContent === 'Delete')!.click());
    expect(document.activeElement).toBe(toggle());
  });
  it('restores saved component fields on an interactive pick', async () => {
    saveCustomPresets([{ ...CUSTOM, savedComponent: true, length: undefined, thickness: 0.003 }]);
    await render();
    act(() => rows()[1]!.click());
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ thickness: 0.003 }));
    expect(apply.mock.calls[0]![0]).not.toHaveProperty('length');
  });
  it('Dec21:S3d-b6 refreshes a changed stored part and waits for another pick', async () => {
    saveCustomPresets([{ ...CUSTOM, savedComponent: true, thickness: 0.001 }]);
    await render();
    saveCustomPresets([{ ...CUSTOM, savedComponent: true, thickness: 0.002 }]);
    act(() => rows()[1]!.click());
    expect(apply).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(host.textContent).toMatch(/My part.*changed.*pick it again/i);
    act(() => rows()[1]!.click());
    expect(apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ thickness: 0.002 }));
    expect(close).toHaveBeenCalledOnce();
  });
  it('shows no matches when search hides existing My parts', async () => {
    saveCustomPresets([CUSTOM]); await render(); act(() => toggle().click());
    const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'missing');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.textContent).toContain('No presets match.');
    expect(host.textContent).not.toContain('No My parts of this kind');
  });
  it('clears a manufacturer that disappears on deletion', async () => {
    saveCustomPresets([CUSTOM, { ...CUSTOM, manufacturer: 'Other', partNo: 'O1' }]);
    await render(); act(() => toggle().click());
    const select = host.querySelector('select')!;
    act(() => { select.value = 'My parts'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    act(() => deleting().click());
    act(() => { [...host.querySelectorAll('[aria-label="Delete My part"] button')].find((b) => b.textContent === 'Delete')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(select.value).toBe('');
    expect(rows().map((r) => r.cells[1]!.textContent)).toEqual(['O1']);
  });
  it.each([['Estes Industries', 'Estes'], ['Cafe\u0301', 'Café']])('Dec21:S3d-6 keeps the filter on the surviving manufacturer alias after deletion (%s)', async (oldMfr, newMfr) => {
    saveCustomPresets([{ ...CUSTOM, manufacturer: oldMfr }, { ...CUSTOM, manufacturer: newMfr },
      { ...CUSTOM, manufacturer: 'Other' }]);
    await render(); act(() => toggle().click());
    const select = host.querySelector('select')!;
    act(() => { select.value = oldMfr; select.dispatchEvent(new Event('change', { bubbles: true })); });
    act(() => host.querySelector<HTMLButtonElement>(`[aria-label="Delete My part: ${oldMfr} M1"]`)!.click());
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Delete My part"] .modal-danger')!.click());
    expect(select.value).toBe(newMfr);
    expect(rows().map(row => row.cells[0]!.textContent)).toEqual([newMfr]);
  });
  it.each(['東京ロケット', '!!!'])('Dec21:S3d-6 clears a removed maker %s without selecting an unrelated one', async manufacturer => {
    saveCustomPresets([{ ...CUSTOM, manufacturer }, { ...CUSTOM, manufacturer: 'Ракета' },
      { ...CUSTOM, manufacturer: '---' }, { ...CUSTOM, manufacturer: 'Other' }]);
    await render(); act(() => toggle().click());
    const select = host.querySelector('select')!;
    act(() => { select.value = manufacturer; select.dispatchEvent(new Event('change', { bubbles: true })); });
    act(() => host.querySelector<HTMLButtonElement>(`[aria-label="Delete My part: ${manufacturer} M1"]`)!.click());
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Delete My part"] .modal-danger')!.click());
    expect(select.value).toBe('');
    expect(rows().map(row => row.cells[0]!.textContent)).toEqual(['Ракета', '---', 'Other']);
  });
  it('Dec21:S3d-6 reconciles against the view selected during a pending CSV read', async () => {
    await render(); act(() => toggle().click());
    const csv = presetsToCsv([CUSTOM]);
    const file = new File([csv], 'parts.csv');
    let finish!: (value: string) => void;
    vi.spyOn(file, 'text').mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await importCsv(file);
    act(() => toggle().click());
    const select = host.querySelector('select')!;
    act(() => { select.value = 'Factory'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => finish(csv));
    expect(loadCustomPresets()).toEqual([CUSTOM]);
    expect(select.value).toBe('Factory');
    expect(rows().map(row => row.cells[1]!.textContent)).toEqual(['B1']);
  });
  it('deletes only the exact displayed identity among legacy normalized duplicates', async () => {
    const other = { ...CUSTOM, manufacturer: 'my parts', partNo: 'M-1' };
    saveCustomPresets([CUSTOM, other]); await render();
    act(() => deleting().click());
    act(() => { [...host.querySelectorAll('[aria-label="Delete My part"] button')].find((b) => b.textContent === 'Delete')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(loadCustomPresets()).toEqual([other]);
    expect(rows().map((r) => r.cells[1]!.textContent)).toEqual(['B1', 'M-1']);
  });
  it.each([['My Parts', 'my parts'], ['Estes Industries', 'Estes']])('Dec21:S3d-6 CSV import keeps the filter on the replacement alias (%s)', async (oldMfr, newMfr) => {
    saveCustomPresets([{ ...CUSTOM, manufacturer: oldMfr, partNo: 'T-1' }]); await render();
    act(() => toggle().click());
    const select = host.querySelector('select')!;
    act(() => { select.value = oldMfr; select.dispatchEvent(new Event('change', { bubbles: true })); });
    const imported = { ...CUSTOM, manufacturer: newMfr, partNo: 'T1', description: 'Updated' };
    await importCsv(presetsToCsv([imported]));
    expect(loadCustomPresets()).toEqual([imported]);
    expect(select.value).toBe(newMfr);
    expect(rows().map(row => row.cells[1]!.textContent)).toEqual(['T1']);
  });
  it.each(['fresh', 'repeat'] as const)('normalizes only a linear number of identities during a %s CSV import', async (mode) => {
    const incoming = Array.from({ length: 64 }, (_, i) => ({ ...CUSTOM, partNo: `T-${i}`, description: 'Updated' }));
    const stored = mode === 'repeat'
      ? incoming.map((p) => ({ ...p, partNo: p.partNo.replace('-', ''), description: 'Old' })) : [];
    const retained = { ...CUSTOM, kind: 'NoseCone', partNo: 'T0' };
    saveCustomPresets([...stored, retained]); await render();
    const csv = presetsToCsv(incoming);
    const normalize = vi.spyOn(String.prototype, 'normalize');
    try {
      await importCsv(csv);
      // Count work rather than elapsed time, so slower machines use the same guard.
      expect(normalize.mock.calls.length).toBeLessThanOrEqual(4 * (stored.length + 1 + incoming.length));
      expect(host.textContent).toContain('Imported 64 preset(s)');
      expect(loadCustomPresets()).toEqual([retained, ...incoming]);
    } finally { normalize.mockRestore(); }
  });
  it('imports a saved nameless material and clears the receiving material name', async () => {
    await render();
    await importCsv(presetsToCsv([{ ...componentToPreset({ type: 'bodytube', length: 0.2, density: 680 }), partNo: 'DEFAULT' }]));
    expect(host.textContent).toContain('Imported 1 preset(s)');
    act(() => rows()[1]!.click());
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ density: 680, materialName: undefined }));
  });
  it.each(['', '54 mm'])('keeps the receiving tube radius when saved CSV outsideDiameter is %j', async (outsideDiameter) => {
    const node = { type: 'bodytube', outerRadius: 0.027 } as const;
    act(() => root.render(<PrefsProvider><PresetPicker type="bodytube" node={node} onApply={apply} onClose={close} /></PrefsProvider>));
    await flush();
    await importCsv(`kind,manufacturer,partNo,savedComponent,outsideDiameter\nBodyTube,My parts,BLANK,TRUE,${outsideDiameter}\n`);
    if (outsideDiameter) {
      expect(host.textContent).toContain('This row was skipped');
      expect(loadCustomPresets()).toEqual([]);
      expect(apply).not.toHaveBeenCalled();
      return;
    }
    expect(host.textContent).toContain('Imported 1 preset(s)');
    act(() => rows()[1]!.click());
    expect({ ...node, ...apply.mock.calls[0]![0] }).toMatchObject({ outerRadius: 0.027 });
  });
  it.each(['existing', 'same CSV'] as const)('refuses ambiguous CSV identities against %s rows without changing storage', async (source) => {
    const first = { ...CUSTOM, partNo: 'Корпус', outsideDiameter: 0.064 };
    const second = { ...CUSTOM, partNo: 'Носок', outsideDiameter: 0.05 };
    const before = source === 'existing' ? [first] : [];
    saveCustomPresets(before); await render();
    await importCsv(presetsToCsv(source === 'existing' ? [second] : [first, second]));
    expect(loadCustomPresets()).toEqual(before);
    expect(host.textContent).toContain('Nothing imported.');
    expect(host.textContent).toContain(`cannot be told apart from My part My parts ${first.partNo}`);
    expect(host.textContent).toContain('Latin letter or digit');
  });
  it('preserves unrelated legacy link collisions during CSV import', async () => {
    const legacy = ['Корпус', 'Носок'].map((partNo) => ({ ...CUSTOM, partNo }));
    saveCustomPresets(legacy); await render();
    await importCsv(presetsToCsv([CUSTOM]));
    expect(host.textContent).toContain('Imported 1 preset(s)');
    expect(loadCustomPresets()).toEqual([...legacy, CUSTOM]);
  });
  it('keeps normalized duplicates within the CSV and distinguishes plus signs', async () => {
    const incoming = ['T1', 'T-1', 'T1+'].map((partNo) => ({ ...CUSTOM, partNo }));
    saveCustomPresets([{ ...CUSTOM, partNo: 't 1' }]); await render();
    await importCsv(presetsToCsv(incoming));
    expect(host.textContent).toContain('Imported 3 preset(s)');
    expect(loadCustomPresets()).toEqual(incoming);
  });
  it('shows a visible keyboard deletion hint outside the screen-reader-only text', async () => {
    await render();
    const hint = [...host.querySelectorAll('p')].find((p) => p.textContent?.includes('Delete or Backspace on a my part row'));
    expect(hint).toBeDefined();
    expect(hint!.closest('.sr-only')).toBeNull();
  });
  it('labels the remembered My parts count and explains its empty view', async () => {
    localStorage.setItem('online-openrocket.preset-my-parts-only.v1', 'true');
    await render();
    expect(host.querySelector('h2')?.textContent).toContain('My parts · 0 parts');
    expect(host.textContent).toContain('No My parts of this kind — turn off My parts only to see the catalogue.');
    act(() => toggle().click());
    expect(rows()).toHaveLength(1);
    expect(host.querySelector('h2')?.textContent).toContain('openrocket-database · 1 parts');
  });
  it('keeps the catalogue columns, values, ordering and application unchanged without custom parts', async () => {
    await render();
    expect(toggle().checked).toBe(false);
    expect([...host.querySelectorAll('th')].map((h) => h.textContent)).toEqual(['Manufacturer', 'Part number', 'Description', 'Dimensions', 'Material']);
    expect(rows()).toHaveLength(1);
    expect([...rows()[0]!.cells].map((c) => c.textContent)).toEqual(['Factory', 'B1', 'Bundled tube', '⌀30 L200 mm', '']);
    expect(rows()[0]!.textContent).not.toContain('my part');
    expect(host.querySelector('[aria-label^="Delete My part:"]')).toBeNull();
    act(() => rows()[0]!.click());
    expect(apply).toHaveBeenCalledWith({ name: 'Factory B1', length: 0.2, outerRadius: 0.015, filled: false,
      presetManufacturer: 'Factory', presetPartNo: 'B1', orkPresetManufacturer: undefined,
      orkPresetPartNo: undefined, orkPresetDigest: undefined, orkPresetImportState: undefined });
    expect(close).toHaveBeenCalledTimes(1);
  });
});

/** Audit S7-3 / S3c-4: a write rebuilds the list from the raw store, never from the filtering reader. */
describe('S7-3 My parts writes keep rows they cannot read', () => {
  const KEY = 'online-openrocket.custom-presets.v1';
  const UNREADABLE = [{ kind: 'BodyTube', manufacturer: 'Newer build', partNo: 7, description: 'x' }, 'not a row', null];
  const NEW_ROW: Preset = { kind: 'BodyTube', manufacturer: 'My parts', partNo: 'N1', description: 'New', length: 0.3 };
  const confirmDelete = () => {
    act(() => deleting().click());
    const confirm = host.querySelector('[aria-label="Delete My part"]')!;
    act(() => [...confirm.querySelectorAll('button')].find((b) => b.textContent === 'Delete')!.click());
  };
  it('deletes only the chosen row and keeps unreadable rows verbatim and in place', async () => {
    localStorage.setItem(KEY, JSON.stringify([UNREADABLE[0], CUSTOM, ...UNREADABLE.slice(1)]));
    await render();
    confirmDelete();
    expect(localStorage.getItem(KEY)).toBe(JSON.stringify(UNREADABLE));
  });
  it('imports beside unreadable rows and keeps them verbatim', async () => {
    localStorage.setItem(KEY, JSON.stringify([UNREADABLE[0], CUSTOM]));
    await render();
    await importCsv(presetsToCsv([NEW_ROW]));
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([UNREADABLE[0], CUSTOM, NEW_ROW]);
    expect(host.textContent).toContain('Imported 1 preset(s)');
  });
  it('drops the replaced row and appends its import beside an unreadable row', async () => {
    localStorage.setItem(KEY, JSON.stringify([CUSTOM, UNREADABLE[0]]));
    await render();
    const replaced = { ...CUSTOM, description: 'Replaced' };
    await importCsv(presetsToCsv([replaced]));
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([UNREADABLE[0], replaced]);
  });
  // An unreadable store is copied aside, then replaced: refusing left the user
  // nothing in the app that could recover (cloud session 20).
  it.each(['{not json', '{"rows":[]}', '"text"', 'null'])('copies an unreadable store %s aside, then imports into a new list', async (raw) => {
    saveCustomPresets([CUSTOM]); await render();
    localStorage.setItem(KEY, raw);
    await importCsv(presetsToCsv([NEW_ROW]));
    expect(localStorage.getItem(`${KEY}.unreadable-backup`)).toBe(raw);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([NEW_ROW]);
    expect(host.textContent).toContain('Stored My parts could not be read. The app kept a copy of them in this browser and started a new list.');
    expect(host.querySelector('.message-caution')?.textContent).toContain('kept a copy');
  });
  it('copies an unreadable store aside on a delete too', async () => {
    saveCustomPresets([CUSTOM, NEW_ROW]); await render();
    localStorage.setItem(KEY, '{not json');
    confirmDelete();
    expect(localStorage.getItem(`${KEY}.unreadable-backup`)).toBe('{not json');
    expect(localStorage.getItem(KEY)).toBe('[]');
    expect(rows().map(row => row.cells[1]!.textContent)).toEqual(['B1']);
    expect(host.querySelector('.message-caution')?.textContent).toContain('kept a copy');
  });
  it('Dec21:S3d-g7 keeps skipped-row advice when the unreadable store cannot be backed up', async () => {
    saveCustomPresets([CUSTOM]); await render();
    localStorage.setItem(`${KEY}.unreadable-backup`, 'older');
    localStorage.setItem(`${KEY}.unreadable-backup` + '.2', 'second');
    localStorage.setItem(`${KEY}.unreadable-backup` + '.3', 'third');
    localStorage.setItem(KEY, '{not json');
    confirmDelete();
    expect(localStorage.getItem(KEY)).toBe('{not json');
    expect(host.textContent).toContain('Could not delete My part. Stored My parts could not be read, so the app left them unchanged.');
    await importCsv('kind,manufacturer,partNo,lineMaterialName,lineMaterialDensity\n'
      + `BodyTube,${NEW_ROW.manufacturer},${NEW_ROW.partNo},,\nParachute,My parts,BAD-SHROUD,Nylon,-1\n`);
    expect(localStorage.getItem(KEY)).toBe('{not json');
    expect(localStorage.getItem(`${KEY}.unreadable-backup`)).toBe('older');
    expect(host.textContent).toContain('Nothing imported. Stored My parts could not be read, so the app left them unchanged.');
    expect(host.textContent).toContain('1 row(s) skipped. Check row BAD-SHROUD.');
    expect(host.textContent).toContain('Use a plain positive density (zero is allowed for saved components).');
  });
  it('rewrites a valid list byte for byte and leaves a row repaired on read as stored', () => {
    const repairedOnRead = { ...CUSTOM, partNo: 'R1', mass: '5' };
    const raw = JSON.stringify([CUSTOM, repairedOnRead, NEW_ROW]);
    localStorage.setItem(KEY, raw);
    const before = loadCustomPresets();
    expect(saveCustomPresets(editCustomPresets(() => false)!.list)).toBe(true);
    expect(localStorage.getItem(KEY)).toBe(raw);
    expect(loadCustomPresets()).toEqual(before);
    expect(editCustomPresets((p) => p.partNo === 'M1')).toEqual({ list: [repairedOnRead, NEW_ROW], backedUp: false });
  });
  it('reads an absent store as empty and refuses one that cannot be read', () => {
    expect(editCustomPresets(() => true, [NEW_ROW])).toEqual({ list: [NEW_ROW], backedUp: false });
    const original = localStorage.getItem;
    Object.defineProperty(localStorage, 'getItem', { configurable: true, value: () => { throw new Error('blocked'); } });
    try {
      expect(editCustomPresets(() => true, [NEW_ROW])).toBeNull();
    } finally { Object.defineProperty(localStorage, 'getItem', { configurable: true, value: original }); }
  });
  it('S3c-4 reports a refused import write even when storage already holds the same rows', async () => {
    saveCustomPresets([NEW_ROW]); await render();
    const original = localStorage.setItem;
    Object.defineProperty(localStorage, 'setItem', { configurable: true, value: () => { throw new Error('blocked'); } });
    try {
      await importCsv(presetsToCsv([NEW_ROW]));
    } finally { Object.defineProperty(localStorage, 'setItem', { configurable: true, value: original }); }
    expect(host.textContent).toContain('Could not store 1 of 1 preset(s)');
    expect(host.textContent).not.toContain('Imported 1 preset(s)');
  });
});

it('S3d-b1 exports a fresh view of stored parts after another tab edits them', async () => {
  const latest = { ...CUSTOM, length: 0.5 };
  const newPart = { ...CUSTOM, partNo: 'M2' };
  saveCustomPresets([CUSTOM]);
  await render();
  act(() => toggle().click());
  saveCustomPresets([latest, newPart]);
  await act(async () => button('⬇ CSV').click());
  const exported = csvToPresets(await vi.mocked(downloadBlob).mock.calls[0]![0].text());
  expect(exported).toEqual([latest, newPart]);
  expect(host.textContent).toContain('My parts list was refreshed before export.');
  expect(rows().map(row => row.cells[1]?.textContent)).toEqual(['M1', 'M2']);
});

it('S7c-1 replaces an exact My part without deleting other spellings', async () => {
  const first = { ...CUSTOM, partNo: 'AB-1' };
  const second = { ...CUSTOM, partNo: 'ab-1', length: 0.25 };
  const edited = { ...first, length: 0.51 };
  saveCustomPresets([first, second]);
  await render();
  await importCsv(presetsToCsv([edited]));
  expect(loadCustomPresets()).toEqual([second, edited]);
});

it('S7c-1 names a lone spelling variant replaced by CSV import', async () => {
  saveCustomPresets([{ ...CUSTOM, partNo: 'ab-1' }]);
  await render();
  await importCsv(presetsToCsv([{ ...CUSTOM, partNo: 'AB-1' }]));
  expect(host.textContent).toContain('Replaced My part My parts ab-1');
  expect(loadCustomPresets().map(part => part.partNo)).toEqual(['AB-1']);
});

it('S7c-g2 preserves a user weighing with an unrelated non-Latin My part', () => {
  const other = { ...CUSTOM, manufacturer: 'Ракета', partNo: 'Б-1', mass: 0.05 };
  saveCustomPresets([other]);
  const tube: ComponentNode = { type: 'bodytube', overrideMass: 0.05, massOverridden: true,
    presetManufacturer: '東京ロケット', presetPartNo: '甲-1' };
  const rows = loadCustomPresets();
  expect(linkedPreset(tube, rows)).toBeUndefined();
  expect(presets.holdsCatalogueMass(tube, rows)).toBe(false);
});

it('S3d-b1 keeps an alias filter on the freshly exported rows', async () => {
  const original = { ...CUSTOM, manufacturer: 'Estes Industries' };
  const current = { ...original, manufacturer: 'Estes', length: 0.5 };
  const unrelated = { ...CUSTOM, partNo: 'M2' };
  saveCustomPresets([original, unrelated]);
  await render();
  act(() => toggle().click());
  const select = host.querySelector('select')!;
  act(() => { select.value = original.manufacturer; select.dispatchEvent(new Event('change', { bubbles: true })); });
  saveCustomPresets([current, unrelated]);
  await act(async () => button('⬇ CSV').click());
  expect(csvToPresets(await vi.mocked(downloadBlob).mock.calls[0]![0].text())).toEqual([current]);
  expect(select.value).toBe(current.manufacturer);
});

it('S3d-b1 keeps the export empty if another tab deletes the last part for the selected maker', async () => {
  const selected = { ...CUSTOM, manufacturer: 'Maker A' };
  const unrelated = { ...CUSTOM, manufacturer: 'Maker B', partNo: 'M2' };
  saveCustomPresets([selected, unrelated]);
  await render();
  act(() => toggle().click());
  const select = host.querySelector('select')!;
  act(() => { select.value = selected.manufacturer; select.dispatchEvent(new Event('change', { bubbles: true })); });
  saveCustomPresets([unrelated]);
  await act(async () => button('⬇ CSV').click());
  expect(csvToPresets(await vi.mocked(downloadBlob).mock.calls[0]![0].text())).toEqual([]);
});

it('S7c-g2 recognizes mass only from the My part whose exact spelling resolves the link', () => {
  const part = { ...CUSTOM, partNo: 'AB-1', mass: 0.06 };
  saveCustomPresets([part, { ...part, partNo: 'ab-1', mass: 0.05 }]);
  const saved = loadCustomPresets();
  const tube: ComponentNode = { type: 'innertube', presetManufacturer: part.manufacturer,
    presetPartNo: part.partNo, overrideMass: 0.05, massOverridden: true };
  expect(linkedPreset(tube, saved)).toMatchObject({ partNo: part.partNo, mass: part.mass });
  expect.soft(presets.holdsCatalogueMass(tube, saved)).toBe(false);
  expect.soft(presets.presetPatch('innertube', { ...CUSTOM, partNo: 'no weight' }, { node: tube, presets: saved }))
    .not.toHaveProperty('overrideMass');
  expect.soft(presets.clusterCountPatch(tube, 'double', saved)).toEqual({ cluster: 'double' });
  expect(presets.holdsCatalogueMass({ ...tube, overrideMass: 0.06 }, saved)).toBe(true);
});

it('S7c-g2 does not apply an unrelated retired catalogue mass to a linked My part', () => {
  const custom = { ...CUSTOM, manufacturer: 'Apogee 東京', partNo: '10064', mass: 0.004 };
  saveCustomPresets([custom]);
  const tube: ComponentNode = { type: 'bodytube', overrideMass: 0.0081, massOverridden: true,
    presetManufacturer: custom.manufacturer, presetPartNo: custom.partNo };
  const rows = loadCustomPresets();
  expect(linkedPreset(tube, rows)).toMatchObject({ mass: 0.004 });
  expect(presets.holdsCatalogueMass(tube, rows)).toBe(false);
});
