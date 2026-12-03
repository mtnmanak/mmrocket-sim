// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { PropertyPanel } from './PropertyPanel.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { betweenFinAnglesAmong, finAnglesAmong, frameContaining } from '../tree/mountAngle.js';
import { massObjectParentRadius } from '../tree/solidContext.js';
import { estimateMotorRoom } from '../tree/motorRoom.js';
import { bodyDragReference, protuberanceCd, protuberanceDeliveredCd, suppressingAncestor, updateNode } from '../tree/treeModel.js';
import { finTabFit } from '../tree/fitHelpers.js';
import { tubeWrapGeometry } from '../services/tubeWrapGuide.js';
import { designMaterials } from '../services/designMaterials.js';
import { INITIAL_UNITS, noticeQuantity } from '../prefs/units.js';

// A30-6 r3 style: spy on the walk's exported entry point, passing through to
// real geometry. Spying on findParent misses calls inside its own module.
vi.mock('../tree/mountAngle.js', async importOriginal => {
  const real = await importOriginal<typeof import('../tree/mountAngle.js')>();
  return { ...real, frameContaining: vi.fn(real.frameContaining),
    finAnglesAmong: vi.fn(real.finAnglesAmong), betweenFinAnglesAmong: vi.fn(real.betweenFinAnglesAmong) };
});
vi.mock('../tree/solidContext.js', async importOriginal => {
  const real = await importOriginal<typeof import('../tree/solidContext.js')>();
  return { ...real, massObjectParentRadius: vi.fn(real.massObjectParentRadius) };
});
vi.mock('../tree/motorRoom.js', async importOriginal => {
  const real = await importOriginal<typeof import('../tree/motorRoom.js')>();
  return { ...real, estimateMotorRoom: vi.fn(real.estimateMotorRoom) };
});
vi.mock('../tree/treeModel.js', async importOriginal => {
  const real = await importOriginal<typeof import('../tree/treeModel.js')>();
  return { ...real, bodyDragReference: vi.fn(real.bodyDragReference), protuberanceCd: vi.fn(real.protuberanceCd),
    suppressingAncestor: vi.fn(real.suppressingAncestor),
    protuberanceDeliveredCd: vi.fn(real.protuberanceDeliveredCd) };
});
vi.mock('../tree/fitHelpers.js', async importOriginal => {
  const real = await importOriginal<typeof import('../tree/fitHelpers.js')>();
  return { ...real, finTabFit: vi.fn(real.finTabFit) };
});
vi.mock('../services/tubeWrapGuide.js', async importOriginal => {
  const real = await importOriginal<typeof import('../services/tubeWrapGuide.js')>();
  return { ...real, tubeWrapGeometry: vi.fn(real.tubeWrapGeometry) };
});
vi.mock('../services/designMaterials.js', async importOriginal => {
  const real = await importOriginal<typeof import('../services/designMaterials.js')>();
  return { ...real, designMaterials: vi.fn(real.designMaterials) };
});
// Expose the picker's packed-radius input without loading a catalogue. The
// parent-radius walk itself stays real; no motor/preset data is pinned here.
vi.mock('./PresetPicker.js', () => ({
  PresetPicker: ({ parentRadius }: { parentRadius?: number }) => <output data-testid="packed-radius">{parentRadius}</output>,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
let patches: Partial<ComponentNode>[];
const onPatch = (patch: Partial<ComponentNode>) => { patches.push(patch); };
const fins = (): ComponentNode => ({ id: 'fins', type: 'freeformfinset', finCount: 3,
  crossSection: 'rounded', points: [[0, 0], [0.04, 0.04], [0.08, 0.04], [0.12, 0]],
  thickness: 0.003, position: { method: 'top', offset: 0 } });
const tube = (children: ComponentNode[], patch: Partial<ComponentNode> = {}): ComponentNode => ({
  id: 'body', type: 'bodytube', length: 0.5, outerRadius: 0.03, thickness: 0.001, children, ...patch,
});
const treeOf = (body: ComponentNode): RocketTree => ({ name: 'Memo tests',
  components: [{ id: 'stage', type: 'stage', children: [body] }] });
const bump = (patch: Partial<ComponentNode> = {}): ComponentNode => ({
  id: 'bump', type: 'protuberance', width: 0.02, height: 0.01, length: 0.06,
  count: 1, dragClass: 'plate', plateAngle: Math.PI / 4, ...patch,
} as ComponentNode);

// The panel receives no roll prop in App. A range update re-renders its parent
// with the same tree/node, exactly the Design roll path under test.
function DesignRoll({ tree, node }: { tree: RocketTree; node: ComponentNode }) {
  const [roll, setRoll] = useState(0);
  return <>
    <input type="range" aria-label="Test Design roll" value={roll} min={0} max={360}
      onInput={e => setRoll(Number(e.currentTarget.value))} />
    <output data-testid="roll">{roll}</output>
    <PropertyPanel tree={tree} node={node} onPatch={onPatch} />
  </>;
}
const show = (tree: RocketTree, node: ComponentNode) => act(() => root.render(
  <PrefsProvider><DesignRoll tree={tree} node={node} /></PrefsProvider>,
));
const rollTwice = () => {
  for (const angle of [30, 60]) {
    act(() => {
      const input = host.querySelector<HTMLInputElement>('[aria-label="Test Design roll"]')!;
      input.value = String(angle);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.querySelector('[data-testid="roll"]')!.textContent).toBe(String(angle));
  }
};
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')]
  .find(b => b.textContent?.includes(text))!;
const stats = () => [...host.querySelectorAll('.comp-stats')]
  .find(el => el.textContent?.includes('frontal'))!.textContent!;
const packedRadius = () => Number(host.querySelector('[data-testid="packed-radius"]')!.textContent);

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  patches = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

describe('A30-7 PropertyPanel render walks', () => {
  it('reuses the snap frame on roll and refreshes it after a fin edit with the selected node unchanged', () => {
    const node: ComponentNode = { id: 'button', type: 'railbutton', angleOffset: 0 };
    const body = tube([node]);
    const tree = treeOf(body);
    // The fins are on a different tube: both the selected node AND its parent
    // retain identity when these fins change. A parent-only cache is stale.
    tree.components[0]!.children!.push(tube([fins()], { id: 'fin-can' }));
    show(tree, node);
    const before = vi.mocked(frameContaining).mock.calls.length;
    expect(before).toBeGreaterThan(0);
    const onFinBefore = vi.mocked(finAnglesAmong).mock.calls.length;
    const betweenBefore = vi.mocked(betweenFinAnglesAmong).mock.calls.length;
    expect(onFinBefore).toBeGreaterThan(0);
    expect(betweenBefore).toBeGreaterThan(0);
    const title = button('on a fin').title;
    rollTwice();
    expect.soft(vi.mocked(frameContaining).mock.calls.length).toBe(before);
    expect.soft(vi.mocked(finAnglesAmong).mock.calls.length).toBe(onFinBefore);
    expect.soft(vi.mocked(betweenFinAnglesAmong).mock.calls.length).toBe(betweenBefore);
    const edited = treeOf(body);
    edited.components[0]!.children!.push(tube([{ ...fins(), rotation: Math.PI / 6 }], { id: 'fin-can' }));
    expect(edited.components[0]!.children![0]).toBe(body);
    show(edited, node);
    expect(vi.mocked(frameContaining).mock.calls.length).toBeGreaterThan(before);
    expect(vi.mocked(finAnglesAmong).mock.calls.length).toBeGreaterThan(onFinBefore);
    expect(vi.mocked(betweenFinAnglesAmong).mock.calls.length).toBeGreaterThan(betweenBefore);
    expect(button('on a fin').title).not.toBe(title);
    act(() => button('on a fin').click());
    expect(patches.at(-1)!.angleOffset).toBeCloseTo(Math.PI / 6, 10);
  });

  it('refreshes snap choices for a selected-node edit and angle-unit change', () => {
    const node: ComponentNode = { id: 'button', type: 'railbutton', angleOffset: 0 };
    const tree = treeOf(tube([node, fins()]));
    show(tree, node);
    // Keep the tree identity: nearestAngle reads the passed selected node too.
    show(tree, { ...node, angleOffset: 2 });
    act(() => button('on a fin').click());
    expect(patches.at(-1)!.angleOffset).toBeCloseTo(2 * Math.PI / 3, 10);
    const angleUnit = host.querySelector<HTMLSelectElement>('[aria-label="Angle unit"]')!;
    act(() => {
      angleUnit.value = 'rad';
      angleUnit.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(button('on a fin').title).toContain('2.09 rad');
  });

  it('reuses the parachute parent-radius walk on roll and refreshes after a parent-only edit', () => {
    const node: ComponentNode = { id: 'chute', type: 'parachute' };
    const tree = treeOf(tube([node]));
    show(tree, node);
    expect(massObjectParentRadius).not.toHaveBeenCalled();
    act(() => button('Choose from preset database').click());
    expect(packedRadius()).toBeCloseTo(0.029, 10);
    const before = vi.mocked(massObjectParentRadius).mock.calls.length;
    expect(before).toBeGreaterThan(0);
    rollTwice();
    expect.soft(vi.mocked(massObjectParentRadius).mock.calls.length).toBe(before);
    show(updateNode(tree, 'body', { outerRadius: 0.05 }), node);
    expect(vi.mocked(massObjectParentRadius).mock.calls.length).toBeGreaterThan(before);
    expect(packedRadius()).toBeCloseTo(0.049, 10);
  });

  it('refreshes the packed radius when selection changes within an unchanged tree', () => {
    const node: ComponentNode = { id: 'chute', type: 'parachute' };
    const second: ComponentNode = { id: 'second-chute', type: 'parachute' };
    const tree = treeOf(tube([node, { id: 'inner', type: 'innertube', outerRadius: 0.015,
      thickness: 0.001, length: 0.2, children: [second] }]));
    show(tree, node);
    act(() => button('Choose from preset database').click());
    expect(packedRadius()).toBeCloseTo(0.029, 10);
    show(tree, second);
    expect(packedRadius()).toBeCloseTo(0.014, 10);
    show(tree, { ...second, type: 'streamer' });
    expect(host.querySelector('[data-testid="packed-radius"]')!.textContent).toBe('');
  });

  it('reuses motor-room estimation on roll and refreshes after a parent-only length edit', () => {
    const node: ComponentNode = { id: 'mount', type: 'innertube', motorMount: true,
      length: 0.2, outerRadius: 0.015, thickness: 0.001, position: { method: 'bottom', offset: 0 } };
    const tree = treeOf(tube([node]));
    show(tree, node);
    expect(host.textContent).toContain(`Room for ${noticeQuantity('motorDimensions', 0.5, INITIAL_UNITS)}`);
    const before = vi.mocked(estimateMotorRoom).mock.calls.length;
    expect(before).toBeGreaterThan(0);
    rollTwice();
    expect.soft(vi.mocked(estimateMotorRoom).mock.calls.length).toBe(before);
    show(updateNode(tree, 'body', { length: 0.7 }), node);
    expect(vi.mocked(estimateMotorRoom).mock.calls.length).toBeGreaterThan(before);
    expect(host.textContent).toContain(`Room for ${noticeQuantity('motorDimensions', 0.7, INITIAL_UNITS)}`);
    act(() => button('Estimate').click());
    expect(patches.at(-1)!.maxMotorLength).toBeCloseTo(0.7, 10);
  });

  it('gates motor-room estimation on a displayed mount field and refreshes on selection', () => {
    const node: ComponentNode = { id: 'mount', type: 'innertube', motorMount: true,
      length: 0.2, outerRadius: 0.015, thickness: 0.001, position: { method: 'bottom', offset: 0 } };
    const second = { ...node, id: 'second-mount', motorOverhang: 0.05 };
    const tree = treeOf(tube([node, second]));
    show(tree, { ...node, motorMount: false });
    expect(estimateMotorRoom).not.toHaveBeenCalled();
    show(tree, node);
    act(() => button('Estimate').click());
    expect(patches.at(-1)!.maxMotorLength).toBeCloseTo(0.5, 10);
    show(tree, second);
    act(() => button('Estimate').click());
    expect(patches.at(-1)!.maxMotorLength).toBeCloseTo(0.55, 10);
    const before = vi.mocked(estimateMotorRoom).mock.calls.length;
    // No Max motor length field exists for a chute, even with a stray flag.
    show(tree, { id: 'stray', type: 'parachute', motorMount: true });
    expect(vi.mocked(estimateMotorRoom).mock.calls.length).toBe(before);
  });

  it('reuses the protuberance blocker walk on roll and refreshes after an ancestor-only override edit', () => {
    const node = bump();
    const tree = treeOf(tube([node]));
    show(tree, node);
    const before = vi.mocked(suppressingAncestor).mock.calls.length;
    expect(before).toBeGreaterThan(0);
    expect(stats()).not.toContain('None of it is reaching');
    rollTwice();
    expect.soft(vi.mocked(suppressingAncestor).mock.calls.length).toBe(before);
    show(updateNode(tree, 'body', { overrideCD: 0.5, overrideSubcomponentsCD: true }), node);
    expect(vi.mocked(suppressingAncestor).mock.calls.length).toBeGreaterThan(before);
    expect(stats()).toContain('None of it is reaching the flight right now');
    show(tree, node);
    expect(stats()).not.toContain('None of it is reaching');
  });

  it('refreshes the blocker when selecting a protuberance under a different ancestor', () => {
    const node = bump();
    const second = bump({ id: 'second-bump' });
    const tree = treeOf(tube([node, { id: 'covered', type: 'innertube', length: 0.2,
      overrideCD: 0.5, overrideSubcomponentsCD: true, children: [second] }]));
    show(tree, node);
    expect(stats()).not.toContain('None of it is reaching');
    show(tree, second);
    expect(stats()).toContain('None of it is reaching the flight right now');
  });

  it('defers protuberance walks until the selected type needs their values', () => {
    const node = bump();
    const tree = treeOf(tube([node], { overrideCD: 0.5, overrideSubcomponentsCD: true }));
    show(tree, { ...node, type: 'parachute' });
    expect(protuberanceDeliveredCd).not.toHaveBeenCalled();
    // Other components have their own override toggles, but the protuberance
    // stats blocker must be computed when switching type without changing id.
    const before = vi.mocked(suppressingAncestor).mock.calls.length;
    show(tree, node);
    expect(vi.mocked(suppressingAncestor).mock.calls.length).toBeGreaterThan(before);
    expect(protuberanceDeliveredCd).toHaveBeenCalled();
    expect(stats()).toContain('None of it is reaching the flight right now');
  });

  it('reuses delivered protuberance Cd on roll and refreshes when the airframe changes around the same node', () => {
    const node = bump();
    const tree = treeOf(tube([node]));
    show(tree, node);
    const before = vi.mocked(protuberanceDeliveredCd).mock.calls.length;
    expect(before).toBeGreaterThan(0);
    const initial = host.querySelector('.comp-stats strong')!.textContent;
    rollTwice();
    expect.soft(vi.mocked(protuberanceDeliveredCd).mock.calls.length).toBe(before);
    show(updateNode(tree, 'body', { outerRadius: 0.06 }), node);
    expect(vi.mocked(protuberanceDeliveredCd).mock.calls.length).toBeGreaterThan(before);
    const value = vi.mocked(protuberanceDeliveredCd).mock.results.at(-1)!.value as number;
    expect(stats()).toContain(`+${value.toFixed(5)}`);
    expect(host.querySelector('.comp-stats strong')!.textContent).not.toBe(initial);
  });

  it('refreshes delivered Cd for a selected-node-only frontal-area edit', () => {
    const node = bump();
    const tree = treeOf(tube([node]));
    show(tree, node);
    const before = vi.mocked(protuberanceDeliveredCd).mock.results.at(-1)!.value as number;
    show(tree, { ...node, width: 0.04 });
    const after = vi.mocked(protuberanceDeliveredCd).mock.results.at(-1)!.value as number;
    expect(after).toBeCloseTo(2 * before, 10);
    expect(stats()).toContain(`+${after.toFixed(5)}`);
  });

  it.each(['streamlined', 'streamlinedbase', 'fairing'])(
    'reuses an unmeasured %s body probe on roll and refreshes after an airframe edit', kind => {
      const node = kind === 'fairing'
        ? { id: 'shroud', type: 'fairing', width: 0.02, height: 0.01, length: 0.06 } as ComponentNode
        : bump({ dragClass: kind });
      // Nothing survives bodyOnlyComponents: the real kernel probe returns
      // the deliberately uncached fallback, rather than a measured cache hit.
      const tree: RocketTree = { name: 'No body', components: [{ id: 'stage', type: 'stage', children: [node] }] };
      show(tree, node);
      expect(vi.mocked(bodyDragReference).mock.results.at(-1)!.value.measured).toBe(false);
      const before = vi.mocked(bodyDragReference).mock.calls.length;
      const cdBefore = vi.mocked(protuberanceCd).mock.calls.length;
      if (kind !== 'fairing') {
        expect(cdBefore).toBeGreaterThan(0);
        expect(stats()).toContain('the kernel could not evaluate this design');
      }
      rollTwice();
      expect.soft(vi.mocked(bodyDragReference).mock.calls.length).toBe(before);
      expect.soft(vi.mocked(protuberanceCd).mock.calls.length).toBe(cdBefore);
      show(treeOf(tube([node])), node);
      expect(vi.mocked(bodyDragReference).mock.calls.length).toBeGreaterThan(before);
      const measured = vi.mocked(bodyDragReference).mock.results.at(-1)!.value;
      expect(measured.measured).toBe(true);
      if (kind === 'fairing') {
        expect(host.textContent).toContain('drag scales with the body');
      } else {
        expect(stats()).not.toContain('the kernel could not evaluate this design');
        expect(stats()).toContain(`Cd ${(kind === 'streamlined' ? measured.noBase : measured.withBase).toFixed(3)}`);
      }
    },
  );

  it('gates body probes by selection and refreshes protuberance Cd after a selected-node-only edit', () => {
    const node = bump({ dragClass: 'streamlined' });
    const tree = treeOf(tube([node]));
    show(tree, { ...node, type: 'parachute' });
    expect(bodyDragReference).not.toHaveBeenCalled();
    expect(protuberanceCd).not.toHaveBeenCalled();
    show(tree, { ...node, cdFrontal: 0.75 });
    expect(bodyDragReference).not.toHaveBeenCalled();
    expect(stats()).toContain('Cd 0.750');
    show(tree, node);
    expect(bodyDragReference).toHaveBeenCalled();
    const before = vi.mocked(protuberanceCd).mock.calls.length;
    show(tree, { ...node, cdFrontal: 0.85 });
    expect(vi.mocked(protuberanceCd).mock.calls.length).toBeGreaterThan(before);
    expect(stats()).toContain('Cd 0.850');
  });

  it('reuses the fin-tab sibling walk on roll and refreshes after a motor-tube-only edit', () => {
    const node = fins();
    const mount: ComponentNode = { id: 'mount', type: 'innertube', motorMount: true,
      length: 0.2, outerRadius: 0.015, thickness: 0.001, position: { method: 'top', offset: 0 } };
    const tree = treeOf(tube([node, mount]));
    show(tree, node);
    const before = vi.mocked(finTabFit).mock.calls.length;
    expect(before).toBeGreaterThan(0);
    act(() => button('Fit tab to motor tube').click());
    expect(patches.at(-1)!.tabHeight).toBeCloseTo(0.015, 10);
    rollTwice();
    expect.soft(vi.mocked(finTabFit).mock.calls.length).toBe(before);
    show(updateNode(tree, 'mount', { outerRadius: 0.02 }), node);
    expect(vi.mocked(finTabFit).mock.calls.length).toBeGreaterThan(before);
    act(() => button('Fit tab to motor tube').click());
    expect(patches.at(-1)!.tabHeight).toBeCloseTo(0.01, 10);
  });

  it('refreshes fin-tab sizing after a selected-fin-only root-length edit', () => {
    const node = fins();
    const tree = treeOf(tube([node]));
    show(tree, node);
    act(() => button('Fit tab to motor tube').click());
    const before = patches.at(-1)!.tabLength as number;
    show(tree, { ...node, points: [[0, 0], [0.08, 0.04], [0.16, 0.04], [0.24, 0]] });
    act(() => button('Fit tab to motor tube').click());
    expect(patches.at(-1)!.tabLength).toBeCloseTo(2 * before, 10);
  });

  it('reuses the tube-wrap child walk on roll and refreshes its notes after a parent-only length edit', () => {
    const node = fins();
    const tree = treeOf(tube([node]));
    show(tree, node);
    const before = vi.mocked(tubeWrapGeometry).mock.calls.length;
    expect(before).toBeGreaterThan(0);
    expect(host.textContent).not.toContain('Some parts extend past this tube');
    rollTwice();
    expect.soft(vi.mocked(tubeWrapGeometry).mock.calls.length).toBe(before);
    show(updateNode(tree, 'body', { length: 0.06 }), node);
    expect(vi.mocked(tubeWrapGeometry).mock.calls.length).toBeGreaterThan(before);
    expect(host.textContent).toContain('Some parts extend past this tube');
    show(tree, node);
    expect(host.textContent).not.toContain('Some parts extend past this tube');
  });

  it('reuses design-material walks for default fillets on roll and refreshes after tree and selected-node edits', () => {
    // An omitted fillet density/name displays the kernel's Cardboard fallback.
    // Its synthetic node must stay stable so MaterialSelect's own memo works.
    const node = fins();
    const tree = treeOf(tube([node]));
    show(tree, node);
    const before = vi.mocked(designMaterials).mock.calls.length;
    expect(before).toBeGreaterThan(0);
    const filletSelect = () => {
      const label = [...host.querySelectorAll('label')].find(el => el.textContent === 'Fillet material')!;
      return document.getElementById(label.htmlFor) as HTMLSelectElement;
    };
    expect(filletSelect().value).toBe('Cardboard');
    rollTwice();
    expect.soft(vi.mocked(designMaterials).mock.calls.length).toBe(before);
    show(updateNode(tree, 'body', { materialName: 'Tube stock from this design', density: 900 }), node);
    expect(vi.mocked(designMaterials).mock.calls.length).toBeGreaterThan(before);
    expect(filletSelect().textContent).toContain('Tube stock from this design');
    // Hold tree fixed: the synthetic node must also refresh for a real edit
    // to the selected fin, including leaving the default-material branch.
    show(tree, { ...node, filletMaterialName: 'My fillet mix', filletDensity: 1200 });
    expect(filletSelect().value).toBe('My fillet mix');
  });
});
