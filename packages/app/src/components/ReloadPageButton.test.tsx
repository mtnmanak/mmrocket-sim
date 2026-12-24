// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ReloadPageButton } from './ReloadPageButton.js';
import { setReloadHold } from '../services/swUpdate.js';
import { pageActivity } from '../services/pageActivity.js';
import * as fileSaving from '../services/saveFile.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it('Dec21:S11-2 holds both reload clicks while a file is being saved', async () => {
  const reset = setReloadHold(() => true);
  const saving = vi.spyOn(fileSaving, 'isSavingFile').mockReturnValue(false);
  let finishSave!: () => void;
  const settled = vi.spyOn(fileSaving, 'afterFileSaves').mockReturnValue(new Promise(resolve => { finishSave = resolve; }));
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    act(() => root.render(<ReloadPageButton />));
    saving.mockReturnValue(true);
    act(() => host.querySelector('button')!.click());
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Wait for the save to finish before reloading.');
    expect(reload).not.toHaveBeenCalled();
    saving.mockReturnValue(false);
    await act(async () => finishSave());
    settled.mockReturnValue(new Promise(resolve => { finishSave = resolve; }));
    act(() => host.querySelector('button')!.click());
    const proceed = [...host.querySelectorAll('button')].find(b => b.textContent === 'Reload anyway')!;
    saving.mockReturnValue(true);
    act(() => proceed.click());
    expect(reload).not.toHaveBeenCalled();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Wait for the save to finish before reloading.');
    act(() => host.querySelector('button')!.click());
    expect(reload).not.toHaveBeenCalled();
    saving.mockReturnValue(false);
    await act(async () => finishSave());
    expect(host.querySelector('[role="status"]')?.textContent).not.toContain('Wait for the save to finish');
    act(() => proceed.click());
    expect(reload).toHaveBeenCalledOnce();
  } finally { act(() => root.unmount()); reload.mockRestore(); saving.mockRestore(); settled.mockRestore(); reset(); }
});

it('r2 keeps the warning region mounted and offers an explicit reload for a persistent hold', () => {
  setReloadHold(() => true);
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    act(() => root.render(<ReloadPageButton />));
    const region = host.querySelector('[role="status"]');
    expect(region?.textContent).toBe('');
    act(() => host.querySelector('button')!.click());
    expect(host.querySelector('[role="status"]')).toBe(region);
    expect(region?.textContent).toContain('lose');
    expect(reload).not.toHaveBeenCalled();
    const proceed = [...host.querySelectorAll('button')].find(b => b.textContent === 'Reload anyway');
    expect(proceed).toBeDefined();
    act(() => proceed!.click());
    expect(reload).toHaveBeenCalledOnce();
  } finally { act(() => root.unmount()); reload.mockRestore(); setReloadHold(() => false); }
});

it('S11-2 rechecks for a pending open when confirming a download-failure reload', () => {
  const reset = setReloadHold(() => true);
  const imports = vi.spyOn(pageActivity, 'importsInProgress').mockReturnValue(0);
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    act(() => root.render(<ReloadPageButton />));
    act(() => host.querySelector('button')!.click());
    const proceed = () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Reload anyway')!;
    imports.mockReturnValue(1);
    act(() => proceed().click());
    expect(reload).not.toHaveBeenCalled();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Finish or cancel the pending open');
    imports.mockReturnValue(0);
    act(() => proceed().click());
    expect(reload).toHaveBeenCalledOnce();
  } finally { act(() => root.unmount()); imports.mockRestore(); reload.mockRestore(); reset(); }
});
