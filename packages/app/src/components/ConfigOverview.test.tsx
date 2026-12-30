// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import guide from '../../user-guide.md?raw';
import { ConfigOverview } from './ConfigOverview.js';
import { ConfigPartEditors } from './ConfigPartEditors.js';
import { ConfigPanel } from './ConfigPanel.js';
import type { FlightOverrides, FlightTree, SavedConfig } from '../model/design.js';
import * as design from '../model/design.js';
import { describeFlightOverrides } from '../services/flightOverrideSummary.js';
import { activeFlightOverrides } from '../services/flightState.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
const showGrid = (host: HTMLElement, open = true) => act(() => {
  for (const details of host.querySelectorAll<HTMLDetailsElement>('.config-overview')) {
    details.open = open;
    details.dispatchEvent(new Event('toggle'));
  }
});

it('S3c-4 distinguishes same-named recovery parts in column headers and cell button names', () => {
  const host = document.createElement('div'), root = createRoot(host);
  const tree: FlightTree = { components: [{ type: 'stage', children: [
    { type: 'parachute', name: 'Main', id: 'a' },
    { type: 'parachute', name: 'Main', id: 'b' },
  ] }] };
  try {
    act(() => root.render(<ConfigOverview tree={tree} configs={[{ id: 'cfg', name: 'Flight', isDefault: false, motors: {} }]}
      activeConfigId={null} onApply={noop} onShowPart={noop} />));
    showGrid(host);
    const headers = [...host.querySelectorAll('thead th[scope="col"]')].map(el => el.textContent);
    const buttons = [...host.querySelectorAll('tbody td button')].map(el => el.getAttribute('aria-label'));
    for (const name of ['Main (device 1)', 'Main (device 2)']) {
      expect(headers).toContain(`${name}Recovery`);
      expect(buttons.some(label => label?.includes(`${name}:`))).toBe(true);
    }
  } finally { act(() => root.unmount()); }
});

it('S3c-b3 mounts one page per axis only while All configurations is open', () => {
  const host = document.createElement('div'), root = createRoot(host);
  const tree: FlightTree = { components: [{ type: 'stage', children: Array.from({ length: 1000 }, (_, i) => ({
    type: 'streamer', name: `Streamer ${i + 1}`, id: `part-${i + 1}`,
  })) }] };
  const configs = Array.from({ length: 256 }, (_, i) => ({ id: `cfg-${i + 1}`, name: `Flight ${i + 1}`, isDefault: false, motors: {} }));
  const onApply = vi.fn(), onShowPart = vi.fn();
  try {
    // The initial assertion also catches eager mounting without rendering the entire stress matrix on a failing build.
    act(() => root.render(<ConfigOverview tree={tree} configs={configs.slice(0, 1)} activeConfigId={null} onApply={onApply} onShowPart={onShowPart} />));
    expect(host.querySelector('table')).toBeNull();
    act(() => root.render(<ConfigOverview tree={tree} configs={configs} activeConfigId={null} onApply={onApply} onShowPart={onShowPart} />));
    showGrid(host);
    expect(host.querySelectorAll('tbody td button').length).toBeLessThanOrEqual(192);
    for (const label of ['Configuration page', 'Part page']) {
      const select = host.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!;
      act(() => { select.value = select.options[select.options.length - 1]!.value; select.dispatchEvent(new Event('change', { bubbles: true })); });
    }
    const lastCell = [...host.querySelectorAll<HTMLButtonElement>('tbody td button')].at(-1)!;
    expect(lastCell.getAttribute('aria-label')).toContain('Apply Flight 256 — configuration 256; Streamer 1000:');
    act(() => lastCell.click());
    expect(onApply).toHaveBeenCalledWith(configs.at(-1));
    expect(onShowPart).toHaveBeenCalledWith('part-1000', 'recovery');
    showGrid(host, false);
    expect(host.querySelector('table')).toBeNull();
  } finally { act(() => root.unmount()); }
});

it('S3c-g3 sorts across pages and keeps the original numbers for duplicate names', () => {
  const host = document.createElement('div'), root = createRoot(host);
  const names = ['Zulu', 'Alpha', ...Array.from({ length: 14 }, (_, i) => `Flight ${i + 1}`), 'Alpha'];
  const configs: SavedConfig[] = names.map((name, index) => ({
    id: String(index), name, isDefault: index === 0, motors: {},
  }));
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ configurationSort: 'name' }));
  try {
    act(() => root.render(<PrefsProvider><ConfigOverview tree={{ components: [] }} configs={configs}
      activeConfigId={null} onApply={noop} onShowPart={noop} /></PrefsProvider>));
    showGrid(host);
    const labels = () => [...host.querySelectorAll('tbody th button')].map(button => button.getAttribute('aria-label'));
    expect(labels()).toHaveLength(16);
    expect(labels().slice(0, 2)).toEqual(['Apply Alpha — configuration 2', 'Apply Alpha — configuration 17']);
    const page = host.querySelector<HTMLSelectElement>('[aria-label="Configuration page"]')!;
    act(() => { page.value = '1'; page.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(labels()).toEqual(['Apply Zulu — configuration 1']);
  } finally {
    act(() => root.unmount());
    localStorage.removeItem('online-openrocket.prefs.v1');
  }
});

it.each(['creation', 'motor', 'motor-desc', 'name', 'name-desc'] as const)(
  'W3-r16 computes only the configuration labels needed for %s order',
  sort => {
    const host = document.createElement('div'), root = createRoot(host);
    const tree: FlightTree = { components: [{ type: 'stage', children: Array.from({ length: 13 }, (_, i) => ({
      type: 'streamer', id: `part-${i + 1}`,
    })) }] };
    const configs: SavedConfig[] = Array.from({ length: 256 }, (_, i) => ({
      id: `cfg-${i + 1}`, name: null, isDefault: false, motors: {},
    }));
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ configurationSort: sort }));
    const label = vi.spyOn(design, 'savedConfigLabel');
    try {
      const render = (currentTree: FlightTree) => act(() => root.render(<PrefsProvider>
        <ConfigOverview tree={currentTree} configs={configs} activeConfigId={null} onApply={noop} onShowPart={noop} />
      </PrefsProvider>));
      render(tree);
      showGrid(host);
      const needsAll = sort === 'name' || sort === 'name-desc';
      expect(label.mock.calls.map(([config]) => config.id)).toEqual(
        (needsAll ? configs : configs.slice(0, 16)).map(config => config.id));
      label.mockClear();
      const page = host.querySelector<HTMLSelectElement>('[aria-label="Configuration page"]')!;
      act(() => { page.value = '1'; page.dispatchEvent(new Event('change', { bubbles: true })); });
      const visibleConfigs = configs.slice(16, 32);
      expect(label.mock.calls.map(([config]) => config.id)).toEqual(
        (needsAll ? [] : visibleConfigs).map(config => config.id));

      label.mockClear();
      const partPage = host.querySelector<HTMLSelectElement>('[aria-label="Part page"]')!;
      act(() => { partPage.value = '1'; partPage.dispatchEvent(new Event('change', { bubbles: true })); });
      expect(label).toHaveBeenCalledTimes(0);

      const updatedTree = { ...tree, components: [...tree.components, { type: 'stage' as const }] };
      render(updatedTree);
      expect(label.mock.calls).toEqual((needsAll ? configs : visibleConfigs).map(config => [config, updatedTree]));
    } finally {
      act(() => root.unmount());
      label.mockRestore();
      localStorage.removeItem('online-openrocket.prefs.v1');
    }
  },
);

it.each(['', '   '])('J4 r4 names blank configuration headers and navigation (%j)', name => {
  const host = document.createElement('div'), root = createRoot(host);
  const tree: FlightTree = { components: [{ type: 'stage', id: 's', children: [
    { type: 'parallelstage', id: 'p', name },
  ] }] };
  try {
    act(() => root.render(<ConfigOverview tree={tree} configs={[{ id: 'a', name: 'A', isDefault: true, motors: {} }]}
      activeConfigId="a" onApply={noop} onShowPart={noop} />));
    showGrid(host);
    expect(host.querySelector('thead')?.textContent).toContain('Booster (parallel stage)');
    expect(host.querySelector('tbody td button')?.getAttribute('aria-label')).toContain('Show Booster (parallel stage):');
  } finally { act(() => root.unmount()); }
});

it('r3 numbers duplicate mounts in configuration headers and cell navigation labels', () => {
  const input: FlightTree = { components: [{ type: 'stage', children: ['a', 'b'].map(id => ({
    type: 'innertube', id, name: 'Inner Tube', motorMount: true,
  })) }] };
  const host = document.createElement('div'), root = createRoot(host);
  try {
    act(() => root.render(<ConfigOverview tree={input} configs={[{ id: 'x', name: 'X', isDefault: true, motors: {} }]}
      activeConfigId="x" onApply={noop} onShowPart={noop} />));
    showGrid(host);
    expect(host.querySelector('thead')?.textContent).toContain('Inner Tube 1');
    expect(host.querySelector('thead')?.textContent).toContain('Inner Tube 2');
    expect(host.querySelector('tbody td:nth-of-type(2) button')?.getAttribute('aria-label')).toContain('Inner Tube 2:');
  } finally { act(() => root.unmount()); }
});
it.each(['toString', 'constructor', '__proto__'])('ignores inherited entries for component id %s', id => {
  const host = document.createElement('div'), root = createRoot(host);
  const ownTree: FlightTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', id, motorMount: true }, { type: 'parachute', id: `${id}-chute` },
  ] }] };
  try {
    act(() => root.render(<ConfigOverview tree={ownTree} configs={[{ id: 'a', name: 'A', isDefault: true, motors: {} }]}
      activeConfigId="a" onApply={noop} onShowPart={noop} />));
    showGrid(host);
    expect(host.querySelector('tbody td')!.textContent).toBe('No motor');
    expect(host.querySelector('tbody')!.textContent).not.toContain('override');
  } finally { act(() => root.unmount()); }
});

it.each(['constructor', 'toString', '__proto__'])('shows own defaults for prototype-key parts %s with empty override maps', id => {
  const input: FlightTree = { components: [{ type: 'stage', id: 'stage', children: [
    { type: 'bodytube', id, name: 'Mount', motorMount: true },
  ] }] };
  const host = document.createElement('div'), root = createRoot(host);
  try {
    act(() => root.render(<PrefsProvider><ConfigOverview tree={input}
      configs={[{ id: 'A', name: 'A', isDefault: false, motors: {}, ignitions: {} }]}
      activeConfigId="A" onApply={noop} onShowPart={noop} /></PrefsProvider>));
    showGrid(host);
    expect(host.textContent).toContain('No motor');
    expect(host.textContent).not.toContain('undefined');
  } finally { act(() => root.unmount()); host.remove(); }
});
/** CFG-2 replaced CFG-1's read-only summaries with the scoped editors; the destinations are the same rows. */
function PartRows({ tree, overrides }: { tree: FlightTree; overrides: FlightOverrides }) {
  return <ConfigPartEditors tree={tree} overrides={overrides} ownerKey="a" configLabel="Flight A" detached={false}
    onEdit={noop} onEditStart={noop} onEditEnd={noop} onEditCancel={noop} onReset={noop} onResetAll={noop} onEverywhere={noop} />;
}
const tree: FlightTree = { name: 'T', ignitionDefaults: { mount: { event: 'automatic', delay: 0 } }, components: [
  { id: 'top', type: 'stage', name: 'Sustainer', children: [
    { id: 'mount', type: 'bodytube', name: 'Mount', motorMount: true },
    { id: 'chute', type: 'parachute', name: 'Main', deployEvent: 'altitude', deployAltitude: 100 },
    { id: 'streamer', type: 'streamer', name: 'Streamer', deployEvent: 'apogee' },
    { id: 'parallel', type: 'parallelstage', name: 'Boosters', separationEvent: 'burnout' },
  ] },
  { id: 'lower', type: 'stage', name: 'Lower', separationEvent: 'ejection' },
] };
const config: SavedConfig = { id: 'a', name: 'Flight A', isDefault: true,
  motors: { mount: { label: 'C6-5', ignition: { event: 'burnout', delay: 0 }, spec: {
    designation: 'C6-5', diameter: 0.018, length: 0.07, cgX: 0.035, ejectionDelay: 5,
    times: [0, 0.1, 1], thrusts: [0, 6, 0], masses: [0.025, 0.024, 0.012],
  }, meta: {} } as SavedConfig['motors'][string] },
  deployments: { chute: { deployEvent: 'ejection', deployAltitude: 200, deployDelay: 0 } },
  separations: { lower: { separationEvent: 'launch', separationDelay: 2, separationAltitude: 200 },
    top: { separationEvent: 'launch', separationDelay: 2, separationAltitude: 200 } },
  ignitions: { mount: { event: 'launch', delay: 2 }, gone: { event: 'never', delay: 0 } },
};

it('S3c-b8 moves focus to the newly active row heading after applying from its button', () => {
  const host = document.createElement('div'), root = createRoot(host);
  document.body.appendChild(host);
  const configs = [config, { ...config, id: 'b', name: 'Flight B', isDefault: false }];
  const onShowPart = vi.fn();
  function Harness() {
    const [active, setActive] = useState('a');
    return <ConfigOverview tree={tree} configs={configs} activeConfigId={active}
      onApply={cfg => setActive(cfg.id)} onShowPart={onShowPart} />;
  }
  try {
    act(() => root.render(<Harness />));
    showGrid(host);
    const apply = host.querySelector<HTMLButtonElement>('tbody th button')!;
    expect(apply.textContent).toBe('Flight B');
    apply.focus();
    expect(document.activeElement).toBe(apply);
    act(() => apply.click());
    const heading = host.querySelector('tr[aria-current="true"] th')!;
    expect(heading.textContent).toBe('Flight B — active');
    expect(document.activeElement).toBe(heading);
    expect(onShowPart).not.toHaveBeenCalled();
    act(() => host.querySelector<HTMLButtonElement>('tbody tr:first-child td button')!.click());
    expect(onShowPart).toHaveBeenCalledWith('mount', 'ignition');
    expect(document.activeElement).not.toBe(host.querySelector('tr[aria-current="true"] th'));
  } finally { act(() => root.unmount()); host.remove(); }
});

it('S3c-b8 focuses the comparison region when applying moves a row off the current page', () => {
  const host = document.createElement('div'), root = createRoot(host);
  document.body.appendChild(host);
  const motor = config.motors.mount!;
  const makeConfig = (id: string, label: string): SavedConfig => ({
    id, name: null, isDefault: false, motors: { mount: { ...motor, label } },
  });
  const target = makeConfig('target', 'A1');
  const configs = [...Array.from({ length: 16 }, (_, i) => makeConfig(`cfg-${i}`, `B${i + 1}`)), target];
  const onApply = vi.fn((applied: SavedConfig) => {
    const refreshed = makeConfig(applied.id, 'Z1');
    render(configs.map(cfg => cfg.id === applied.id ? refreshed : cfg), applied.id);
  });
  const render = (saved: SavedConfig[], activeId: string) => root.render(<PrefsProvider>
    <ConfigOverview tree={tree} configs={saved} activeConfigId={activeId} onApply={onApply} onShowPart={noop} />
  </PrefsProvider>);
  localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ configurationSort: 'motor' }));
  try {
    act(() => render(configs, 'cfg-0'));
    showGrid(host);
    const region = host.querySelector('[role="region"][aria-label="All configurations"]')!;
    const apply = region.querySelector<HTMLButtonElement>('tbody tr:first-child th button')!;
    expect(apply.textContent).toBe('[A1]');
    apply.focus();
    expect(document.activeElement).toBe(apply);

    act(() => apply.click());
    expect(onApply).toHaveBeenCalledWith(target);
    expect(region.querySelector('tr[aria-current="true"]')).toBeNull();
    expect(document.activeElement).toBe(region);

    const page = host.querySelector<HTMLSelectElement>('[aria-label="Configuration page"]')!;
    act(() => { page.value = '1'; page.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(region.querySelector('tr[aria-current="true"] th')?.textContent).toBe('[Z1] — active');
  } finally {
    act(() => root.unmount());
    host.remove();
    localStorage.removeItem('online-openrocket.prefs.v1');
  }
});

it('S3c-b8 documents the focus destination when applying moves a row off the current page', () => {
  const entry = guide.split('\n').find(line => line.startsWith('**All configurations**, collapsed at the bottom'));
  expect(entry).toContain('If sorting moves the row to another page, focus goes to the comparison table region.');
});

it.each([undefined, 'Unmatched\u202e motor'])(
  'S13a-2-3 shows when an ignition override will apply to a mount with no loaded motor (%j)',
  designation => {
    const host = document.createElement('div'), root = createRoot(host);
    const input: FlightTree = { components: [{ type: 'stage', children: [
      { type: 'bodytube', id: 'other', name: 'Other mount', motorMount: true },
      { type: 'bodytube', id: 'mount', name: 'Test mount', motorMount: true },
    ] }] };
    const saved: SavedConfig = { ...config, motors: { other: config.motors.mount! },
      ...(designation && { unmatchedRefs: { mount: { designation, manufacturer: 'Test', diameter: 0.018, length: 0.07, delay: 0 } } }) };
    const render = (current: SavedConfig) => act(() => root.render(<ConfigOverview tree={input} configs={[current]}
      activeConfigId="a" onApply={noop} onShowPart={noop} />));
    try {
      render(saved);
      showGrid(host);
      const cell = () => host.querySelector<HTMLButtonElement>('tbody td:nth-of-type(2) button')!;
      const status = designation ? 'Unmatched[U+202E] motor (not loaded)' : 'No motor';
      expect(cell().textContent).toContain(status);
      const ignition = 'Launch + delay (timer), delay 2 s (applies when a motor is loaded) — override';
      expect(cell().textContent).toContain(ignition);
      expect(cell().getAttribute('aria-label')).toContain(ignition);
      render({ ...saved, motors: { ...saved.motors, mount: config.motors.mount! } });
      expect(cell().textContent).toContain(' — override');
      expect(cell().textContent).not.toContain('applies when a motor is loaded');
    } finally { act(() => root.unmount()); }
  },
);

describe('CFG-1 comparison and summary', () => {
  it('Dec21:UNLIT-SOURCE-1 compares the charge source in each saved configuration', () => {
    const host = document.createElement('div'), root = createRoot(host);
    const staged = structuredClone(tree);
    staged.components[1]!.children = [{ type: 'bodytube', id: 'source', motorMount: true }];
    const source = config.motors.mount!;
    const powered: SavedConfig = { ...config, ignitions: { mount: { event: 'ejectioncharge', delay: 0 },
      source: { event: 'launch', delay: 0 } },
      separations: undefined, motors: { ...config.motors, source } };
    const plugged: SavedConfig = { ...powered, id: 'b', name: 'Plugged booster',
      motors: { ...powered.motors, source: { ...source, spec: { ...source.spec, ejectionDelay: Infinity } } } };
    try {
      act(() => root.render(<PrefsProvider><ConfigOverview tree={staged} configs={[powered, plugged]}
        activeConfigId={powered.id} onApply={noop} onShowPart={noop} /></PrefsProvider>));
      showGrid(host);
      const cells = [...host.querySelectorAll('tbody tr > td:first-of-type')];
      expect(cells[0]?.textContent).toContain('Lower stage ejection charge');
      expect(cells[1]?.textContent).toContain('Does not ignite because the lower-stage motors are plugged');
    } finally { act(() => root.unmount()); }
  });
  it('Dec21:S7f-b4 distinguishes identical burnout settings with and without a source', () => {
    const host = document.createElement('div'), root = createRoot(host);
    const staged = { components: [
      { type: 'stage', id: 'upper', children: [{ type: 'innertube', id: 'mount', motorMount: true }] },
      // The booster lights at launch, so the upper motor has a burnout to wait for.
      { type: 'stage', id: 'lower', children: [{ type: 'innertube', id: 'lower-mount', motorMount: true },
        { type: 'innertube', id: 'booster', motorMount: true }] },
    ] } satisfies typeof tree;
    const tuple = { event: 'burnout' as const, delay: 2 };
    const saved = { ...config, motors: { ...config.motors, 'lower-mount': config.motors.mount!, booster: config.motors.mount! },
      ignitions: { mount: tuple, 'lower-mount': tuple, booster: { event: 'launch' as const, delay: 0 } } };
    try {
      act(() => root.render(<PrefsProvider><ConfigOverview tree={staged} configs={[saved]}
        activeConfigId={saved.id} onApply={noop} onShowPart={noop} /></PrefsProvider>));
      showGrid(host);
      const cells = host.querySelectorAll('tbody td:nth-child(-n+4)');
      expect(cells).toHaveLength(3);
      expect(cells[0]?.textContent).toContain('Lower stage burnout');
      expect(cells[1]?.textContent).toContain('Does not ignite because no lower stage supplies this event');
      expect(cells[2]?.textContent).not.toContain('Does not ignite');
      // Without the booster's motor nothing below lights, and the upper motor waits for a burnout that never comes.
      const motors = Object.fromEntries(Object.entries(saved.motors).filter(([id]) => id !== 'booster'));
      act(() => root.render(<PrefsProvider><ConfigOverview tree={staged} configs={[{ ...saved, motors }]}
        activeConfigId={saved.id} onApply={noop} onShowPart={noop} /></PrefsProvider>));
      expect(host.querySelectorAll('tbody td:nth-child(-n+4)')[0]?.textContent)
        .toContain('Does not ignite because no lower-stage motor ignites, so there is no burnout to wait for');
    } finally { act(() => root.unmount()); }
  });
  it('Dec21:S3c-b9 suppresses a retained Never delay with or without a loaded motor', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const never = { event: 'never' as const, delay: 5 };
    try {
      act(() => root.render(<PrefsProvider><ConfigOverview tree={tree} activeConfigId="a" onApply={noop} onShowPart={noop}
        configs={[{ ...config, ignitions: { mount: never } }, { ...config, id: 'b', motors: {}, ignitions: { mount: never } }]} />
      </PrefsProvider>));
      showGrid(host);
      const cells = [...host.querySelectorAll('tbody tr')].map(row => row.querySelector('td')?.textContent);
      expect(cells).toHaveLength(2);
      for (const cell of cells) {
        expect(cell).toContain('Never');
        expect(cell).not.toContain('delay 5 s');
      }
      expect(never.delay).toBe(5);
    } finally { act(() => root.unmount()); }
  });
  it('A25:6-4 disables applying another configuration while loading but permits active navigation', () => {
    const host = document.createElement('div'), root = createRoot(host);
    const onApply = vi.fn(), onShowPart = vi.fn();
    const configs = [config, { ...config, id: 'b', name: 'Flight B', isDefault: false }];
    const render = (loading: boolean) => act(() => root.render(<ConfigOverview tree={tree} configs={configs}
      activeConfigId="a" configurationLoading={loading} onApply={onApply} onShowPart={onShowPart} />));
    try {
      render(true);
      showGrid(host);
      const rows = host.querySelectorAll('tbody tr');
      for (const button of rows[1]!.querySelectorAll('button')) {
        expect(button.disabled).toBe(true);
        expect(button.title).toBe('Wait for the motor to finish loading');
        act(() => button.click());
      }
      expect(onApply).not.toHaveBeenCalled(); expect(onShowPart).not.toHaveBeenCalled();
      const active = rows[0]!.querySelector('button')!;
      expect(active.disabled).toBe(false);
      act(() => active.click());
      expect(onShowPart).toHaveBeenCalledWith('mount', 'ignition');
      onShowPart.mockClear();
      render(false);
      act(() => { host.querySelectorAll('tbody tr')[1]!.querySelector('td button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      expect(onApply).toHaveBeenCalledWith(configs[1]);
      expect(onShowPart).toHaveBeenCalledWith('mount', 'ignition');
    } finally { act(() => root.unmount()); }
  });
  it.each(['constructor', 'toString', '__proto__'])('does not invent an inherited configuration override for %s', id => {
    const host = document.createElement('div'), root = createRoot(host);
    const copy: FlightTree = { components: [{ type: 'stage', children: [{ type: 'parachute', id, name: 'Main', deployEvent: 'apogee' }] }] };
    try {
      act(() => root.render(<PrefsProvider><ConfigOverview tree={copy} configs={[{ ...config, motors: {}, deployments: {}, separations: {}, ignitions: {} }]}
        activeConfigId="a" onApply={noop} onShowPart={noop} /></PrefsProvider>));
      showGrid(host);
      expect(host.querySelector('tbody td')!.textContent).not.toContain('override');
    } finally { act(() => root.unmount()); }
  });
  it('N032 All configurations quotes deployment altitude using Altitude', () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ units: { altitude: 'ft', distance: 'km' } }));
    const host = document.createElement('div'), root = createRoot(host);
    const copy = structuredClone(tree);
    copy.components[0]!.children![1]!.deployAltitude = 152.4;
    try {
      act(() => root.render(<PrefsProvider><ConfigOverview tree={copy}
        configs={[{ ...config, deployments: {} }]} activeConfigId="a" onApply={noop} onShowPart={noop} /></PrefsProvider>));
      showGrid(host);
      expect(host.textContent).toContain('500 ft');
      expect(copy.components[0]!.children![1]!.deployAltitude).toBe(152.4);
    } finally { act(() => root.unmount()); localStorage.clear(); }
  });
  it.each([
    ['lowerstageseparation', "Motor ejection charge, delay 2 s (the file's 'lower stage separation' is not supported here)"],
    ['foreign-event', "Motor ejection charge, delay 2 s (the file's 'foreign-event' is not supported here)"],
    ['NEVER', 'Never'],
  ])('CFG-1b shows flown recovery for %s in the grid and Recovery summary', (deployEvent, expected) => {
    const host = document.createElement('div'), root = createRoot(host);
    const tuple = { deployEvent, deployAltitude: 300, deployDelay: 2 };
    const overridden = { ...config, deployments: { chute: tuple } };
    const overrides = { deployments: overridden.deployments };
    const ownTree: FlightTree = { name: 'Own', components: [{ id: 'own', name: 'Own chute', type: 'parachute', ...tuple }] };
    try {
      act(() => root.render(<>
        <ConfigOverview tree={tree} configs={[overridden]} activeConfigId="a" onApply={() => {}} onShowPart={() => {}} />
        <PartRows tree={tree} overrides={overrides} />
        <ConfigOverview tree={ownTree} configs={[config]} activeConfigId="a" onApply={() => {}} onShowPart={() => {}} />
        <PartRows tree={ownTree} overrides={{}} />
      </>));
      showGrid(host);
      const grids = host.querySelectorAll('table');
      expect(grids[0]!.querySelectorAll('td')[1]!.textContent).toBe(`${expected} — override`);
      expect(host.querySelectorAll('#cfg-part-chute p')[1]!.textContent).toBe(`⚠ Caution: This configuration: overridden — ${expected}`);
      expect(grids[1]!.querySelector('td')!.textContent).toBe(expected);
      expect(host.querySelectorAll('#cfg-part-own p')[0]!.textContent).toBe(`Own setting: ${expected}`);
      expect(host.querySelectorAll('#cfg-part-own p')[1]!.textContent).toBe('This configuration: uses own setting');
      expect(describeFlightOverrides(tree, overrides, config.motors, config.name, 'm')!.text).toContain(expected);
    } finally { act(() => root.unmount()); }
  });

  it('is collapsed, uses a keyboard scroll region and semantic table, and marks active/default/override in text', () => {
    const host = document.createElement('div'), root = createRoot(host);
    const onApply = vi.fn(), onShowPart = vi.fn();
    try {
      act(() => root.render(<ConfigOverview tree={tree} configs={[config, { ...config, id: 'b', isDefault: false, motors: {}, deployments: {}, ignitions: {}, separations: {} }]}
        activeConfigId="a" onApply={onApply} onShowPart={onShowPart} />));
      expect(host.querySelector('details')!.open).toBe(false);
      expect(host.querySelector('table')).toBeNull();
      showGrid(host);
      expect(host.querySelector('[role="region"]')!.getAttribute('tabindex')).toBe('0');
      const headers = [...host.querySelectorAll('thead th')].map(th => th.textContent);
      expect(headers).toEqual(['Configuration', 'MountMotor · ignition', 'Main (in Sustainer)Recovery',
        'Streamer (in Sustainer)Recovery', 'BoostersSeparation', 'LowerSeparation']);
      const rows = host.querySelectorAll('tbody tr');
      expect(rows[0]!.textContent).toContain('file default — active');
      expect(rows[1]!.textContent).not.toContain('active');
      expect(rows[0]!.textContent).toContain('C6-5 · Launch + delay (timer), delay 2 s — override');
      expect(rows[0]!.textContent).toContain('Motor ejection charge — override');
      expect(rows[0]!.textContent).toContain('Apogee');
      expect(rows[0]!.textContent).toContain("This stage's motor burnout");
      expect(rows[1]!.textContent).toContain('No motor');
      expect(rows[1]!.textContent).toContain('Altitude (descending), 100 m');
      const labels = [...host.querySelectorAll('button')].map(b => b.getAttribute('aria-label'));
      expect(new Set(labels).size).toBe(labels.length);
      // Review of b9-int, finding 2: the ACTIVE row never re-applies (that resets
      // Undo and replaces the notice bar). Its name is not a button, and its
      // cells only go to the part's row.
      expect(rows[0]!.querySelector('th button')).toBeNull();
      expect(rows[0]!.querySelector('th')!.textContent).toContain('Flight A');
      const cells = rows[0]!.querySelectorAll<HTMLButtonElement>('td button');
      expect(cells[1]!.getAttribute('aria-label')).toBe('Show Main (in Sustainer): Motor ejection charge — override — Flight A, the active configuration');
      act(() => cells[1]!.click());
      expect(onApply).not.toHaveBeenCalled(); expect(onShowPart).toHaveBeenLastCalledWith('chute', 'recovery');
      act(() => cells[0]!.click()); expect(onShowPart).toHaveBeenLastCalledWith('mount', 'ignition');
      act(() => cells[4]!.click()); expect(onShowPart).toHaveBeenLastCalledWith('lower', 'separation');
      expect(onApply).not.toHaveBeenCalled();
      // Another configuration's row applies it: by name, or by a cell that then goes to the part.
      onShowPart.mockClear();
      act(() => { rows[1]!.querySelector('th button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      expect(onApply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'b' })); expect(onShowPart).not.toHaveBeenCalled();
      act(() => rows[1]!.querySelectorAll<HTMLButtonElement>('td button')[1]!.click());
      expect(onApply).toHaveBeenCalledTimes(2); expect(onShowPart).toHaveBeenLastCalledWith('chute', 'recovery');
    } finally { act(() => root.unmount()); }
  });

  it('uses the exact Launch summary filter and provides stable part destinations', () => {
    const host = document.createElement('div'), root = createRoot(host);
    const overrides = activeFlightOverrides([config], 'a', {});
    const summary = describeFlightOverrides(tree, overrides, config.motors, config.name, 'm')!;
    try {
      act(() => root.render(<><ConfigPanel tree={tree} configs={[config]} activeConfigId="a" hasMotors
        onApply={() => {}} onClear={() => {}} onCreate={() => null} onRename={() => {}} onDelete={() => {}} />
        <PartRows tree={tree} overrides={overrides} /></>));
      const chooser = host.querySelector('select')!;
      expect(host.querySelector(`[id="${chooser.getAttribute('aria-describedby')}"]`)!.textContent).toBe(summary.shortText);
      expect(summary.shortText).toContain('parachute'); expect(summary.shortText).toContain('stage'); expect(summary.shortText).toContain('motor mount');
      expect(summary.shortText).not.toContain('Sustainer'); expect(summary.shortText).not.toContain('gone');
      for (const id of ['chute', 'streamer', 'parallel', 'lower']) expect(host.querySelector(`#cfg-part-${id}`)!.getAttribute('tabindex')).toBe('-1');
      expect(host.querySelector('#cfg-part-top')).toBeNull();
    } finally { act(() => root.unmount()); }
  });
});
