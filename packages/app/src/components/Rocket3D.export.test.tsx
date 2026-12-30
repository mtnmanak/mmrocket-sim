// @vitest-environment happy-dom
import { act, Children, forwardRef, isValidElement, StrictMode, useEffect, useImperativeHandle, type ReactNode } from 'react';
import { Box3, Group, PerspectiveCamera, Scene, Vector3 } from 'three';
import { OrbitControls as ThreeOrbitControls } from 'three-stdlib';
import { OrbitControls } from '@react-three/drei';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { onExportDownloadFallback } from '../services/saveFile.js';
import { dataHeaderLines, downloadImage, snapshotWithHeader, svgToImage } from '../services/schematicExport.js';
import { FIN_DRAWING_OMISSION_NOTE } from '../tree/finOutline.js';
import { Rocket3D } from './Rocket3D.js';
import { TreeSchematic } from './TreeSchematic.js';

/**
 * The 3D view's image export, MOUNTED (audit 2026-09-22). The R3F canvas cannot
 * run here, so `Canvas` is replaced by a stand-in that renders the wrapper div
 * the real one renders (react-three-fiber 8.18's CanvasImpl spreads its HTML
 * props onto that div) and hands `onCreated` a recording renderer. Everything
 * between the menu pick and the download is the real code. (The canvas's own
 * name is pinned at the foot of this file, because it needs the same stand-in.)
 *
 *  • The export restored the renderer only AFTER awaiting the encode, so the live
 *    view rendered at up to 8K (~33 Mpx a frame) for the seconds the encode
 *    takes — although snapshotWithHeader had already copied the pixels.
 *  • That restore sat behind a "still mounted?" flag whose effect never re-armed
 *    it, so under StrictMode (`npm run dev`) the flag was false from the first
 *    commit and every export left the view at export size.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Everything the export does to the renderer, in order. */
let log: string[] = [];
/** The recording renderer `onCreated` receives — one per test. */
let r3fState: unknown = null;
let canvasChildren: ReactNode;
let canvasReady = true;
let controlsReady = true;
let cameraConfigured = false;
const fakeRenderer = () => {
  const canvas = document.createElement('canvas');
  Object.defineProperties(canvas, {
    clientWidth: { value: 800, configurable: true }, clientHeight: { value: 400, configurable: true },
  });
  canvas.width = 1600;
  canvas.height = 800;
  let ratio = 2;
  const camera = new PerspectiveCamera(40, 2);
  camera.position.set(1, 1, 1);
  return {
    scene: new Scene(),
    camera,
    gl: {
      domElement: canvas,
      getPixelRatio: () => ratio,
      getContext: () => ({ drawingBufferWidth: canvas.width, drawingBufferHeight: canvas.height }),
      setPixelRatio: (r: number) => { ratio = r; log.push(`ratio ${r}`); },
      setSize: (w: number, h: number) => {
        canvas.width = w * ratio;
        canvas.height = h * ratio;
        log.push(`size ${w}x${h}`);
      },
      render: () => { log.push('render'); },
    },
  };
};

vi.mock('@react-three/fiber', async (importOriginal) => {
  const real = await importOriginal<typeof import('@react-three/fiber')>();
  const Canvas = ({ onCreated, children, camera, gl: _gl, ...html }: {
    onCreated?: (s: unknown) => void; children?: ReactNode;
    camera?: { position: [number, number, number]; near?: number; far?: number }; gl?: unknown;
  } & Record<string, unknown>) => {
    canvasChildren = children;
    // Real Canvas configures once it has a nonzero size, using that render's props.
    if (canvasReady && !cameraConfigured) {
      const live = (r3fState as ReturnType<typeof fakeRenderer>).camera;
      live.position.set(...camera!.position);
      if (camera?.near !== undefined) live.near = camera.near;
      if (camera?.far !== undefined) live.far = camera.far;
      cameraConfigured = true;
    }
    useEffect(() => { if (canvasReady) onCreated?.(r3fState); }, [onCreated]);
    return <div data-r3f="" {...html}>{canvasReady && controlsReady && Children.toArray(children).filter((child) => isValidElement(child) && child.type === OrbitControls)}</div>;
  };
  return { ...real, Canvas };
});

let cameraControls: ThreeOrbitControls;
vi.mock('@react-three/drei', async (importOriginal) => ({
  ...await importOriginal<typeof import('@react-three/drei')>(),
  OrbitControls: forwardRef(({ minDistance, maxDistance, target, onChange }: {
    minDistance: number; maxDistance?: number; target: [number, number, number]; onChange?: () => void;
  }, ref) => {
    useImperativeHandle(ref, () => {
      cameraControls = new ThreeOrbitControls((r3fState as ReturnType<typeof fakeRenderer>).camera);
      return cameraControls;
    }, []);
    useEffect(() => {
      cameraControls.minDistance = minDistance;
      if (maxDistance !== undefined) cameraControls.maxDistance = maxDistance;
    }, [minDistance, maxDistance]);
    useEffect(() => { cameraControls.target.set(...target); }, [target]);
    useEffect(() => {
      if (!onChange) return;
      const controls = cameraControls;
      controls.addEventListener('change', onChange);
      return () => controls.removeEventListener('change', onChange);
    }, [onChange]);
    return null;
  }),
}));

let pick: (() => Promise<void>) | null = null;
vi.mock('./ImageExportMenu.js', () => ({
  ImageExportMenu: ({ onPick }: { onPick: (f: string, w: number, o: { fit: boolean }) => unknown }) => {
    pick = () => onPick('png', 7680, { fit: false }) as Promise<void>;
    return null;
  },
}));

let finishEncode: (b: Blob) => void = () => {};
vi.mock('../services/schematicExport.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../services/schematicExport.js')>();
  return {
    ...real,
    // What the real one does synchronously is COPY the frame (drawImage) —
    // logged here as the moment the pixels are safe — then encode, which is
    // the slow part the test holds open.
    snapshotWithHeader: vi.fn((c: { width: number; height: number }) => {
      log.push(`copy ${c.width}x${c.height}`);
      return new Promise<Blob>((res) => { finishEncode = res; });
    }),
    downloadImage: vi.fn(),
    svgToImage: vi.fn(),
  };
});

const TREE = {
  name: 'Rocket',
  components: [{
    id: 's1', type: 'stage',
    children: [
      { id: 'n1', type: 'nosecone', shape: 'ogive', length: 0.1, aftRadius: 0.012 },
      { id: 'b1', type: 'bodytube', length: 0.3, outerRadius: 0.012 },
    ],
  }],
} as unknown as RocketTree;

const EXPORT = { name: 'Test rocket' } as never;

it('Dec21:S4a-12 shows the outline limit without mounting 3D and recovers when a set is hidden', () => {
  const tree = structuredClone(TREE);
  const body = tree.components[0]!.children![1]!;
  body.children = Array.from({ length: 5 }, (_, i): ComponentNode => ({
    type: 'freeformfinset', id: `dense-${i}`, name: `Dense set ${i + 1}`,
    points: Array.from({ length: 5000 }, () => [0, 0]),
  }));
  const display = (hiddenIds?: ReadonlySet<string>) => act(() => root.render(
    <PrefsProvider><Rocket3D tree={tree} info={null} hiddenIds={hiddenIds} /></PrefsProvider>,
  ));
  const canvas = () => host.querySelector('[aria-label^="3D view of the rocket"]');
  display();
  expect(host.textContent).toMatch(/combined fin outline limit.*Dense set 1/);
  expect(canvas()).toBeNull();
  display(new Set(['dense-4']));
  expect(host.textContent).not.toContain('combined fin outline limit');
  expect(canvas()).not.toBeNull();
});

let host: HTMLDivElement;
let root: Root;
const mount = (strict: boolean) => {
  const view = (
    <PrefsProvider><Rocket3D tree={TREE} info={null} exportData={EXPORT} /></PrefsProvider>
  );
  act(() => root.render(strict ? <StrictMode>{view}</StrictMode> : view));
};

beforeEach(() => {
  canvasReady = true;
  cameraConfigured = false;
  controlsReady = true;
  log = [];
  pick = null;
  r3fState = fakeRenderer();
  localStorage.clear();
  vi.mocked(downloadImage).mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  host.remove();
});

it('S3a-b7 keeps a 100 mm tube inside the live camera clipping planes at minimum Side zoom', () => {
  const tree = { components: [{ type: 'bodytube', id: 'tube', length: 0.1, outerRadius: 0.006 }] } as typeof TREE;
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} /></PrefsProvider>));
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Side')!.click());
  const canvas = host.querySelector('[data-r3f]')!;
  act(() => {
    for (let i = 0; i < 100; i++) canvas.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
  });
  const camera = (r3fState as ReturnType<typeof fakeRenderer>).camera;
  expect(camera.position.distanceTo(cameraControls.target)).toBeCloseTo(0.03, 8);
  expect(camera.near).toBeLessThan(0.024);
  expect(camera.far).toBeGreaterThan(0.036);
});

it('Dec21:S3a-14 stops outside the drawn hull in both Side and Aft', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 0.3, outerRadius: 0.06 }] };
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} /></PrefsProvider>));
  const camera = (r3fState as ReturnType<typeof fakeRenderer>).camera;
  for (const [view, extent] of [['Side', 0.06], ['Aft', 0.15]] as const) {
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === view)!.click());
    act(() => {
      for (let i = 0; i < 100; i++) host.querySelector('[data-r3f]')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    });
    expect.soft(camera.position.distanceTo(cameraControls.target)).toBeCloseTo(extent + camera.near + 0.001, 7);
  }
});

it('Dec21:S3a-14 preserves the 264 mm Side zoom on a 2 m rocket, including when panned to its tail', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 2, outerRadius: 0.027 }] };
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} /></PrefsProvider>));
  const camera = (r3fState as ReturnType<typeof fakeRenderer>).camera;
  for (const x of [1, 2]) {
    cameraControls.target.set(x, 0, 0);
    camera.position.set(x, 0, 0.01);
    cameraControls.update();
    expect(camera.position.distanceTo(cameraControls.target)).toBeCloseTo(0.264, 8);
  }
});

it('Dec21:S3a-14 follows the padded box through one-degree steps and a live pan at the stop', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 0.3, outerRadius: 0.06 }] };
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} /></PrefsProvider>));
  const camera = (r3fState as ReturnType<typeof fakeRenderer>).camera;
  const padding = camera.near + 0.001;
  let last = 0.06 + padding;
  for (let angle = 0; angle <= 90; angle++) {
    const rad = angle * Math.PI / 180;
    const x = Math.sin(rad), z = Math.cos(rad);
    camera.position.copy(cameraControls.target).addScaledVector(new Vector3(x, 0, z), 0.0432);
    cameraControls.update();
    const distance = camera.position.distanceTo(cameraControls.target);
    const required = Math.min((0.15 + padding) / x, (0.06 + padding) / z);
    expect(distance).toBeCloseTo(required, 7);
    expect(distance / last).toBeLessThanOrEqual(Math.max(1.05, required / last + 1e-6));
    last = distance;
  }
  cameraControls.target.set(0.15, 0, -0.03);
  camera.position.set(0.15, 0, 0.06 + padding - 0.03);
  cameraControls.update();
  expect(camera.position.z).toBeCloseTo(0.06 + padding, 7);

  cameraControls.target.x = 2;
  camera.position.x = 2;
  cameraControls.update();
  expect(cameraControls.minDistance).toBeCloseTo(0.0432, 8);
  expect(cameraControls.minDistance).toBeLessThan(cameraControls.maxDistance);
  cameraControls.dollyOut();
  cameraControls.update();
  expect(camera.position.z).toBeGreaterThan(0.06 + padding);
});

it('Dec21:S3a-14 orbits a target beyond the tail without a radius jump', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 0.3, outerRadius: 0.06 }] };
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} /></PrefsProvider>));
  const { camera } = r3fState as ReturnType<typeof fakeRenderer>;
  const bounds = new Box3(new Vector3(0, -0.06, -0.06), new Vector3(0.3, 0.06, 0.06));
  cameraControls.target.set(0.35, 0, 0);
  camera.position.set(0.35, 0, 0.06);
  cameraControls.update();
  for (let angle = 1; angle <= 360; angle++) {
    const previous = cameraControls.getDistance();
    cameraControls.setAzimuthalAngle(-angle * Math.PI / 180);
    expect(Math.abs(cameraControls.getDistance() / previous - 1)).toBeLessThanOrEqual(0.05);
    expect(bounds.containsPoint(camera.position)).toBe(false);
  }
});

it('Dec21:S3a-14 stops zoom at the approached face when panned beyond the tail', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 0.3, outerRadius: 0.06 }] };
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} /></PrefsProvider>));
  const { camera } = r3fState as ReturnType<typeof fakeRenderer>;
  const padding = camera.near + 0.001;
  cameraControls.target.set(0.35, 0, 0);
  camera.position.set(-0.1, 0, 0);
  for (let i = 0; i < 20; i++) {
    cameraControls.dollyIn();
    cameraControls.update();
  }
  expect(camera.position.x).toBeCloseTo(-padding, 7);

  camera.position.set(0.306, 0, 0);
  for (let i = 0; i < 20; i++) {
    cameraControls.dollyOut();
    cameraControls.update();
  }
  expect(camera.position.x).toBeCloseTo(0.3 + padding, 7);
});

it('Dec21:S3a-b6 opens fitted in portrait and restores the wide view after resize and a finish edit', () => {
  const { camera, gl } = r3fState as ReturnType<typeof fakeRenderer>;
  let notifyResize: (() => void) | undefined;
  vi.stubGlobal('ResizeObserver', class {
    private readonly callback: () => void;
    constructor(callback: () => void) { this.callback = callback; }
    observe(target: Element) {
      expect(target).toBe(gl.domElement);
      notifyResize = this.callback;
    }
    disconnect() {}
  });
  const resize = (width: number) => {
    camera.aspect = width / gl.domElement.clientHeight;
    Object.defineProperty(gl.domElement, 'clientWidth', { value: width, configurable: true });
  };
  resize(260);
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 1, outerRadius: 0.025 }] };
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} /></PrefsProvider>));
  expect(notifyResize).toBeDefined();
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  for (const x of [0, 1]) expect(Math.abs(new Vector3(x, 0.025, 0.025).project(camera).x)).toBeLessThan(1);

  resize(800);
  act(notifyResize!);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Side')!.click());
  const wide = camera.position.clone();
  resize(400);
  act(notifyResize!);
  expect(camera.position.z).toBeGreaterThan(1.4);
  const edited: RocketTree = { components: [{ ...tree.components[0]!, finish: 'rough' }] };
  act(() => root.render(<PrefsProvider><Rocket3D tree={edited} info={null} /></PrefsProvider>));
  resize(800);
  act(notifyResize!);
  expect(camera.position.distanceTo(wide)).toBeCloseTo(0, 8);

  resize(400);
  act(notifyResize!);
  cameraControls.dollyIn();
  cameraControls.update();
  const zoomed = camera.position.clone();
  expect(zoomed.distanceTo(wide)).toBeGreaterThan(0.05);
  resize(800);
  act(notifyResize!);
  expect(camera.position.distanceTo(zoomed)).toBeCloseTo(0, 8);

  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Side')!.click());
  resize(400);
  act(notifyResize!);
  const beforeOrbit = camera.position.clone();
  act(() => {
    host.querySelector('[data-r3f]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  });
  const orbited = camera.position.clone();
  expect(orbited.distanceTo(beforeOrbit)).toBeGreaterThan(0.1);
  resize(800);
  act(notifyResize!);
  expect(camera.position.distanceTo(orbited)).toBeCloseTo(0, 8);
});

it('Dec21:S3a-b6 preserves the fitted Side distance for a long booster after a core edit', () => {
  const render = (length: number, booster = 1) => {
    const tree: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', id: 'core',
      length, outerRadius: 0.025, children: [{ type: 'parallelstage', id: 'booster', radiusMethod: 'free', radiusOffset: 0.029, children: [
        { type: 'bodytube', length: booster, outerRadius: 0.012 },
      ] }] }] }] };
    act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} /></PrefsProvider>));
  };
  const { camera } = r3fState as ReturnType<typeof fakeRenderer>;
  camera.aspect = 1;
  render(0.20);
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Side')!.click());
  const fitted = cameraControls.getDistance();
  expect(fitted).toBeGreaterThan(1.375);
  render(0.25);
  expect(cameraControls.minDistance).toBeCloseTo(0.033, 8);
  cameraControls.update();
  expect(cameraControls.getDistance()).toBeCloseTo(fitted, 8);
  expect(cameraControls.maxDistance).toBeGreaterThanOrEqual(fitted);
  // A longer booster needs more room, and zooming out reaches it without a preset.
  render(0.25, 1.5);
  const reach = cameraControls.maxDistance;
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Side')!.click());
  expect(cameraControls.getDistance()).toBeGreaterThan(fitted);
  expect(reach).toBeGreaterThanOrEqual(cameraControls.getDistance());
});

it('Dec21:S3a-b6 uses the live aspect for Side and preserves the wide preset', () => {
  const tree: RocketTree = { components: [{ type: 'bodytube', length: 1, outerRadius: 0.025 }] };
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} /></PrefsProvider>));
  const camera = (r3fState as ReturnType<typeof fakeRenderer>).camera;
  camera.fov = 40;
  const side = [...host.querySelectorAll('button')].find(b => b.textContent === 'Side')!;
  camera.aspect = 1;
  act(() => side.click());
  expect.soft(camera.position.z).toBeGreaterThan(0.5 / Math.tan(Math.PI / 9) + 0.025);
  camera.aspect = 2;
  act(() => side.click());
  expect(camera.position.z).toBeCloseTo(1.155, 8);
});

it('W3C r2 updates the mounted camera projection when the design shrinks and grows', () => {
  const render = (length: number) => {
    const tree: RocketTree = { components: [{ type: 'bodytube', id: 'tube', length, outerRadius: 0.006 }] };
    act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} /></PrefsProvider>));
  };
  render(10);
  const canvas = host.querySelector('[data-r3f]');
  const camera = (r3fState as ReturnType<typeof fakeRenderer>).camera;
  const updateProjection = vi.spyOn(camera, 'updateProjectionMatrix');

  render(0.1);
  expect(host.querySelector('[data-r3f]')).toBe(canvas);
  expect.soft(camera.near).toBeLessThan(0.024);
  expect.soft(updateProjection).toHaveBeenCalled();

  updateProjection.mockClear();
  render(200);
  expect(host.querySelector('[data-r3f]')).toBe(canvas);
  expect.soft(camera.far).toBeGreaterThan(cameraControls.maxDistance + 200);
  expect.soft(updateProjection).toHaveBeenCalled();
});

const meshCount = (children: ReactNode): number => Children.toArray(children).reduce<number>((sum, child) => {
  if (!isValidElement<{ geometry?: unknown; children?: ReactNode }>(child)) return sum;
  return sum + (child.type === 'mesh' && child.props.geometry ? 1 : 0) + meshCount(child.props.children);
}, 0);

it('C-B20 removes hidden parts from the actual mesh list passed to the 3D canvas', () => {
  mount(false);
  expect(meshCount(canvasChildren)).toBe(2);
  act(() => root.render(<PrefsProvider><Rocket3D tree={TREE} info={null} hiddenIds={new Set(['n1'])} /></PrefsProvider>));
  expect(meshCount(canvasChildren)).toBe(1);
  act(() => root.render(<PrefsProvider><Rocket3D tree={TREE} info={null} hiddenIds={new Set(['s1'])} /></PrefsProvider>));
  expect(meshCount(canvasChildren)).toBe(0);
  act(() => root.render(<PrefsProvider><Rocket3D tree={TREE} info={null} /></PrefsProvider>));
  expect(meshCount(canvasChildren)).toBe(2);
});

it('S4b-2 explains an oversized fin omitted from the live 3D view without an image export', () => {
  const tree = structuredClone(TREE);
  tree.components[0]!.children![1]!.children = [{
    id: 'f1', type: 'freeformfinset', thickness: 0.003,
    points: Array.from({ length: 130_000 }, (_, i) => [i * 1e-6, i % 2 ? 0.02 : 0]),
  }];
  mount(false);
  expect(host.textContent).not.toContain(FIN_DRAWING_OMISSION_NOTE);
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} /></PrefsProvider>));
  expect(host.querySelector('.rocket3d-wrap [role="status"]')?.textContent).toContain(FIN_DRAWING_OMISSION_NOTE);
  expect(meshCount(canvasChildren)).toBe(2);
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} hiddenIds={new Set(['b1'])} /></PrefsProvider>));
  expect(host.textContent).not.toContain(FIN_DRAWING_OMISSION_NOTE);
});

it('H1 keeps a panned target when a part length changes', () => {
  mount(false);
  cameraControls.target.set(0.2, 0.1, 0.3);
  const camera = (r3fState as ReturnType<typeof fakeRenderer>).camera;
  camera.position.set(0.6, 0.5, 0.9);
  const before = camera.position.clone();
  const tree = structuredClone(TREE);
  tree.components[0]!.children![0]!['length'] = 0.21;
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} exportData={EXPORT} /></PrefsProvider>));
  expect(cameraControls.target.x).toBeCloseTo(0.255, 12);
  expect(cameraControls.target.y).toBe(0.1);
  expect(cameraControls.target.z).toBe(0.3);
  expect(camera.position.x).toBeCloseTo(before.x + 0.055, 12);
});

it('shows a short 3D notice for a collapsed shroud and retains the full snapshot detail', async () => {
  const tree = structuredClone(TREE);
  tree.components[0]!.children![1]!.children = [
    { type: 'fairing', id: 'camera', name: 'Camera plate', length: 0, width: 0.025, height: 0.02 },
  ];
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} exportData={EXPORT} /></PrefsProvider>));
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Not drawn: "Camera plate" (length 0).');
  let exporting!: Promise<void>;
  act(() => { exporting = pick!(); });
  const data = vi.mocked(snapshotWithHeader).mock.calls.at(-1)![1];
  expect(data.surfaceOmissions).toEqual([expect.stringMatching(/Camera plate.*zero length.*omitted.*mass and drag/)]);
  await act(async () => {
    finishEncode(new Blob());
    await exporting;
  });
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} hiddenIds={new Set(['b1'])} /></PrefsProvider>));
  expect(host.textContent).not.toContain('Not drawn:');
});

it.each(['canvas', 'controls', 'both'])('H1 centres a replacement arriving before %s is ready', (delayed) => {
  canvasReady = delayed === 'controls';
  controlsReady = delayed === 'canvas';
  mount(false);
  const camera = (r3fState as ReturnType<typeof fakeRenderer>).camera;
  const tree = structuredClone(TREE);
  tree.components[0]!.children![1]!['length'] = 2.3;
  const view = () => <PrefsProvider><Rocket3D tree={tree} info={null} exportData={EXPORT} /></PrefsProvider>;
  act(() => root.render(view()));
  canvasReady = true;
  controlsReady = true;
  act(() => root.render(view()));
  expect(cameraControls.target.x).toBeCloseTo(1.2, 12);
  const expectedX = 1.2 + (2.4 * 1.1) * 0.5;
  expect(camera.position.x).toBeCloseTo(expectedX, 12);
});

it('H1 follows the centre of a newly opened longer document without remounting', () => {
  mount(false);
  const camera = (r3fState as ReturnType<typeof fakeRenderer>).camera;
  camera.position.set(0.6, 0.5, 1.3);
  const before = camera.position.clone();
  const tree = structuredClone(TREE);
  tree.components[0]!.children![1]!['length'] = 2.3;
  act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} exportData={EXPORT} /></PrefsProvider>));
  expect(cameraControls.target.x).toBeCloseTo(1.2, 12);
  expect(camera.position.x).toBeCloseTo(before.x + 1, 12);
});

it('S8-b1 shows only the available axis markers in the legend', () => {
  const info = { mass: 0, cg: 0.2, cp: 0.3, cna: 2 } as StaticInfo;
  const render = (mass: number) => act(() => root.render(
    <PrefsProvider><Rocket3D tree={TREE} info={{ ...info, mass }} /></PrefsProvider>,
  ));
  const legend = () => [...host.querySelectorAll('p')].find(p => p.textContent?.includes('drag to rotate'))?.textContent;
  render(0);
  expect(legend()).toContain('● CP');
  expect(legend()).not.toContain('● CG');
  render(0.1);
  expect(legend()).toContain('● CG');
  expect(legend()).toContain('● CP');
});

/** Starts an 8K export and returns it, the encode still running. */
const startExport = () => {
  let done!: Promise<void>;
  act(() => { done = pick!(); });
  return done;
};

describe('the 3D image export', () => {
  it.each(['2D', '3D'])('S3a-15 keeps a stale %s image failure out of the current design notice', async view => {
    const errors: string[] = [];
    const render = (tree: RocketTree) => act(() => root.render(<PrefsProvider>
      {view === '2D' ? <TreeSchematic tree={tree} info={null} exportData={EXPORT} onError={m => errors.push(m)} />
        : <Rocket3D tree={tree} info={null} exportData={EXPORT} onError={m => errors.push(m)} />}
    </PrefsProvider>));
    let fail!: (error: Error) => void;
    const encoder = view === '2D' ? vi.mocked(svgToImage) : vi.mocked(snapshotWithHeader);
    encoder.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    render(TREE);
    const done = startExport();
    render({ ...TREE, name: 'Changed design' });
    await act(async () => { fail(new Error('old image failed')); await done; });
    expect(errors).toEqual([]);
  });

  it('S1d-b8 r3 reports a 3D fallback to the design that started encoding', async () => {
    const receipts: string[][] = [[], []];
    let documentGeneration = 0;
    const unsubscribe = onExportDownloadFallback(() => {
      const captured = documentGeneration;
      return message => receipts[captured]!.push(message);
    });
    const actual = await vi.importActual<typeof import('../services/schematicExport.js')>('../services/schematicExport.js');
    vi.mocked(downloadImage).mockImplementationOnce(actual.downloadImage);
    const picker = vi.fn(async () => ({
      name: 'Test_rocket-3d.png',
      createWritable: async () => ({ write: async () => { throw new Error('disk full'); }, close: async () => {} }),
    }));
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('showSaveFilePicker', picker);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      mount(false);
      const done = startExport();
      expect(picker).not.toHaveBeenCalled();
      documentGeneration++;
      act(() => root.render(<PrefsProvider><Rocket3D tree={TREE} info={null}
        exportData={{ name: 'Replacement' } as never} /></PrefsProvider>));
      await act(async () => { finishEncode(new Blob(['png'], { type: 'image/png' })); await done; });
      expect(picker).toHaveBeenCalledOnce();
      expect(click).toHaveBeenCalledOnce();
      expect(receipts[0]).toEqual([expect.stringContaining('disk full')]);
      expect(receipts[1]).toEqual([]);
    } finally {
      unsubscribe();
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it.each([
    { label: 'rotated fins', finned: true, diameter: 0.04, spanMm: 100 },
    { label: 'an oversized loaded motor', finned: false, diameter: 0.024, spanMm: 24 },
    { label: 'a wide protuberance', finned: false, diameter: 0.04, spanMm: 2 * Math.hypot(30, 30),
      extra: { type: 'protuberance', id: 'box', length: 0.05, height: 0.01, width: 0.06 } as unknown as ComponentNode },
  ])('S7c-b4 r3 reports the exterior radial span with $label', async ({ finned, diameter, spanMm, extra }) => {
    const tree: RocketTree = { components: [{ type: 'stage', id: 's', children: [
      { type: 'bodytube', id: 'b', motorMount: true, length: 0.3, outerRadius: diameter / 2, children: finned
        ? [{ type: 'trapezoidfinset', id: 'fins', finCount: 4, rotation: Math.PI / 4,
          rootChord: 0.08, tipChord: 0.04, height: 0.03, thickness: 0.003 }]
        : extra ? [extra] : [] },
    ] }] };
    const exportData = { name: 'Span test', withMotors: !finned, units: { ...INITIAL_UNITS, length: 'mm' as const },
      info: { length: 0.3, refDiameter: diameter, mass: 0.1, massEmpty: 0.06 } as StaticInfo, appVersion: 'test' };
    act(() => root.render(<PrefsProvider><Rocket3D tree={tree} info={null} exportData={exportData}
      motors={finned ? undefined : { b: { diameter: 0.029, length: 0.07 } }} /></PrefsProvider>));
    const done = startExport();
    await act(async () => { finishEncode(new Blob(['x'])); await done; });
    const [, header] = vi.mocked(snapshotWithHeader).mock.lastCall!;
    const printedSpan = dataHeaderLines(header)[1]!.match(/span ([\d.]+) mm$/)?.[1];
    expect(Number(printedSpan)).toBeCloseTo(spanMm, 0);
  });
  it('J4 r4 retains both live marker systems for an unresolved imported reference', () => {
    const info = { mass: 0.1, cg: 0.2, cp: 0.3, cna: 2, stabilityCalibers: 2, refDiameter: 0.05, length: 0.4 } as never;
    act(() => root.render(<PrefsProvider><Rocket3D tree={TREE} info={info}
      exportData={{ name: 'T', unresolvedMotors: ['Mount'] } as never} /></PrefsProvider>));
    const labels = (children: ReactNode): string[] => Children.toArray(children).flatMap(child => {
      if (!isValidElement<{ text?: string; children?: ReactNode }>(child)) return [];
      return [...(child.props.text ? [child.props.text] : []), ...labels(child.props.children)];
    });
    expect(labels(canvasChildren)).toEqual(expect.arrayContaining(['CG', 'CP']));
  });
  it.each([false, true])('J4 r4 hides incomplete export figures and restores their visibility (render error=%s)', async fail => {
    const state = r3fState as ReturnType<typeof fakeRenderer>;
    const figures = new Group();
    figures.name = 'loadout-figures';
    state.scene.add(figures);
    const visibility: boolean[] = [];
    vi.spyOn(state.gl, 'render').mockImplementation(() => {
      visibility.push(figures.visible);
      if (fail && visibility.length === 1) throw new Error('render failed');
    });
    const errors: string[] = [];
    act(() => root.render(<PrefsProvider><Rocket3D tree={TREE} info={null}
      exportData={{ name: 'T', unresolvedMotors: ['Mount'] } as never} onError={e => errors.push(e)} /></PrefsProvider>));
    const done = startExport();
    expect(visibility).toEqual([false, true]);
    expect(figures.visible).toBe(true);
    if (!fail) await act(async () => { finishEncode(new Blob(['x'])); await done; });
    else { await done; expect(errors.join(' ')).toContain('render failed'); }
  });
  it('puts the renderer back BEFORE the encode, not after it', async () => {
    mount(false);
    const done = startExport();
    // 7680 x 3840 at ratio 1, copied, and already back to 800 x 400 at ratio 2
    // while the encode is still running.
    expect(log).toEqual([
      'ratio 1', 'size 7680x3840', 'render', 'copy 7680x3840',
      'ratio 2', 'size 800x400', 'render',
    ]);
    await act(async () => { finishEncode(new Blob(['x'])); await done; });
    // Nothing more touches the renderer once the pixels are out.
    expect(log).toHaveLength(7);
    expect(downloadImage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(downloadImage).mock.calls[0]![1]).toBe('Test_rocket-3d.png');
  });

  it('restores the renderer under StrictMode too (npm run dev)', async () => {
    mount(true);
    const done = startExport();
    await act(async () => { finishEncode(new Blob(['x'])); await done; });
    expect(log.slice(-3)).toEqual(['ratio 2', 'size 800x400', 'render']);
    expect(downloadImage).toHaveBeenCalledTimes(1);
  });

  it('touches no renderer after the view is gone mid-encode', async () => {
    mount(false);
    const done = startExport();
    const before = log.length;
    act(() => root.unmount());
    await act(async () => { finishEncode(new Blob(['x'])); await done; });
    expect(log).toHaveLength(before);
    root = createRoot(host); // afterEach unmounts again
  });

  it('an encode that fails is reported, not an unhandled rejection (audit 2026-09-22)', async () => {
    // A mobile GPU that cannot hand back an 8K frame (toBlob gives null) made
    // the handler reject; the menu calls it fire-and-forget, so the pick did
    // nothing at all. The 2D image menu already reported the same failure.
    const { snapshotWithHeader } = await import('../services/schematicExport.js');
    vi.mocked(snapshotWithHeader).mockImplementationOnce(() => Promise.reject(new Error('toBlob returned null')));
    const errors: string[] = [];
    act(() => root.render(
      <PrefsProvider>
        <Rocket3D tree={TREE} info={null} exportData={EXPORT} onError={(m) => errors.push(m)} />
      </PrefsProvider>,
    ));
    await act(async () => { await expect(pick!()).resolves.toBeUndefined(); });
    expect(errors).toEqual(['Image export failed: toBlob returned null — try a smaller width.']);
    expect(downloadImage).not.toHaveBeenCalled();
    // The renderer was still put back.
    expect(log.slice(-3)).toEqual(['ratio 2', 'size 800x400', 'render']);
  });
  it('r3 reports an asynchronous image-download rejection through onError', async () => {
    const { snapshotWithHeader } = await import('../services/schematicExport.js');
    vi.mocked(snapshotWithHeader).mockResolvedValueOnce(new Blob(['image']));
    vi.mocked(downloadImage).mockRejectedValueOnce(new Error('blocked image download'));
    const errors: string[] = [];
    act(() => root.render(<PrefsProvider><Rocket3D tree={TREE} info={null} exportData={EXPORT} onError={m => errors.push(m)} /></PrefsProvider>));
    await act(async () => { await pick!(); });
    expect(errors).toEqual(['Image export failed: blocked image download — try a smaller width.']);
  });
});

/**
 * AUDIT row 399. The 3D snapshot built its filename from an inline copy of
 * safeName's regex with none of its fallback, so a design named entirely in
 * Cyrillic (or emoji) saved "_-3d.png", the same name for every such design,
 * and an unnamed one "-3d.png". The 2D export and every other download already
 * went through safeName.
 */
describe('the 3D image export filename', () => {
  const savedAs = async (name: string): Promise<string> => {
    act(() => root.render(
      <PrefsProvider><Rocket3D tree={TREE} info={null} exportData={{ name } as never} /></PrefsProvider>,
    ));
    const done = startExport();
    await act(async () => { finishEncode(new Blob(['x'])); await done; });
    expect(downloadImage).toHaveBeenCalledTimes(1);
    return vi.mocked(downloadImage).mock.calls[0]![1];
  };

  it.each(['WM Goblin', '  WM Goblin  '])('Dec21:BX-15 generates the same ASCII stem for %j', async name => {
    expect(await savedAs(name)).toBe('WM_Goblin-3d.png');
  });

  it.each([
    ['all Cyrillic', 'Ракета'],
    ['all emoji', '🚀🚀'],
  ])('falls back to "rocket" for a name that is %s', async (_what, name) => {
    expect(await savedAs(name)).toBe('rocket-3d.png');
  });

  it('Dec21:BX-14 uses the shared blank-design stem', async () => {
    expect(await savedAs('')).toBe('Rocket-3d.png');
  });
});

/**
 * Audit 2026-09-22: the 3D canvas had no accessible name — a screen reader met
 * an unlabelled canvas between the camera buttons and the "drag to rotate"
 * caption. The name rides on the Canvas wrapper div (the stand-in above
 * renders the same div, with the same props, as the real Canvas).
 */
describe('the 3D canvas', () => {
  it('rotates, pans and zooms from its focused keyboard controls', () => {
    mount(false);
    const wrap = host.querySelector<HTMLElement>('[data-r3f]')!;
    expect(wrap.tabIndex).toBe(0);
    wrap.focus();
    expect(document.activeElement).toBe(wrap);
    const camera = (r3fState as ReturnType<typeof fakeRenderer>).camera;
    const key = (key: string, shiftKey = false) => {
      const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
      act(() => { wrap.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
    };
    for (const arrow of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      const before = camera.position.clone();
      key(arrow);
      expect(camera.position.distanceTo(before)).toBeGreaterThan(0.01);
    }
    for (const arrow of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      const before = camera.position.clone();
      const target = cameraControls.target.clone();
      key(arrow, true);
      expect(camera.position.distanceTo(before)).toBeGreaterThan(0.01);
      expect(camera.position.clone().sub(before).distanceTo(cameraControls.target.clone().sub(target))).toBeLessThan(1e-12);
    }
    const distance = cameraControls.getDistance();
    key('+');
    expect(cameraControls.getDistance()).toBeLessThan(distance);
    key('-');
    expect(cameraControls.getDistance()).toBeCloseTo(distance, 12);
    for (let i = 0; i < 150; i++) key('+');
    expect(cameraControls.getDistance()).toBeCloseTo(cameraControls.minDistance, 12);
    for (let i = 0; i < 150; i++) key('-');
    expect(cameraControls.getDistance()).toBeCloseTo(cameraControls.maxDistance, 12);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => { wrap.dispatchEvent(tab); });
    expect(tab.defaultPrevented).toBe(false);
  });

  it('is an application with a name that says what it shows and how to move it', () => {
    mount(false);
    const wrap = host.querySelector('[data-r3f]')!;
    expect(wrap.getAttribute('role')).toBe('application');
    const name = wrap.getAttribute('aria-label') ?? '';
    expect(name).toMatch(/^3D view of the rocket/);
    expect(name).toMatch(/Arrow keys.*Shift.*plus and minus/);
    expect(name).toMatch(/Reset, Side and Aft/);
  });
});

it('Dec26 S3a-2 refuses a clipped drawing buffer and restores the live renderer', async () => {
  const errors: string[] = [];
  act(() => root.render(<PrefsProvider><Rocket3D tree={TREE} info={null} exportData={EXPORT}
    onError={e => errors.push(e)} /></PrefsProvider>));
  const gl = (r3fState as ReturnType<typeof fakeRenderer>).gl;
  vi.spyOn(gl, 'getContext').mockReturnValue({ drawingBufferWidth: 6000, drawingBufferHeight: 3200 });
  const encoder = vi.mocked(snapshotWithHeader);
  const encode = encoder.getMockImplementation()!;
  encoder.mockResolvedValue(new Blob(['cropped']));
  try { await startExport(); } finally { encoder.mockImplementation(encode); }
  expect(errors.join(' ')).toContain('try a smaller width');
  expect(gl.domElement.width).toBe(1600);
  expect(downloadImage).not.toHaveBeenCalled();
});

it('Dec26 S3d-b13 announces WebGL loss and clears the notice when restored', () => {
  mount(false);
  const canvas = (r3fState as ReturnType<typeof fakeRenderer>).gl.domElement;
  act(() => { canvas.dispatchEvent(new Event('webglcontextlost')); });
  expect(host.querySelector('[role="status"]')?.textContent).toContain('The 3D view stopped drawing');
  act(() => { canvas.dispatchEvent(new Event('webglcontextrestored')); });
  expect(host.querySelector('[role="status"]')?.textContent).not.toContain('The 3D view stopped drawing');
});

it('Dec26 S7c-b8 passes hidden parts to the snapshot header', async () => {
  act(() => root.render(<PrefsProvider><Rocket3D tree={TREE} info={null} exportData={EXPORT}
    hiddenIds={new Set(['n1'])} /></PrefsProvider>));
  const done = startExport();
  expect(vi.mocked(snapshotWithHeader).mock.lastCall?.[1]).toMatchObject({ hiddenParts: 1 });
  await act(async () => { finishEncode(new Blob(['x'])); await done; });
});
