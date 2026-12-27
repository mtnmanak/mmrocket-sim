// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DesignConfirms } from './DesignConfirms.js';
import { FormatLossDialog } from './FormatLossDialog.js';
import { FATAL_ERROR_BAR_CHANGE } from '../services/fatalErrorBar.js';
import { checkFormatLossOf } from '../services/formatLoss.js';
import { ConfigPartEditors } from './ConfigPartEditors.js';
import { DesignFlightSetting } from './DesignFlightSetting.js';
import type { FlightTree } from '../model/design.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { EMPTY_DESIGN_SAVE_MESSAGE } from '../tree/treeModel.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const noop = () => {};

it.each([['rkt', '.rkt'], ['cdx1', '.CDX1']] as const)('Dec21:A0922:142 exposes the %s losses to keyboard users', (format, ext) => {
  const close = vi.fn();
  act(() => root.render(<FormatLossDialog report={{ format, losses: ['Launch settings omitted', 'Fin fillets omitted'], refused: null }}
    confirm onClose={close} onSave={noop} onSaveOrk={noop} />));
  const dialog = host.querySelector('[role="dialog"]')!;
  const region = dialog.querySelector<HTMLElement>('[role="region"][aria-label="Items lost on save"]')!;
  expect(region).not.toBeNull();
  expect([...region.querySelectorAll('li')].map(item => item.textContent)).toEqual(['Launch settings omitted', 'Fin fillets omitted']);
  expect(region.tabIndex).toBe(0);
  const buttons = [...dialog.querySelectorAll('button')];
  expect(buttons.map(button => button.textContent)).toEqual(['Save .ork instead', `Save ${ext} anyway`, 'Cancel']);
  expect(document.activeElement).toBe(buttons[0]);

  const tabTrapped = (shiftKey = false) => !document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',
    { key: 'Tab', shiftKey, bubbles: true, cancelable: true }));
  buttons[2]!.focus();
  expect(tabTrapped()).toBe(true);
  expect(document.activeElement).toBe(region);
  expect(tabTrapped()).toBe(false);
  expect(tabTrapped(true)).toBe(true);
  expect(document.activeElement).toBe(buttons[2]);
  buttons[0]!.focus();
  expect(tabTrapped(true)).toBe(false);
  region.focus();
  expect(document.activeElement).toBe(region);
  region.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  expect(close).toHaveBeenCalledOnce();
});

it('Dec21:A0922:142 a loss dialog that waited behind the error bar focuses its save button, not the list', () => {
  const bar = document.createElement('div');
  bar.className = 'fatal-error-bar';
  document.body.append(bar);
  act(() => root.render(<FormatLossDialog report={{ format: 'rkt', losses: ['Launch settings omitted'], refused: null }}
    confirm onClose={noop} onSave={noop} onSaveOrk={noop} />));
  act(() => { bar.remove(); document.dispatchEvent(new Event(FATAL_ERROR_BAR_CHANGE)); });
  expect(document.activeElement?.textContent).toBe('Save .ork instead');
});

it.each([false, true])('lossy save/refusal has one operation block; refused=%s', refused => {
  act(() => root.render(<FormatLossDialog report={{ format: 'rkt', losses: ['Launch settings omitted'], refused: refused ? 'Cannot save this geometry' : null }}
    confirm onClose={noop} onSave={noop} onSaveOrk={noop} />));
  expect(host.querySelectorAll('.message-tier')).toHaveLength(1);
  expect(host.querySelector(refused ? '.message-danger' : '.message-caution')).not.toBeNull();
  expect([...host.querySelectorAll('button')].some(b => b.textContent === 'Save .rkt anyway')).toBe(!refused);
});

it.each(['rkt', 'cdx1'] as const)('offers only Close when the empty design cannot save as %s or ORK', format => {
  act(() => root.render(<FormatLossDialog report={{ format, losses: [], refused: EMPTY_DESIGN_SAVE_MESSAGE, orkFallback: false }}
    confirm onClose={noop} onSave={noop} onSaveOrk={noop} />));
  expect([...host.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Close']);
  expect(host.textContent).not.toContain('.ork');
});

it.each([
  ['rkt', 1, 'The RockSim file format (.rkt) can\'t store 1 item from this design. If you save as .rkt, these will be lost:'],
  ['cdx1', 2, 'The RASAero II file format (.CDX1) can\'t store 2 items from this design. If you save as .CDX1, these will be lost:'],
] as const)('the %s loss dialog names the file format and points to the native format', (format, n, sentence) => {
  const losses = ['Launch settings omitted', 'Fin fillets omitted'].slice(0, n);
  act(() => root.render(<FormatLossDialog report={{ format, losses, refused: null, ...(format === 'cdx1' ? { hasMachAlt: true } : {}) }} confirm={false} onClose={noop} onSave={noop} onSaveOrk={noop} />));
  const program = format === 'rkt' ? 'RockSim' : 'RASAero II';
  const ext = format === 'rkt' ? '.rkt' : '.CDX1';
  expect(host.querySelector('h2')?.textContent).toBe(`What the ${program} file format (${ext}) can't store`);
  expect(host.textContent).toContain(sentence);
  expect(host.textContent).toContain('Save as .ork to keep the design in the app’s native format.');
  expect(host.textContent?.includes('Save .ork leaves out the RASAero Mach-Alt table. Save .CDX1 keeps it.')).toBe(format === 'cdx1');
  expect(host.textContent).not.toContain("can't hold");
});

it.each([false, true])('Dec21:S1d-b9 explains the .ork Mach-Alt exception once (incomplete: %s)', incomplete => {
  const report = incomplete ? checkFormatLossOf('cdx1', () => { throw new Error('unfinished'); }, true)
    : { format: 'cdx1' as const, hasMachAlt: true as const, refused: 'Cannot save this geometry', losses: [] };
  act(() => root.render(<FormatLossDialog report={report} confirm onClose={noop} onSave={noop} onSaveOrk={noop} />));
  expect(host.textContent?.match(/Save as \.ork to keep the design/g)).toHaveLength(1);
  expect(host.textContent).toContain('Save .ork leaves out the RASAero Mach-Alt table.');
  // Not beside a refusal: that format was just refused. An unfinished check has no count and no list of losses.
  expect(host.textContent?.includes('Save .CDX1 keeps it.')).toBe(incomplete);
  expect(host.textContent).not.toMatch(/can't store \d|will be lost/);
  expect(host.textContent).toContain('Save .ork instead');
});

it.each([false, true])('New keeps protected replacement quiet; unprotected=%s', unprotected => {
  act(() => root.render(<DesignConfirms tree={{ name: 'Test', components: [] }} unprotected={unprotected}
    lossDialog={null} setLossDialog={noop} saveLossy={noop} confirmNew setConfirmNew={noop} replaceLoss={null}
    startNewDesign={noop} onSaveOrk={async () => ({ kind: 'cancelled' })} pendingOpen={null} setPendingOpen={noop}
    prepareOpenOrk={() => async () => {}} shareOffer={null} setShareOffer={noop} applyImported={async () => {}}
    shroudPrompt={null} setShroudPrompt={noop} hasOpenMotorQuestion={false} onConvertShrouds={noop} />));
  expect(host.querySelectorAll('.message-danger')).toHaveLength(unprotected ? 1 : 0);
  expect(host.textContent).toContain('Save .ork first');
});

it('a lossy last save puts its exact losses in the one Danger block, directly above the buttons (D7 §5, G21)', () => {
  const loss = 'You saved “Before.rkt”, but it does not keep: launch settings.';
  const confirms = (over: Partial<Parameters<typeof DesignConfirms>[0]>) => <DesignConfirms tree={{ name: 'Test', components: [] }}
    lossDialog={null} setLossDialog={noop} saveLossy={noop} confirmNew={false} setConfirmNew={noop} replaceLoss={loss}
    startNewDesign={noop} onSaveOrk={async () => ({ kind: 'cancelled' })} pendingOpen={null} setPendingOpen={noop}
    prepareOpenOrk={() => async () => {}} shareOffer={null} setShareOffer={noop} applyImported={async () => {}}
    shroudPrompt={null} setShroudPrompt={noop} hasOpenMotorQuestion={false} onConvertShrouds={noop} {...over} />;
  for (const over of [{ confirmNew: true }, { pendingOpen: new File([''], 'next.ork') },
    { shareOffer: { name: 'Linked', tree: { name: 'Linked', components: [] }, notes: [], motors: {} } }]) {
    act(() => root.render(confirms(over)));
    const blocks = host.querySelectorAll('.message-danger');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.querySelector('.replacement-loss')?.textContent).toBe(loss);
    expect(blocks[0]!.nextElementSibling?.classList.contains('modal-actions')).toBe(true);
    act(() => root.render(<></>));
  }
});

// Ported from the retired FlightOverrideBanner (CFG-3 moved its job to the
// configuration rows and Design's read-only block): the same rule, on both.
it.each([false, true])('recovery override ignores dormant altitude but marks an effective change: %s', effective => {
  const edit = vi.fn();
  const chute = { type: 'parachute', id: 'p', name: 'Main', deployEvent: 'apogee', deployAltitude: 100, deployDelay: 0 } as const;
  const tree: FlightTree = { name: 'T', components: [{ type: 'stage', id: 's', name: 'Sustainer', children: [chute] }] };
  const overrides = { deployments: { p: { deployEvent: 'apogee', deployAltitude: 300, deployDelay: effective ? 1 : 0 } } };
  act(() => root.render(<PrefsProvider>
    <ConfigPartEditors tree={tree} overrides={overrides} ownerKey="a" configLabel="Flight" detached={false}
      onEdit={edit} onEditStart={noop} onEditEnd={noop} onEditCancel={noop} onReset={noop} onResetAll={noop} onEverywhere={noop} />
    <DesignFlightSetting tree={tree} node={chute} context={{ overrides, configLabel: 'Flight', detached: false }} />
  </PrefsProvider>));
  // One Caution on the row and one on Design's block, or none at all.
  expect(host.querySelectorAll('.message-caution')).toHaveLength(effective ? 2 : 0);
  expect(host.textContent!.includes('not flown')).toBe(effective);
  expect(host.textContent!.includes('flies the same as the own setting')).toBe(!effective);
  expect(edit).not.toHaveBeenCalled();
});
