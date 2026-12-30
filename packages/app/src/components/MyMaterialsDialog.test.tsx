// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, onTestFinished, beforeEach, expect, it, vi } from 'vitest';
import { MyMaterialsDialog } from './MyMaterialsDialog.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { loadUserMaterials, saveUserMaterials, USER_MATERIALS_KEY } from '../services/userMaterials.js';
import { downloadBlob, onExportDownloadFallback } from '../services/saveFile.js';

vi.mock('../services/saveFile.js', async original => ({
  ...(await original<typeof import('../services/saveFile.js')>()), downloadBlob: vi.fn(),
}));
const locale = vi.hoisted(() => ({ decimalComma: undefined as boolean | undefined }));
vi.mock('../prefs/units.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../prefs/units.js')>();
  return { ...actual, readDecimal: (text: string, decimalComma = locale.decimalComma) => actual.readDecimal(text, decimalComma) };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const click = (el: HTMLElement) => act(() => el.click());
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === text || b.textContent === text)!;
const input = (label: string) => {
  const l = [...host.querySelectorAll('label')].find(l => l.textContent === label)!;
  return host.querySelector<HTMLInputElement>(`[id="${l.htmlFor}"]`)!;
};
const type = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const mount = () => act(() => root.render(<PrefsProvider><MyMaterialsDialog onClose={() => root.render(null)} /></PrefsProvider>));

it('S3c-g3 shows a safe material name in the row and dialog while the raw name stays editable', () => {
  const name = 'Mixed\u202e foam';
  saveUserMaterials([{ kind: 'bulk', name, density: 680 }]);
  mount();
  expect(host.textContent).toContain('Mixed[U+202E] foam (');
  click(button('Edit bulk material Mixed[U+202E] foam'));
  expect(input('Material name').value).toBe(name);
  click(button('Cancel'));
  click(button('Delete bulk material Mixed[U+202E] foam'));
  const dialog = host.querySelector('[role="dialog"][aria-label="Delete bulk material Mixed[U+202E] foam?"]');
  expect(dialog?.querySelector('h2')?.textContent).toBe('Delete bulk material Mixed[U+202E] foam?');
  expect(loadUserMaterials()[0]?.name).toBe(name);
});

it.each([
  ['g/cm³', 'kg/m³', '2', '2000', 2000],
  ['g/cm³', 'kg/m³', '1.234567', '1234.567', 1234.567],
  ['kg/m³', 'g/cm³', '1234.567', '1.235', 1234.567],
] as const)('Dec21:S3c-3 keeps the SI density when changing %s to %s (draft %s)', (from, to, draft, shown, density) => {
  const key = 'online-openrocket.prefs.v1';
  localStorage.setItem(key, JSON.stringify({ units: { density: from } }));
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 2000 }]);
  mount();
  click(button('Edit bulk material Mix'));
  type(input('Material name'), 'Renamed');
  type(input(`Density (${from})`), draft);
  const newValue = JSON.stringify({ units: { density: to } });
  act(() => {
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
  });
  expect(input(`Density (${to})`).value).toBe(shown);
  act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(loadUserMaterials()[0]?.name).toBe('Renamed');
  expect(loadUserMaterials()[0]?.density).toBeCloseTo(density, 8);
});

it.each([['oz/in³', 900, '0.52', '0.520233006121'], ['lb/ft³', 140, '8.74', '8.73991446645']])('S3c-b1 rounds conversion noise in %s without changing a name-only edit', (unit, density, shown, seeded) => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { density: unit } }));
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density }]); mount();
  expect(host.textContent).toContain(`Mix (${shown} ${unit})`);
  click(button('Edit bulk material Mix'));
  expect(input(`Density (${unit})`).value).toBe(seeded);
  type(input('Material name'), 'Renamed');
  act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(loadUserMaterials()[0]).toMatchObject({ name: 'Renamed', density });
});

it('S3c-b1 edits and displays bulk density in the selected unit', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { density: 'g/cm³' } }));
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }]); mount();
  expect(host.textContent).toContain('0.9 g/cm³');
  click(button('Edit bulk material Mix'));
  expect(input('Density (g/cm³)').value).toBe('0.9');
  type(input('Density (g/cm³)'), '35');
  act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(host.querySelector('[aria-invalid="true"]')?.getAttribute('aria-describedby')).toBeTruthy();
  expect(host.textContent).toContain('limit of 30 g/cm³');
  type(input('Density (g/cm³)'), '1.1');
  act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(loadUserMaterials()[0]?.density).toBeCloseTo(1100, 8);
});
it.each(['import', 'delete'])('R4 shows the recovery copy at Caution after %s fails', async action => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }]); mount();
  localStorage.setItem(USER_MATERIALS_KEY, 'broken JSON');
  const real = localStorage.setItem;
  onTestFinished(() => { Object.defineProperty(localStorage, 'setItem', { configurable: true, value: real }); });
  vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (key === USER_MATERIALS_KEY) throw new Error('full');
    real.call(localStorage, key, value);
  });
  if (action === 'import') await upload('kind,name,density,unit\nbulk,My foam,42,kg/m3\n');
  else {
    click(button('Delete bulk material Mix'));
    const status = host.querySelector('[aria-label="Delete bulk material Mix?"] [role="status"]');
    expect(status?.textContent).toBe('');
    click(button('Delete material'));
    expect(status?.textContent).toContain('Nothing new was saved');
  }
  const region = action === 'delete' ? host.querySelector('[aria-label="Delete bulk material Mix?"]')! : host;
  expect(region.querySelector('.message-caution')?.textContent).toContain('Nothing new was saved');
  expect(region.querySelector('.message-caution')?.textContent).toContain('recovery copy');
  expect(localStorage.getItem(USER_MATERIALS_KEY)).toBe('broken JSON');
});
it('sets the tier for each later message after a successful import', async () => {
  mount();
  await upload('kind,name,density,unit\nbulk,My foam,42,kg/m3\n');
  vi.mocked(downloadBlob).mockImplementationOnce(() => { throw new Error('blocked'); });
  await act(async () => button('Export CSV of My materials').click());
  expect([...host.querySelectorAll('.message-caution')].some(n => n.textContent?.includes('could not be downloaded'))).toBe(true);
});
it.each(['open', 'closed'] as const)('O3 routes a My materials folder fallback with the dialog %s', async state => {
  mount();
  const actual = await vi.importActual<typeof import('../services/saveFile.js')>('../services/saveFile.js');
  vi.mocked(downloadBlob).mockImplementationOnce(actual.downloadBlob);
  const elsewhere = vi.fn();
  const unsubscribe = onExportDownloadFallback(() => elsewhere);
  let fail!: (error: Error) => void;
  const write = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('showSaveFilePicker', async () => ({
    name: 'my-materials.csv',
    createWritable: async () => ({ write, close: async () => {} }),
  }));
  const clickDownload = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    await act(async () => button('Export CSV of My materials').click());
    expect(write).toHaveBeenCalledOnce();
    if (state === 'closed') {
      await act(async () => button('Close My materials').click());
      expect(host.querySelector('[role="dialog"]')).toBeNull();
      unsubscribe();
    }
    await act(async () => fail(new Error('disk full')));
    expect(clickDownload).toHaveBeenCalledOnce();
    const receipt = /disk full.*browser's downloads.*my-materials\.csv/;
    if (state === 'closed') expect(elsewhere).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(receipt));
    else {
      expect(host.querySelector('[role="dialog"] [role="status"] .message-caution')?.textContent).toMatch(receipt);
      expect(elsewhere).not.toHaveBeenCalled();
    }
  } finally {
    unsubscribe();
    vi.unstubAllGlobals();
  }
});
const upload = async (csv: string) => {
  const field = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(field, 'files', { value: [new File([csv], 'materials.csv')], configurable: true });
  await act(async () => { field.dispatchEvent(new Event('change', { bubbles: true })); });
};
beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
it('S2-13 explains the CSV density formats before upload in a decimal-comma locale', async () => {
  locale.decimalComma = true;
  mount();
  const help = document.getElementById(button('Import CSV into My materials').getAttribute('aria-describedby') ?? '');
  expect.soft(help?.textContent).toContain('Use a decimal point such as 1.5 or a quoted, unambiguous decimal comma such as "1,5".');
  await upload('kind,name,density,unit\nbulk,Ambiguous,"1,850",kg/m3\nbulk,Comma,"1,5",kg/m3\nbulk,Point,1.5,kg/m3\n');
  expect(host.querySelector('[role="status"]')?.textContent).toContain('2 added, 0 replaced, 1 refused.');
  expect(loadUserMaterials()).toEqual([{ kind: 'bulk', name: 'Comma', density: 1.5 }, { kind: 'bulk', name: 'Point', density: 1.5 }]);
});
it.each(['0', '-5', '', '1,250', '0x10'])('S3c-g1 refuses the visible invalid density %j on submit', value => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }]); mount();
  click(button('Edit bulk material Mix'));
  type(input('Density (kg/m³)'), value);
  act(() => button('Save material').focus());
  const density = input('Density (kg/m³)');
  const focused: { invalid: string | null; description: string | null | undefined }[] = [];
  density.addEventListener('focus', () => focused.push({ invalid: density.getAttribute('aria-invalid'),
    description: document.getElementById(density.getAttribute('aria-describedby') ?? '')?.textContent }));
  act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(host.querySelector('form')).not.toBeNull();
  expect(host.textContent).not.toContain('Material updated.');
  expect(loadUserMaterials()[0]?.density).toBe(900);
  expect(focused).toEqual([{ invalid: 'true', description: expect.stringMatching(/density/i) }]);
  expect(density.getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(density);
  const errorId = density.getAttribute('aria-describedby');
  expect(errorId).toBeTruthy();
  expect(document.getElementById(errorId!)?.textContent).toMatch(/density/i);
});
it('S3c-g1 does not report an update after another tab deleted the edited material', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }]); mount();
  click(button('Edit bulk material Mix'));
  localStorage.setItem(USER_MATERIALS_KEY, '[]');
  act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(host.textContent).not.toContain('Material updated.');
  expect(loadUserMaterials()).toEqual([]);
  expect(host.textContent).toContain('no longer in My materials');
});
it.each(['[]', '[{"kind":"bulk","name":"Renamed","density":900}]'])('S3c-6 announces a name removed by a storage event and restores focus (%s)', stored => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }]); mount();
  click(button('Edit bulk material Mix'));
  const density = input('Density (kg/m³)');
  type(density, '1234');
  act(() => density.focus());
  localStorage.setItem(USER_MATERIALS_KEY, stored);
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: USER_MATERIALS_KEY })); });
  expect(host.querySelector('form')).toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toMatch(/Mix.*is no longer in My materials under this name.*1234 kg\/m³/);
  expect(document.activeElement).toBe(host.querySelector('h2'));
});
it('refuses to save an edit over a newer density from another tab', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }]); mount();
  click(button('Edit bulk material Mix'));
  localStorage.setItem(USER_MATERIALS_KEY, JSON.stringify([{ kind: 'bulk', name: 'Mix', density: 950 }]));
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: USER_MATERIALS_KEY })); });
  type(input('Material name'), 'Renamed');
  act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(loadUserMaterials()).toEqual([{ kind: 'bulk', name: 'Mix', density: 950 }]);
  expect(host.textContent).toContain('changed in another tab');
  click(button('Cancel'));
  click(button('Edit bulk material Mix'));
  expect(Number(input('Density (kg/m³)').value)).toBe(950);
});
it('deletes from the current store before the storage event reaches the dialog', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }, { kind: 'bulk', name: 'Other', density: 910 }]); mount();
  click(button('Delete bulk material Mix'));
  const newer = [{ kind: 'bulk', name: 'Other', density: 950 }, { kind: 'bulk', name: 'Added', density: 960 }];
  localStorage.setItem(USER_MATERIALS_KEY, JSON.stringify([{ kind: 'bulk', name: 'Mix', density: 900 }, ...newer]));
  click(button('Delete material'));
  expect(loadUserMaterials()).toEqual(newer);
});
it('renames an unchanged app-seeded density in a decimal-comma locale without accepting a new ambiguous draft', () => {
  locale.decimalComma = true;
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900.125 }]); mount();
  click(button('Edit bulk material Mix'));
  type(input('Material name'), 'Renamed');
  act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(loadUserMaterials()).toEqual([{ kind: 'bulk', name: 'Renamed', density: 900.125 }]);
  expect(host.textContent).toContain('Material updated.');
  click(button('Edit bulk material Renamed'));
  type(input('Density (kg/m³)'), '800.125');
  act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(host.querySelector('form')).not.toBeNull();
  expect(loadUserMaterials()[0]?.density).toBe(900.125);
  expect(host.querySelector('[role="status"]')?.textContent).toContain('Write the decimal with a comma, such as 1,235');
  type(input('Density (kg/m³)'), '800,125');
  act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(loadUserMaterials()[0]?.density).toBe(800.125);
});
afterEach(() => { locale.decimalComma = undefined; act(() => root.unmount()); host.remove(); localStorage.clear(); vi.restoreAllMocks(); });
it('uses themed buttons and a destructive confirmation in the material library', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }]); mount();
  const themed = () => {
    for (const el of host.querySelectorAll('button:not([tabindex="-1"])')) expect(el.classList.contains('file-btn')).toBe(true);
  };
  themed(); click(button('Edit bulk material Mix')); themed(); click(button('Cancel'));
  click(button('Delete bulk material Mix')); themed();
  expect(button('Delete material').classList.contains('modal-danger')).toBe(true);
});
it('imports and displays added/replaced/refused counts with a built-in refusal reason', async () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }]); mount();
  const status = host.querySelector('[role="status"]');
  expect(status).not.toBeNull();
  expect(status!.textContent).toBe('');
  await upload('kind,name,density,unit\nbulk,MIX,1000,kg/m3\nsurface,Cloth,0.1,kg/m2\nbulk,Balsa,170,kg/m3\n');
  expect(host.querySelector('[role="status"]')).toBe(status);
  expect(status!.textContent).toContain('1 added, 1 replaced, 1 refused.');
  expect(host.textContent).toContain('Balsa is in the built-in list');
  expect(loadUserMaterials()).toEqual([{ kind: 'bulk', name: 'MIX', density: 1000 }, { kind: 'surface', name: 'Cloth', density: 0.1 }]);
  expect(host.querySelector('section[aria-label="bulk materials"]')?.textContent).toContain('1000 kg/m³');
  expect(host.querySelector('section[aria-label="surface materials"]')?.textContent).toContain('0.1 kg/m²');
});
it('S3a-14 explains CSV separators, refuses grouping and accepts both decimal formats', async () => {
  mount();
  const importer = button('Import CSV into My materials');
  const help = document.getElementById(importer.getAttribute('aria-describedby') ?? '')?.textContent;
  expect(help).toContain('Use a decimal point');
  expect(help).toContain('quoted, unambiguous decimal comma');
  await upload('kind,name,density,unit\nbulk,Mix,"1,000.5",kg/m3\n');
  expect(host.querySelector('[role="status"]')!.textContent).toContain('omit thousands separators');
  expect(loadUserMaterials()).toEqual([]);
  await upload('kind,name,density,unit\nbulk,Mix,"1,5",kg/m3\nbulk,Other mix,2.5,kg/m3\n');
  expect(loadUserMaterials()).toEqual([
    { kind: 'bulk', name: 'Mix', density: 1.5 },
    { kind: 'bulk', name: 'Other mix', density: 2.5 },
  ]);
});
it('distinguishes edit, delete and confirmations for the same name in different kinds', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }, { kind: 'surface', name: 'Mix', density: 0.1 }]); mount();
  for (const kind of ['bulk', 'surface']) {
    expect(button(`Edit ${kind} material Mix`)).toBeDefined();
    click(button(`Delete ${kind} material Mix`));
    const confirmation = host.querySelector(`[role="dialog"][aria-label="Delete ${kind} material Mix?"]`);
    expect(confirmation?.querySelector('h2')?.textContent).toBe(`Delete ${kind} material Mix?`);
    click(button('Cancel'));
  }
});
it('reports duplicate CSV names once and bounds the refusal detail shown in the status', async () => {
  mount();
  await upload('kind,name,density,unit\nbulk,New,1,kg/m3\nbulk,NEW,2,kg/m3\n'
    + 'bulk,Bad,1,5,kg/m3\n'.repeat(30));
  const status = host.querySelector('[role="status"]')!.textContent!;
  expect(status).toContain('1 added, 0 replaced, 30 refused.');
  expect(status.match(/Expected four columns/g)).toHaveLength(10);
  expect(status).toContain('and 20 more');
  expect(loadUserMaterials()).toEqual([{ kind: 'bulk', name: 'NEW', density: 2 }]);
});
it('keeps the status region mounted while reading CSV and reporting its outcome', async () => {
  mount();
  const status = host.querySelector('[role="status"]');
  expect(status).not.toBeNull();
  expect(status!.textContent).toBe('');
  let finish!: (csv: string) => void;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  const picked = new File([], 'materials.csv');
  vi.spyOn(picked, 'text').mockReturnValue(pending);
  const field = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const openPicker = vi.spyOn(field, 'click').mockImplementation(() => {});
  const importer = button('Import CSV into My materials');
  importer.focus();
  expect(document.activeElement).toBe(importer);
  click(importer);
  expect(openPicker).toHaveBeenCalledOnce();
  Object.defineProperty(field, 'files', { value: [picked], configurable: true });
  void act(() => field.dispatchEvent(new Event('change', { bubbles: true })));
  expect(host.querySelector('[role="status"]')).toBe(status);
  expect(status!.textContent).toBe('Reading CSV…');
  expect(button('Import CSV into My materials').disabled).toBe(true);
  expect(document.activeElement).toBe(button('Close My materials'));
  await act(async () => { finish('kind,name,density,unit\nline,Cord,0.001,kg/m'); });
  expect(host.querySelector('[role="status"]')).toBe(status);
  expect(status!.textContent).toContain('1 added, 0 replaced, 0 refused.');
  expect(status!.textContent).not.toContain('Reading');
  expect(button('Import CSV into My materials').disabled).toBe(false);
});
it('restores focus after a rename, deleting an entry, and deleting the last entry', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }, { kind: 'bulk', name: 'Other', density: 800 }]); mount();
  click(button('Edit bulk material Mix'));
  type(input('Material name'), 'Renamed');
  act(() => button('Save material').focus());
  void act(() => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(button('Edit bulk material Renamed'));
  for (const name of ['Renamed', 'Other']) {
    act(() => button(`Delete bulk material ${name}`).focus()); click(button(`Delete bulk material ${name}`));
    act(() => button('Delete material').focus()); click(button('Delete material'));
    expect(document.activeElement).toBe(host.querySelector('h2'));
  }
});
it('focuses the Material name field when Edit replaces a list entry', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Earlier', density: 800 }, { kind: 'bulk', name: 'Mix', density: 900 }]); mount();
  const edit = button('Edit bulk material Mix');
  act(() => edit.focus()); click(edit);
  expect(document.activeElement).toBe(input('Material name'));
  type(input('Material name'), 'Draft');
  expect(document.activeElement).toBe(input('Material name'));
});
it('returns focus to the edited entry after Cancel removes its form', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Earlier', density: 800 }, { kind: 'bulk', name: 'Mix', density: 900 }]); mount();
  click(button('Edit bulk material Mix'));
  type(input('Material name'), 'Unsaved');
  act(() => button('Cancel').focus()); click(button('Cancel'));
  expect(document.activeElement).toBe(button('Edit bulk material Mix'));
  expect(loadUserMaterials()[1]?.name).toBe('Mix');
});
it('keeps the visible Export CSV and Import CSV wording in their accessible names', () => {
  mount();
  for (const label of ['Export CSV of My materials', 'Import CSV into My materials']) {
    const control = button(label);
    expect(control).toBeDefined();
    expect(control.getAttribute('aria-label')).toContain(control.textContent!.replace(/^[⬇⬆]\s*/, '').trim());
  }
});
it('edits a name and density via NumField, refuses built-in and duplicate names, then deletes after one confirmation', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }, { kind: 'bulk', name: 'Other', density: 800 }]); mount();
  click(button('Edit bulk material Mix'));
  type(input('Material name'), 'Balsa');
  void act(() => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(host.textContent).toContain('Balsa is in the built-in list');
  type(input('Material name'), 'other');
  void act(() => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(host.textContent).toContain('already in My materials');
  type(input('Material name'), '  New mix  ');
  const density = input('Density (kg/m³)'); act(() => density.focus()); type(density, '1200'); act(() => density.blur());
  void act(() => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(loadUserMaterials()[0]).toEqual({ kind: 'bulk', name: 'New mix', density: 1200 });
  click(button('Delete bulk material New mix'));
  expect(loadUserMaterials()).toHaveLength(2);
  expect(host.querySelector('[role="dialog"][aria-label="Delete bulk material New mix?"]')).not.toBeNull();
  click(button('Cancel'));
  expect(loadUserMaterials()).toHaveLength(2);
  click(button('Delete bulk material New mix')); click(button('Delete material'));
  expect(loadUserMaterials()).toEqual([{ kind: 'bulk', name: 'Other', density: 800 }]);
});
it('exports CSV through the file saver and shows an actionable empty state', async () => {
  mount();
  expect(host.textContent).toContain('No saved materials');
  act(() => { saveUserMaterials([{ kind: 'line', name: '=Cord, "mine"', density: 0.002 }]); });
  click(button('Export CSV of My materials'));
  expect(vi.mocked(downloadBlob).mock.lastCall?.slice(0, 2)).toEqual([expect.any(Blob), 'my-materials.csv']);
  const blob = vi.mocked(downloadBlob).mock.calls.at(-1)![0];
  expect(await blob.text()).toContain('"\'=Cord, ""mine"""');
});
it('a failed import save reports failure, preserves storage, and does not claim additions', async () => {
  mount();
  storageSpy('setItem').mockImplementation(() => { throw Error('quota'); });
  await upload('kind,name,density,unit\nbulk,Mix,1000,kg/m3');
  expect(host.textContent).toContain('Storage may be full or blocked');
  expect(host.textContent).toContain('Export CSV to keep a copy before trying again.');
  expect(host.textContent).not.toContain('1 added');
  expect(localStorage.getItem(USER_MATERIALS_KEY)).toBeNull();
});
it('traps focus and Escape closes the library, restoring its opener', () => {
  const opener = document.createElement('button'); document.body.append(opener); opener.focus();
  mount();
  expect(host.querySelector('[role="dialog"]')?.contains(document.activeElement)).toBe(true);
  void act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(opener);
  opener.remove();
});
it('refuses an oversized CSV with a message naming the 2 MiB limit', async () => {
  mount();
  const field = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(field, 'files', { value: [new File(['x'.repeat(2 * 1024 * 1024 + 1)], 'big.csv')], configurable: true });
  await act(async () => { field.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(host.textContent).toContain('limit of 2 MiB');
  expect(loadUserMaterials()).toEqual([]);
});
it('keeps deletion failure inside its confirmation and leaves the saved entry intact', () => {
  saveUserMaterials([{ kind: 'bulk', name: 'Mix', density: 900 }]); mount();
  click(button('Delete bulk material Mix'));
  const status = host.querySelector('[aria-label="Delete bulk material Mix?"] [role="status"]');
  expect(status).not.toBeNull();
  expect(status!.textContent).toBe('');
  storageSpy('setItem').mockImplementation(() => { throw Error('quota'); });
  click(button('Delete material'));
  expect(host.querySelector('[aria-label="Delete bulk material Mix?"] [role="status"]')).toBe(status);
  expect(status!.textContent).toContain('Storage may be full or blocked');
  const confirmation = host.querySelector('[role="dialog"][aria-label="Delete bulk material Mix?"]');
  expect(confirmation?.textContent).toContain('Storage may be full or blocked');
  expect(loadUserMaterials()).toHaveLength(1);
});

// happy-dom binds Storage methods; restore the instance through its proxy.
function storageSpy(key: 'getItem' | 'setItem') {
  const own = localStorage[key];
  onTestFinished(() => { Object.defineProperty(localStorage, key, { configurable: true, value: own }); });
  return vi.spyOn(localStorage, key);
}

it.each(['{broken', '{"rows":[]}'])('copies an unreadable stored library %s aside, then imports into a new list', async raw => {
  localStorage.setItem(USER_MATERIALS_KEY, raw); mount();
  await upload('kind,name,density,unit\nbulk,Mix,1000,kg/m3\n');
  expect(localStorage.getItem(`${USER_MATERIALS_KEY}.unreadable-backup`)).toBe(raw);
  expect(loadUserMaterials()).toEqual([{ kind: 'bulk', name: 'Mix', density: 1000 }]);
  expect(host.querySelector('[role="status"]')!.textContent).toContain('My materials could not be read. The app kept a copy of them in this browser and started a new list.');
  expect(host.querySelector('[role="status"] .message-caution')?.textContent).toContain('kept a copy');
});
it('Dec21:S3d-g7 keeps rejected-row advice when unreadable My materials storage refuses an import', async () => {
  localStorage.setItem(`${USER_MATERIALS_KEY}.unreadable-backup`, 'older');
  localStorage.setItem(`${USER_MATERIALS_KEY}.unreadable-backup` + '.2', 'second');
  localStorage.setItem(`${USER_MATERIALS_KEY}.unreadable-backup` + '.3', 'third');
  localStorage.setItem(USER_MATERIALS_KEY, '{broken'); mount();
  await upload('kind,name,density,unit\nbulk,Mix,1000,kg/m3\nline,Thread,-1,kg/m\n');
  expect(localStorage.getItem(USER_MATERIALS_KEY)).toBe('{broken');
  expect(host.querySelector('[role="status"]')!.textContent).toContain('My materials could not be read from browser storage, so the app left them unchanged.');
  expect(host.querySelector('[role="status"]')!.textContent).toContain('1 row(s) refused. Row 3: Density must be a finite number greater than zero');
});
it('Dec21:S3d-b2 enables export only after unreadable My materials storage is repaired', async () => {
  localStorage.setItem(USER_MATERIALS_KEY, '{broken'); mount();
  expect(button('Export CSV of My materials').disabled).toBe(true);
  await upload('kind,name,density,unit\nbulk,Mix,1000,kg/m3\n');
  expect(button('Export CSV of My materials').disabled).toBe(false);
});
it('Dec21:S3d-b2 omits export advice when a recovery copy succeeds but the My materials write fails', async () => {
  localStorage.setItem(USER_MATERIALS_KEY, '{broken'); mount();
  const real = localStorage.setItem;
  onTestFinished(() => { Object.defineProperty(localStorage, 'setItem', { configurable: true, value: real }); });
  vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (key === USER_MATERIALS_KEY) throw new Error('full');
    real.call(localStorage, key, value);
  });
  await upload('kind,name,density,unit\nbulk,Mix,1000,kg/m3\n');
  expect(button('Export CSV of My materials').disabled).toBe(true);
  const status = host.querySelector('[role="status"]')!.textContent;
  expect(status).toContain('The app kept a recovery copy');
  expect.soft(status).not.toContain('Export CSV');
  expect(host.textContent).not.toContain('Export CSV to keep a copy or move your materials');
});
it.each([false, true])('deletes a material and preserves unreadable entries in the backup or live list (occupied backup: %s)', occupied => {
  const unreadable = { kind: 'solid', name: 'From a newer build', density: 5 };
  const raw = JSON.stringify([unreadable, { kind: 'bulk', name: 'Mix', density: 900 }]);
  const side = USER_MATERIALS_KEY + '.unreadable-backup';
  localStorage.setItem(USER_MATERIALS_KEY, raw);
  if (occupied) localStorage.setItem(side, 'older');
  if (occupied) localStorage.setItem(side + '.2', 'second');
  if (occupied) localStorage.setItem(side + '.3', 'third');
  mount();
  click(button('Delete bulk material Mix'));
  click(button('Delete material'));
  expect(host.textContent).toContain('Material deleted.');
  expect(JSON.parse(localStorage.getItem(USER_MATERIALS_KEY)!)).toEqual(occupied ? [unreadable] : []);
  expect(localStorage.getItem(side)).toBe(occupied ? 'older' : JSON.stringify([unreadable]));
  if (!occupied) {
    expect(host.querySelector('[role="status"] .message-caution')?.textContent).toContain('rest of the list was kept');
    expect(host.querySelector('[role="status"]')?.textContent).not.toContain('started a new list');
  }
});
