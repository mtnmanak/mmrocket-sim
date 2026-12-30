// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrkRocket, type ComponentNode, type RocketTree } from '@online-openrocket/engine';
import { engineTree, findNode, normalizeTree } from '../tree/treeModel.js';
import { preflightAudit } from '../services/preflightAudit.js';
import { loadSession } from '../services/session.js';
import { designStateFromSession } from '../services/sessionRestore.js';
import { DEFAULT_CONDITIONS } from '../services/launchConditions.js';
import { importOrk } from '../services/orkFile.js';
import { PropertyPanel } from './PropertyPanel.js';
import { PreflightAudit } from './PreflightAudit.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('PreflightAudit part navigation', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  it('Dec21:A1118:p12 uses the part type when a name is only spaces', () => {
    const tree: RocketTree = { components: [{ type: 'parachute', id: 'p', name: '   ', deployEvent: 'never' }] };
    act(() => root.render(<PreflightAudit result={preflightAudit(tree, {})} onSelectPart={vi.fn()} />));
    expect(host.querySelector('.preflight-findings strong')?.textContent).toBe('Parachute');
    expect(host.querySelector('.preflight-select')?.textContent?.trim()).toBe('Select “Parachute”');
  });

  it('Dec21:S3d-g3 keeps file text inside the preflight label and button delimiters', () => {
    const name = 'Main\u202E\u0001\u200B”';
    const tree: RocketTree = { components: [{ type: 'parachute', id: 'p', name, deployEvent: 'never', overrideMass: 0.01 }] };
    act(() => root.render(<PreflightAudit result={preflightAudit(tree, {})} onSelectPart={vi.fn()} />));
    const shown = 'Main[U+202E][U+200B][U+201D]';
    expect(host.querySelector('.preflight-findings strong')?.textContent).toBe(shown);
    expect(host.querySelector('.preflight-select')?.textContent?.trim()).toBe(`Select “${shown}”`);
    expect(host.textContent).toContain(`the app could not compare ${shown}.`);
  });

  it.each([
    ['parachute', 'surfaceDensity', 0.067, Math.PI * 0.15 ** 2 * 0.067 + 6 * 0.3 * 0.0003, 6 * 0.3 * 0.0003],
    ['parachute', 'lineDensity', 0.0003, Math.PI * 0.15 ** 2 * 0.067 + 6 * 0.3 * 0.0003, Math.PI * 0.15 ** 2 * 0.067],
    ['streamer', 'surfaceDensity', 0.067, 0.5 * 0.05 * 0.067, 0],
    ['shockcord', 'lineDensity', 0.0003, 0.3 * 0.0003, 0],
  ] as const)('screens restored %s %s at zero and selects its unchanged kernel-backed part',
    (type, field, positiveDensity, positiveMass, zeroMass) => {
      for (const density of [positiveDensity, 0]) {
        const recovery: ComponentNode = { type, id: 'recovery', name: 'Restored recovery', deployEvent: 'apogee',
          diameter: 0.3, lineCount: 6, lineLength: 0.3, stripLength: 0.5, stripWidth: 0.05, cordLength: 0.3,
          surfaceMaterialName: 'Ripstop nylon', surfaceDensity: 0.067,
          lineMaterialName: 'Thread (heavy-duty)', lineDensity: 0.0003, [field]: density };
        const storedTree: RocketTree = { components: [{ type: 'stage', id: 'stage', children: [
          { type: 'bodytube', id: 'body', length: 0.4, outerRadius: 0.025, thickness: 0.001,
            materialName: 'Cardboard', density: 680, children: [recovery,
              ...(type === 'shockcord' ? [{ type: 'parachute', id: 'main', deployEvent: 'apogee' } as ComponentNode] : [])] },
        ] }] };
        localStorage.setItem('online-openrocket.session.v1', JSON.stringify({ tree: storedTree,
          mountMotors: {}, launch: DEFAULT_CONDITIONS, configLayers: 1, savedConfigs: [], savedAt: Date.now() }));
        const session = loadSession();
        localStorage.removeItem('online-openrocket.session.v1');
        expect(session).not.toBeNull();
        const tree = designStateFromSession(session, { legacyMaxMotorLengthM: null }).state.tree;
        expect(findNode(tree, 'recovery')![field]).toBe(density);
        const before = structuredClone(tree);
        const flown = OrkRocket.buildTree(engineTree(tree));
        const expectedMass = density === 0 ? zeroMass : positiveMass;
        // Geometry times SI density, within 0.5 micrograms across kernel runtimes.
        expect(flown.componentInfo('recovery').mass).toBeCloseTo(expectedMass, 9);
        const result = preflightAudit(tree, {});
        expect(result.unknownMaterialCount).toBe(0);
        if (density === 0) {
          expect(result.findings).toEqual([expect.objectContaining({ kind: 'material-density',
            part: { id: 'recovery', name: 'Restored recovery' }, density: expect.objectContaining({ field, value: 0 }),
          })]);
          act(() => root.render(<PreflightAudit result={result} onSelectPart={id => {
            root.render(<PropertyPanel tree={tree} node={findNode(tree, id)!} onPatch={() => {}} />);
          }} />));
          act(() => host.querySelector<HTMLButtonElement>('.preflight-select')!.click());
          expect(host.querySelector<HTMLInputElement>('input[aria-label="Component name"]')?.value).toBe('Restored recovery');
        } else expect(result.findings).toEqual([]);
        expect(flown.componentInfo('recovery').mass).toBeCloseTo(expectedMass, 9);
        expect(tree).toEqual(before);
      }
    });

  it.each([
    ['launchlug', 'Balsa', 10000, 170, 17, 7550],
    ['railbutton', 'Delrin', 30000, 1420, 105, 14200],
  ])('screens imported %s bulk material and selects its editor without changing inputs',
    (type, material, badDensity, goodDensity, min, max) => {
      const xml = (density: number) => `<openrocket version="1.10"><rocket><name>Material audit</name>
        <subcomponents><stage><subcomponents><bodytube><name>Body</name><length>0.4</length>
        <radius>0.025</radius><thickness>0.001</thickness><subcomponents>
        <${type}><name>Imported guide</name><material type="bulk" density="${density}">${material}</material></${type}>
        <parachute><name>Main</name><deployevent>apogee</deployevent></parachute>
        </subcomponents></bodytube></subcomponents></stage></subcomponents></rocket></openrocket>`;
      const tree = importOrk(xml(badDensity)).tree;
      const guide = tree.components[0]!.children![0]!.children!.find(n => n.type === type)!;
      expect(guide).toMatchObject({ density: badDensity, materialName: material });
      const before = structuredClone(tree);
      const result = preflightAudit(tree, {});
      expect(result.findings).toEqual([expect.objectContaining({
        kind: 'material-density', part: { id: guide.id, name: 'Imported guide' },
        density: { field: 'density', unit: 'kg/m³', value: badDensity, min, max },
      })]);
      expect(result.unknownMaterialCount).toBe(0);
      act(() => root.render(<PreflightAudit result={result} onSelectPart={id => {
        root.render(<PropertyPanel tree={tree} node={findNode(tree, id)!} onPatch={() => {}} />);
      }} />));
      act(() => host.querySelector<HTMLButtonElement>('.preflight-select')!.click());
      expect(host.querySelector<HTMLInputElement>('input[aria-label="Component name"]')?.value).toBe('Imported guide');
      expect(tree).toEqual(before);
      expect(preflightAudit(importOrk(xml(goodDensity)).tree, {}).findings).toEqual([]);
    });

  it.each(['fairing', 'protuberance'] as const)(
    'does not offer an absent mass note for a restored legacy %s override', type => {
      const tree = normalizeTree({ components: [{ type: 'stage', id: 'stage', name: 'Airframe',
        overrideMass: 0.5, overrideSubcomponentsMass: true, overrideCGX: 0.2,
        children: [{ type: 'bodytube', id: 'body', length: 0.4, outerRadius: 0.025, children: [
          { type, id: 'legacy', name: 'Legacy appendage', mass: 0.03, overrideMass: 1 } as unknown as ComponentNode,
          { type: 'masscomponent', id: 'payload', name: 'Payload', overrideMass: 0.01 },
          { type: 'parachute', id: 'main', deployEvent: 'apogee' },
        ] }] }] });
      const legacy = findNode(tree, 'legacy')!;
      expect(legacy.overrideMass).toBe(1);
      const before = structuredClone(tree);
      act(() => root.render(<PropertyPanel tree={tree} node={legacy} onPatch={() => {}} />));
      expect(host.querySelector('.override-suppressed')).toBeNull();
      expect(host.querySelector('input[aria-label="Mass override"]')).toBeNull();
      if (type === 'fairing') expect(host.textContent).toContain('overrides do not apply to camera shrouds');
      const result = preflightAudit(tree, {});
      expect(result.findings).toEqual([expect.objectContaining({
        kind: 'covered-mass', part: { id: 'payload', name: 'Payload' }, target: 'mass-note',
      })]);
      expect(result.uncheckedMassParts).toEqual([]);
      act(() => root.render(<PreflightAudit result={result} onSelectPart={id => {
        root.render(<PropertyPanel tree={tree} node={findNode(tree, id)!} onPatch={() => {}} />);
      }} />));
      act(() => host.querySelector<HTMLButtonElement>('.preflight-select')!.click());
      expect(host.querySelector('.override-suppressed')?.textContent).toContain('Airframe');
      expect(host.querySelector('.override-suppressed')?.textContent).toMatch(/mass/i);
      expect(tree).toEqual(before);
    });

  it.each([
    [{ type: 'bodytube', id: 'bad', name: 'Light tube', overrideMass: 0.001 }, {}, 'bad', 'caution', undefined],
    [{ type: 'bodytube', id: 'bad', name: 'Material tube', density: 10000, materialName: 'Balsa' }, {}, 'bad', 'caution', undefined],
    [{ type: 'bodytube', id: 'bad', children: [{ type: 'parachute', id: 'never', name: 'Main', deployEvent: 'never' }] }, {}, 'never', 'danger', 'deployment'],
    [{ type: 'bodytube', id: 'bad' }, { overrideMass: 2, overrideSubcomponentsMass: true }, 'stage', 'caution', undefined],
    [{ type: 'bodytube', id: 'bad', overrideMass: 0.1, overrideSubcomponentsMass: true,
      children: [{ type: 'masscomponent', id: 'child', name: 'Payload', overrideMass: 0.01 }] }, {}, 'child', 'information', 'mass-note'],
    [{ type: 'bodytube', id: 'bad', overrideMass: 0.1,
      children: [{ type: 'masscomponent', id: 'child', name: 'Payload', overrideMass: 0.01 }] }, {}, 'bad', 'information', undefined],
  ])('selects the part named by each check without editing the design', (body, stage, expectedId, tier, target) => {
    const tree: RocketTree = { components: [{ type: 'stage', id: 'stage', name: 'Airframe', ...stage,
      children: [body as ComponentNode, { type: 'bodytube', id: 'bay', children: [
        { type: 'streamer', id: 'streamer', deployEvent: 'apogee' },
      ] }] }] };
    const before = structuredClone(tree);
    let selected: ComponentNode | null = null;
    const select = vi.fn((id: string) => { selected = findNode(tree, id); });
    const result = preflightAudit(tree, { bad: 0.1 });
    act(() => root.render(<PreflightAudit result={result} onSelectPart={select} />));
    const button = host.querySelector<HTMLButtonElement>('button')!;
    expect(button.type).toBe('button');
    expect(button.disabled).toBe(false);
    button.focus(); expect(document.activeElement).toBe(button);
    act(() => button.click());
    expect(select).toHaveBeenCalledExactlyOnceWith(expectedId, target);
    expect(selected).toBe(findNode(tree, expectedId));
    expect(tree).toEqual(before);
    if (tier !== 'information') {
      expect(host.querySelector(`.message-${tier}`)?.textContent).toContain(tier === 'danger' ? 'Danger:' : 'Caution:');
    }
    expect(host.textContent).toContain('Advice only');
    expect(host.textContent).toContain('does not block Launch');
  });

  it('selects the stage for a design with no recovery', () => {
    const select = vi.fn();
    const result = preflightAudit({ components: [{ type: 'stage', id: 's', name: 'Airframe' }] }, {});
    act(() => root.render(<PreflightAudit result={result} onSelectPart={select} />));
    act(() => host.querySelector<HTMLButtonElement>('button')!.click());
    expect(select).toHaveBeenCalledExactlyOnceWith('s', undefined);
    expect(host.textContent).toContain('Danger:');
  });

  it('links an existing warning and gives an honest empty/unknown state', () => {
    const tree: RocketTree = { components: [{ type: 'stage', id: 's' }] };
    act(() => root.render(<PreflightAudit result={preflightAudit(tree, {}, ['[Warning.NO_RECOVERY_DEVICE]'])} onSelectPart={vi.fn()} />));
    expect(host.querySelector('a')?.getAttribute('href')).toBe('#design-notes');
    expect(host.querySelector('.message-danger')).toBeNull();
    const unknown: RocketTree = { components: [{ type: 'bodytube', id: 'b', name: 'Tube', density: 1000,
      overrideMass: 2, children: [{ type: 'parachute', id: 'p' }] }] };
    act(() => root.render(<PreflightAudit result={preflightAudit(unknown, {})} onSelectPart={vi.fn()} />));
    expect(host.textContent).toContain('No findings from these checks');
    expect(host.textContent).toContain('Computed mass unavailable');
    expect(host.textContent).toContain('1 material density');
    expect(host.textContent).not.toMatch(/safe to fly|passed|certif/i);
  });
});
