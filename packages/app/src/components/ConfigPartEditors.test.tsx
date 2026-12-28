// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ConfigPartEditors, overrideScopeText } from './ConfigPartEditors.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import type { FlightOverrides, FlightTree } from '../model/design.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tree: FlightTree = { name: 'T', components: [
  { id: 'top', type: 'stage', name: 'Sustainer', children: [
    { id: 'chute', type: 'parachute', name: 'Main', deployEvent: 'altitude', deployAltitude: 100, deployDelay: 0 },
    { id: 'streamer', type: 'streamer', name: 'Ribbon', deployEvent: 'apogee' },
  ] },
  { id: 'lower', type: 'stage', name: 'Booster', separationEvent: 'ejection', children: [
    { id: 'drogue', type: 'parachute', name: 'Drogue', deployEvent: 'ejection' },
  ] },
] };
const overrides: FlightOverrides = {
  deployments: { chute: { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 1 } },
  separations: { lower: { separationEvent: 'launch', separationDelay: 2, separationAltitude: 200 },
    top: { separationEvent: 'launch', separationDelay: 2, separationAltitude: 200 } },
};

function setup(props: Partial<Parameters<typeof ConfigPartEditors>[0]> = {}, withPrefs = false) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const handlers = { onEdit: vi.fn(), onEditStart: vi.fn(), onEditEnd: vi.fn(), onEditCancel: vi.fn(),
    onReset: vi.fn(), onResetAll: vi.fn(), onEverywhere: vi.fn() };
  const render = (next: Partial<Parameters<typeof ConfigPartEditors>[0]> = {}) => act(() => {
    const editors = <ConfigPartEditors tree={tree} overrides={overrides} ownerKey="a" configLabel="Flight A" detached={false}
      {...handlers} {...props} {...next} />;
    root.render(withPrefs ? <PrefsProvider>{editors}</PrefsProvider> : editors);
  });
  render();
  const row = (id: string) => host.querySelector<HTMLElement>(`[id="cfg-part-${id}"]`)!;
  const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
  const buttonIn = (el: Element, text: string) => [...el.querySelectorAll('button')].find(b => b.textContent === text);
  const cleanup = () => { act(() => root.unmount()); host.remove(); };
  return { host, row, click, buttonIn, handlers, render, cleanup };
}

describe('CFG-2 Recovery and Stages rows', () => {
  it('RECOVERY-CHARGES-1 names free places for duplicate devices and explains when there are none', () => {
    const design = structuredClone(tree);
    const loose = { type: 'masscomponent', id: 'loose', name: 'Spare', mass: 0.002, massComponentType: 'deploymentcharge' } as const;
    const sustainer = design.components[0]!;
    sustainer.children!.push({ id: 'second-main', type: 'parachute', name: 'Main' }, loose);
    design.components[1]!.children![0]!.name = 'Main';
    const { host, row, render, cleanup } = setup({ tree: design, chargeEditor: {
      onAdd: vi.fn(), onRemove: vi.fn(), onAssign: vi.fn(), onEdit: vi.fn(),
      numericEdit: { onEditStart: vi.fn(), onEditEnd: vi.fn(), onEditRollback: vi.fn() },
    } }, true);
    try {
      const group = () => host.querySelector('[aria-label="Charges without a parachute or streamer"]')!;
      const labels = Array.from(group().querySelectorAll('option'), option => option.textContent);
      expect(labels.filter(label => label?.startsWith('Main') && label.endsWith(', primary'))).toEqual([
        'Main (in Sustainer) (device 1), primary', 'Main (in Sustainer) (device 3), primary', 'Main (in Booster), primary',
      ]);
      const selectedRows = ['chute', 'second-main', 'drogue'].map(id => row(id));
      const names = ['Main (in Sustainer) (device 1)', 'Main (in Sustainer) (device 3)', 'Main (in Booster)'];
      expect.soft(selectedRows.map(el => el.querySelector('strong')?.textContent)).toEqual(names);
      expect.soft(selectedRows.map(el => el.querySelector('button[aria-label^="Add primary"]')?.getAttribute('aria-label')))
        .toEqual(names.map(name => `Add primary charge for ${name}`));
      expect.soft(group().textContent).toContain('nothing says which parachute or streamer they belong to.');
      expect.soft(host.textContent).toContain('Charges are the same in every flight configuration. Their weight counts for the whole flight.');
      expect.soft(row('chute').querySelector('.deployment-charge-header')?.textContent).toBe('Primary chargenoneAdd');
      render({ tree: { components: [{ ...sustainer, children: [loose] }] } });
      expect(group().textContent).toContain('No free charge positions.');
      expect(group().querySelector('select')).toBeNull();
      expect(host.textContent).not.toContain('Charges are the same in every flight configuration.');
    } finally { cleanup(); }
  });

  it('RECOVERY-CHARGES-1 explains a covering override beside the stored charge weight', () => {
    const design = structuredClone(tree);
    const charge = { type: 'masscomponent', id: 'charge', massComponentType: 'deploymentcharge',
      mass: 0.002, chargeFor: 'chute', chargeRole: 'primary' } as const;
    const stage = design.components[0]!;
    stage.children!.push(charge);
    stage.overrideMass = 0.8;
    stage.overrideSubcomponentsMass = true;
    const { row, render, cleanup } = setup({ tree: design, chargeEditor: {
      onAdd: vi.fn(), onRemove: vi.fn(), onAssign: vi.fn(), onEdit: vi.fn(),
      numericEdit: { onEditStart: vi.fn(), onEditEnd: vi.fn(), onEditRollback: vi.fn() },
    } }, true);
    const weight = () => row('chute').querySelector<HTMLInputElement>('[aria-label^="Primary charge weight"]')!;
    const hint = "Not added to the rocket's weight: the mass override of Sustainer stands for everything inside it.";
    try {
      expect(weight().value).toBe('2');
      expect.soft(row('chute').textContent).toContain(hint);
      const description = weight().getAttribute('aria-describedby');
      expect.soft(description && document.getElementById(description)?.textContent).toBe(hint);
      render({ tree: { ...design, components: [{ ...stage, overrideSubcomponentsMass: false }, design.components[1]!] } });
      expect(row('chute').textContent).not.toContain(hint);
    } finally { cleanup(); }
  });

  it('RECOVERY-CHARGES-1 closes the calculator and announces the charge only when the edit was taken', () => {
    const onUse = vi.fn(() => false);
    const { host, row, click, cleanup } = setup({ chargeEditor: {
      onAdd: vi.fn(), onRemove: vi.fn(), onAssign: vi.fn(), onEdit: vi.fn(),
      numericEdit: { onEditStart: vi.fn(), onEditEnd: vi.fn(), onEditRollback: vi.fn() },
      calculator: { typed: () => ({ boreM: 0.1, lengthM: 0.3, heightM: 100, pins: { type: '2-56', count: 2 } }), onTyped: vi.fn(), onUse,
        source: () => ({ bay: { boreM: null, lengthM: null, front: null, back: null, nose: null }, opening: { heightM: null, source: 'unknown' },
          siteAltitudeM: 0, padTemperatureK: 288.15, wholeKg: null, pushedKg: null, travelM: null }) },
    } }, true);
    const announced = () => Array.from(host.querySelectorAll('[role="status"]'), el => el.textContent).join('');
    try {
      const open = row('chute').querySelector('[aria-label="Calculate backup charge for Main (in Sustainer)"]')!;
      expect(open.getAttribute('aria-expanded')).toBe('false');
      click(open);
      expect(open.getAttribute('aria-expanded')).toBe('true');
      const use = row('chute').querySelector('button[aria-label^="Use "]')!;
      const grams = /[0-9.]+/.exec(use.textContent)![0];
      click(use);
      expect(onUse).toHaveBeenCalledExactlyOnceWith('chute', 'backup', Number(grams));
      expect(row('chute').querySelector('.charge-calculator')).not.toBeNull();
      expect(announced()).toBe('');
      onUse.mockReturnValue(true);
      click(use);
      expect(row('chute').querySelector('.charge-calculator')).toBeNull();
      expect(announced()).toBe(`Backup charge for Main (in Sustainer) set to ${grams} g.`);
    } finally { cleanup(); }
  });

  it('neutralises controls and inner quotes in the configuration scope label', () => {
    expect(overrideScopeText('Field\n\u202e“North”', false)).toBe('Override for “Field[U+202E][U+201C]North[U+201D]” only');
  });
  it('J4 r2 S7b-g4 gives whitespace-only stage rows and their recovery labels a name', () => {
    const blank = structuredClone(tree);
    blank.components[1]!.name = '   ';
    const { row, cleanup } = setup({ tree: blank });
    try {
      expect(row('lower').querySelector('strong')!.textContent).toBe('Stage');
      expect(row('drogue').querySelector('strong')!.textContent).toBe('Drogue (in Stage)');
    } finally { cleanup(); }
  });
  it('row 142: Recovery and Stages share separate radio and wrapping text cells', () => {
    const { row, click, buttonIn, cleanup } = setup();
    try {
      for (const id of ['chute', 'lower']) {
        click(buttonIn(row(id), 'Edit…')!);
        const scope = row(id).querySelector('.flight-scope')!;
        expect(scope).not.toBeNull();
        expect(scope.querySelector('legend')?.textContent).toBe('Apply changes to');
        for (const label of scope.querySelectorAll('label')) {
          expect([...label.children].map(child => child.tagName)).toEqual(['INPUT', 'SPAN']);
          expect(label.querySelector('input')?.type).toBe('radio');
          expect(label.querySelector('span')?.textContent).not.toBe('');
        }
      }
    } finally { cleanup(); }
  });

  it('list every recovery device and every lower stage, never the top stage, with own and flown text', () => {
    const { host, row, cleanup } = setup();
    try {
      expect([...host.querySelectorAll('section')].map(s => s.getAttribute('aria-label'))).toEqual(['Recovery', 'Stages']);
      expect(row('top')).toBeNull();
      expect(row('chute').querySelector('strong')!.textContent).toBe('Main (in Sustainer)');
      expect(row('drogue').querySelector('strong')!.textContent).toBe('Drogue (in Booster)');
      expect(row('lower').querySelector('strong')!.textContent).toBe('Booster');
      const lines = (id: string) => [...row(id).querySelectorAll('p')].map(p => p.textContent);
      // D7 I10 (carried from the retired FlightOverrideBanner): the own setting
      // says when it is not the one that flies, and an override that flies
      // differently is a Caution note, in words as well as colour.
      expect(lines('chute')).toEqual(['Own setting: Altitude (descending), 100 m (328.1 ft) — not flown in this configuration',
        '⚠ Caution: This configuration: overridden — Motor ejection charge, delay 1 s']);
      expect(lines('streamer')).toEqual(['Own setting: Apogee', 'This configuration: uses own setting']);
      expect(lines('lower')).toEqual(["Own setting: This stage's ejection charge — not flown in this configuration",
        '⚠ Caution: This configuration: overridden — Launch, delay 2 s']);
      expect(row('chute').querySelector('p.message-caution')).not.toBeNull();
      expect(row('streamer').querySelector('.message-tier')).toBeNull();
    } finally { cleanup(); }
  });

  it('keeps a stored override that flies the same as the own setting quiet, and says so (D7 I10)', () => {
    // An ejection deployment never reads its altitude, so this override flies
    // exactly what the drogue's own setting flies.
    const same: FlightOverrides = { deployments: { drogue: { deployEvent: 'ejection', deployAltitude: 999, deployDelay: 0 } } };
    const { row, cleanup } = setup({ overrides: same });
    try {
      const lines = [...row('drogue').querySelectorAll('p')].map(p => p.textContent);
      expect(lines).toEqual(["Own setting: Motor ejection charge",
        'This configuration: overridden — Motor ejection charge (flies the same as the own setting)']);
      expect(row('drogue').querySelector('.message-tier')).toBeNull();
    } finally { cleanup(); }
  });

  it('opens the inline editor in the override scope only when the active owner overrides the part', () => {
    const { row, click, buttonIn, cleanup } = setup();
    try {
      expect(row('chute').querySelector('.config-part-editor')).toBeNull();
      click(buttonIn(row('chute'), 'Edit…')!);
      const radios = [...row('chute').querySelectorAll<HTMLInputElement>('fieldset input[type="radio"]')];
      expect(row('chute').querySelector('fieldset legend')!.textContent).toBe('Apply changes to');
      expect(radios.map(r => r.parentElement!.textContent!.trim())).toEqual([
        "Change the part's own setting — every configuration that uses it", 'Override for “Flight A” only']);
      expect(radios.map(r => r.checked)).toEqual([false, true]);
      expect(row('chute').querySelector('select')!.value).toBe('ejection');
      expect(buttonIn(row('chute'), 'Use the override everywhere')).toBeDefined();
      click(buttonIn(row('streamer'), 'Edit…')!);
      expect([...row('streamer').querySelectorAll<HTMLInputElement>('fieldset input')].map(r => r.checked)).toEqual([true, false]);
      expect(row('streamer').querySelector('select')!.value).toBe('apogee');
      expect(buttonIn(row('streamer'), 'Use the override everywhere')).toBeUndefined();
      expect(buttonIn(row('streamer'), 'Reset to own setting')).toBeUndefined();
    } finally { cleanup(); }
  });

  it('offers only the own setting without an owner, and names the working settings when detached', () => {
    const { row, click, buttonIn, render, cleanup } = setup({ configLabel: null, detached: false, overrides: {} });
    try {
      // With no configuration the row does not claim one (review of CFG-2).
      expect(row('chute').textContent).toContain('The working settings: uses own setting');
      expect(row('chute').textContent).not.toContain('This configuration');
      click(buttonIn(row('chute'), 'Edit…')!);
      expect(row('chute').querySelector('fieldset')).toBeNull();
      expect(row('chute').textContent).toContain("Changes the part's own setting");
      render({ configLabel: null, detached: true, overrides, ownerKey: 'working' });
      click(buttonIn(row('chute'), 'Edit…')!);
      expect(row('chute').querySelectorAll('fieldset label')[1]!.textContent!.trim()).toBe('Override in the working settings only');
      expect(row('chute').textContent).toContain('The working settings: overridden');
    } finally { cleanup(); }
  });

  it('routes own-scope edits as a one-field patch and override edits as the whole override tuple', () => {
    const { row, click, buttonIn, handlers, cleanup } = setup();
    try {
      click(buttonIn(row('chute'), 'Edit…')!);
      const select = row('chute').querySelector('select')!;
      act(() => { select.value = 'launch'; select.dispatchEvent(new Event('change', { bubbles: true })); });
      const node = expect.objectContaining({ id: 'chute' });
      expect(handlers.onEdit).toHaveBeenLastCalledWith(node, 'override',
        { deployEvent: 'launch', deployAltitude: 200, deployDelay: 1 }, { deployEvent: 'launch' }, false);
      click(row('chute').querySelector('fieldset input')!);
      act(() => { select.value = 'apogee'; select.dispatchEvent(new Event('change', { bubbles: true })); });
      expect(handlers.onEdit).toHaveBeenLastCalledWith(node, 'own',
        { deployEvent: 'apogee', deployAltitude: 100, deployDelay: 0 }, { deployEvent: 'apogee' }, false);
      const delay = row('chute').querySelector<HTMLInputElement>('[aria-label="Main (in Sustainer) deploy delay (s)"]')!;
      act(() => { delay.focus(); });
      expect(handlers.onEditStart).toHaveBeenCalledTimes(1);
      act(() => { delay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      expect(handlers.onEditCancel).toHaveBeenCalledTimes(1);
      click(buttonIn(row('chute'), 'Reset to own setting')!);
      expect(handlers.onReset).toHaveBeenCalledExactlyOnceWith(node);
      click(row('chute').querySelectorAll('fieldset input')[1]!);
      click(buttonIn(row('chute'), 'Use the override everywhere')!);
      expect(handlers.onEverywhere).toHaveBeenCalledExactlyOnceWith(node);
    } finally { cleanup(); }
  });

  it('offers a section reset only when a listed part is overridden, naming only those parts', () => {
    const { host, click, buttonIn, handlers, render, cleanup } = setup();
    try {
      const recovery = 'Reset all recovery overrides in this configuration';
      const stage = 'Reset all stage overrides in this configuration';
      click(buttonIn(host, recovery)!);
      expect(handlers.onResetAll).toHaveBeenLastCalledWith('recovery', ['chute']);
      click(buttonIn(host, stage)!);
      expect(handlers.onResetAll).toHaveBeenLastCalledWith('separation', ['lower']);
      // A stored override on the top stage is not a row, so it offers no section reset.
      render({ overrides: { separations: { top: overrides.separations!['top']! } } });
      expect(buttonIn(host, recovery)).toBeUndefined();
      expect(buttonIn(host, stage)).toBeUndefined();
    } finally { cleanup(); }
  });

  it.each(['chute', 'lower'])('returns focus to Edit when using the %s override everywhere', id => {
    const { row, click, buttonIn, handlers, render, cleanup } = setup();
    try {
      handlers.onEverywhere.mockImplementation(() => render({ overrides: {} }));
      const edit = buttonIn(row(id), 'Edit…')!;
      click(edit);
      const everywhere = buttonIn(row(id), 'Use the override everywhere')!;
      everywhere.focus();
      click(everywhere);
      expect(everywhere.isConnected).toBe(false);
      expect(document.activeElement).toBe(edit);
    } finally { cleanup(); }
  });
});

describe('CFG-3 ports from the Design deployment fields (ruling D2a moved their editor here)', () => {
  const chuteTree = (deployEvent: unknown): FlightTree => ({ name: 'T', components: [
    { id: 'top', type: 'stage', name: 'Sustainer', children: [
      { id: 'p1', type: 'parachute', name: 'Main', deployEvent, deployAltitude: 300 } as FlightTree['components'][number],
    ] },
  ] });

  it('RECOV-CASE: the Deploy at menu shows the event the kernel flies, not its first option', () => {
    const { row, click, buttonIn, render, cleanup } = setup({ tree: chuteTree('Altitude'), overrides: {} });
    try {
      click(buttonIn(row('p1'), 'Edit…')!);
      expect(row('p1').querySelector('select')!.value).toBe('altitude');
      render({ tree: chuteTree('NEVER') });
      expect(row('p1').querySelector('select')!.value).toBe('never');
      render({ tree: chuteTree(undefined) });
      expect(row('p1').querySelector('select')!.value).toBe('ejection');
    } finally { cleanup(); }
  });

  it.each(['deploy', 'separation'])('S3c-16 steps and types a negative %s altitude', verb => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'km' } }));
    const id = verb === 'deploy' ? 'chute' : 'lower';
    const key = verb === 'deploy' ? 'deployAltitude' : 'separationAltitude';
    const { row, click, buttonIn, handlers, cleanup } = setup({ overrides: verb === 'deploy'
      ? { deployments: { chute: { deployEvent: 'altitude', deployAltitude: -10, deployDelay: 0 } } }
      : { separations: { lower: { separationEvent: 'altitude', separationAltitude: -10, separationDelay: 0 } } } }, true);
    try {
      click(buttonIn(row(id), 'Edit…')!);
      const el = row(id).querySelector<HTMLInputElement>(`input[aria-label$=" ${verb} altitude (km)"]`)!;
      act(() => el.focus());
      act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
      expect(handlers.onEdit).toHaveBeenCalledOnce();
      expect(handlers.onEdit.mock.lastCall?.[3][key]).toBeLessThan(-10);
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, '-20');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(handlers.onEdit).toHaveBeenCalledTimes(2);
      expect(handlers.onEdit.mock.lastCall?.[3][key]).toBeLessThan(0);
      expect(el.getAttribute('aria-invalid')).not.toBe('true');
      act(() => {
        // -1e308 m is finite and below the event-altitude floor.
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, '-1e305');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(handlers.onEdit).toHaveBeenCalledTimes(2);
      expect(el.getAttribute('aria-invalid')).toBe('true');
    } finally { cleanup(); localStorage.removeItem('online-openrocket.prefs.v1'); }
  });

  it.each(['km', 'm'])('J6 flags a deployment altitude outside display representability (%s)', unit => {
    // Was PropertyPanel.limits: 1e306 km is finite as typed and infinite in SI.
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: unit, distance: 'ft' } }));
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const onEdit = vi.fn();
    try {
      act(() => root.render(<PrefsProvider>
        <ConfigPartEditors tree={chuteTree('altitude')} overrides={{}} ownerKey="a" configLabel={null} detached={false}
          onEdit={onEdit} onEditStart={vi.fn()} onEditEnd={vi.fn()} onEditCancel={vi.fn()}
          onReset={vi.fn()} onResetAll={vi.fn()} onEverywhere={vi.fn()} />
      </PrefsProvider>));
      act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Edit…')!.click());
      const el = host.querySelector<HTMLInputElement>(`input[aria-label="Main deploy altitude (${unit})"]`)!;
      act(() => el.focus());
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, unit === 'km' ? '1e306' : '1e308');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(onEdit).not.toHaveBeenCalled();
      expect(el.getAttribute('aria-invalid')).toBe('true');
    } finally {
      act(() => root.unmount());
      host.remove();
      localStorage.clear();
    }
  });
});
