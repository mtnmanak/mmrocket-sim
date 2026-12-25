// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { SavedFlightPlots } from './SavedFlightPlots.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const apply = vi.fn();
const current = { panels: ['altitude', 'stabilityPercent'], comparison: 'phase' };
const render = () => act(() => root.render(<PrefsProvider><SavedFlightPlots current={current} onApply={apply} /></PrefsProvider>));
const click = (text: string) => act(() => Array.from(host.querySelectorAll('button')).find(b => b.textContent === text)!.click());
const name = (value: string) => act(() => {
  const input = host.querySelector('input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
beforeEach(() => { localStorage.clear(); apply.mockClear(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('keeps independent plot saves by two stale tabs across reload', () => {
  render();
  const otherHost = document.body.appendChild(document.createElement('div'));
  const other = createRoot(otherHost);
  try {
    act(() => other.render(<PrefsProvider><SavedFlightPlots current={current} onApply={apply} /></PrefsProvider>));
    name('Ascent'); click('Save current plots');
    const input = otherHost.querySelector('input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Coast');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => otherHost.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    act(() => root.unmount()); root = createRoot(host); render();
    expect(Array.from(host.querySelectorAll('option')).slice(1).map(option => option.textContent)).toEqual(['Ascent', 'Coast']);
  } finally { act(() => other.unmount()); otherHost.remove(); }
});

it('S3c-b3 saves, reloads, recalls, renames and deletes a viewer layout with undo and focus', () => {
  render(); name(' Coast '); click('Save current plots');
  expect(host.textContent).toContain('Saved Coast.');
  act(() => root.unmount()); root = createRoot(host); render();
  act(() => { const select = host.querySelector('select')!; select.value = select.options[1]!.value; select.dispatchEvent(new Event('change', { bubbles: true })); });
  click('Apply'); expect(apply).toHaveBeenLastCalledWith(current);
  name('Landing'); click('Rename');
  expect(host.querySelector('option:last-child')!.textContent).toBe('Landing');
  act(() => Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Delete')!.focus());
  click('Delete'); expect(host.querySelectorAll('option')).toHaveLength(1);
  expect(document.activeElement).toBe(Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Undo delete'));
  click('Undo delete'); expect(host.querySelector('option:last-child')!.textContent).toBe('Landing');
  expect(document.activeElement).toBe(host.querySelector('select'));
});
it('W4I merge: Delete moves focus once, to Undo delete, and only when it held focus', () => {
  render(); name('Coast'); click('Save current plots');
  const choose = () => act(() => { const select = host.querySelector('select')!; select.value = select.options[1]!.value; select.dispatchEvent(new Event('change', { bubbles: true })); });
  choose();
  const select = host.querySelector('select')!;
  let chooserFocus = 0;
  select.addEventListener('focus', () => { chooserFocus += 1; });
  act(() => Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Delete')!.focus());
  click('Delete');
  expect(chooserFocus).toBe(0);
  expect(document.activeElement).toBe(Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Undo delete'));
  click('Undo delete');
  choose();
  const outside = document.createElement('button');
  document.body.append(outside);
  act(() => outside.focus());
  click('Delete');
  expect(document.activeElement).toBe(outside);
  outside.remove();
});
it.each(['Apply', 'Rename', 'Delete', 'Save current plots'])('Dec21:S3d-b7 handles external deletion with focus on %s', label => {
  render(); name('Coast'); click('Save current plots');
  const focused = [...host.querySelectorAll('button')].find(button => button.textContent === label)!;
  const key = 'online-openrocket.prefs.v1';
  act(() => focused.focus());
  act(() => { focused.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null })); });
  expect(document.activeElement).toBe(focused);
  act(() => {
    const newValue = JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), flightPlots: [] });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
  });
  expect(host.querySelectorAll('option')).toHaveLength(1);
  expect(document.activeElement).toBe(label === 'Save current plots' ? focused : host.querySelector('select'));
});

it('Dec21:S3d-b7 leaves focus on the page after Delete, Undo and external deletion', () => {
  render(); name('Coast'); click('Save current plots');
  const selector = host.querySelector('select')!;
  act(() => [...host.querySelectorAll('button')].find(button => button.textContent === 'Delete')!.focus());
  click('Delete');
  click('Undo delete');
  expect(document.activeElement).toBe(selector);
  act(() => selector.blur());
  expect(document.activeElement).toBe(document.body);

  const key = 'online-openrocket.prefs.v1';
  act(() => {
    const newValue = JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), flightPlots: [] });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
  });
  expect(selector.options).toHaveLength(1);
  expect(document.activeElement).toBe(document.body);
});

it.each(['randomUUID', 'crypto'])('saves distinct layouts, reloads and applies them without %s', missing => {
  vi.stubGlobal('crypto', missing === 'crypto' ? undefined : { getRandomValues: crypto.getRandomValues.bind(crypto) });
  render(); name('Coast'); click('Save current plots');
  expect(host.textContent).toContain('Saved Coast.');
  name('Landing'); click('Save current plots');
  expect(host.textContent).toContain('Saved Landing.');
  const ids = Array.from(host.querySelectorAll('option')).slice(1).map(option => option.value);
  expect(ids).toHaveLength(2);
  expect(ids.every(id => id.length > 0 && id.length <= 100)).toBe(true);
  expect(new Set(ids).size).toBe(2);
  expect(JSON.parse(localStorage.getItem('online-openrocket.prefs.v1')!)).toMatchObject({
    flightPlots: [{ ...current, name: 'Coast', id: ids[0] }, { ...current, name: 'Landing', id: ids[1] }],
  });
  act(() => root.unmount()); root = createRoot(host); render();
  expect(Array.from(host.querySelectorAll('option')).slice(1).map(option => option.value)).toEqual(ids);
  for (const id of ids) {
    act(() => { const select = host.querySelector('select')!; select.value = id; select.dispatchEvent(new Event('change', { bubbles: true })); });
    click('Apply'); expect(apply).toHaveBeenLastCalledWith(current);
  }
  expect(apply).toHaveBeenCalledTimes(2);
});
it('rejects blank and duplicate names, preserves the original, and loads corrupt preferences safely', () => {
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ flightPlots: [null, { panels: 'bad' }] }));
  render(); click('Save current plots'); expect(host.querySelector('[role="alert"]')!.textContent).toContain('Enter a name');
  name('Coast'); click('Save current plots'); name('COAST'); click('Save current plots');
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('already used');
  expect(host.querySelectorAll('option')).toHaveLength(2);
});
it('reports storage failure beside the saved layouts and keeps them usable this session', () => {
  render(); vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  name('Coast'); click('Save current plots'); click('Apply');
  expect(apply).toHaveBeenCalledWith(current);
  expect(host.textContent).toContain('only for this session');
});

it.each(['read and write', 'write only'])('keeps each plot once when storage blocks %s', blocked => {
  const deny = () => { throw new DOMException('Site data is blocked', 'SecurityError'); };
  const read = blocked === 'read and write' ? vi.spyOn(localStorage, 'getItem').mockImplementation(deny) : undefined;
  const write = vi.spyOn(localStorage, 'setItem').mockImplementation(deny);
  try {
    render();
    name('A'); click('Save current plots');
    name('B'); click('Rename');
    name('C'); click('Save current plots');
    const names = () => [...host.querySelectorAll('option')].slice(1).map(o => o.textContent);
    expect(names()).toEqual(['B', 'C']);
    name('D'); click('Save current plots');
    expect(names()).toEqual(['B', 'C', 'D']);
  } finally { read?.mockRestore(); write.mockRestore(); }
});

it('undoes deletion with the row as it existed in storage when deleted', () => {
  render(); name('Coast'); click('Save current plots');
  const key = 'online-openrocket.prefs.v1';
  const latest = JSON.parse(localStorage.getItem(key)!);
  latest.flightPlots[0].name = 'Renamed in another tab';
  localStorage.setItem(key, JSON.stringify(latest));
  click('Delete'); click('Undo delete');
  expect(host.querySelector('option:last-child')?.textContent).toBe('Renamed in another tab');
});
