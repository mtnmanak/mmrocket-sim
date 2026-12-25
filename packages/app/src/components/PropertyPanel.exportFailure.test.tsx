// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { PropertyPanel } from './PropertyPanel.js';
import { PrefsProvider } from '../prefs/PrefsContext.js';
import { componentSolid } from '../tree/solidMesh.js';
import { downloadBlob, onExportDownloadFallback } from '../services/saveFile.js';
import { buildPrintPack } from '../services/printPack.js';
import { printerFromPreset } from '../prefs/printers.js';
import { svgToImage } from '../services/schematicExport.js';
import { FinAlignmentJigMenu } from './FinAlignmentJigMenu.js';
import { TubeWrapMenu } from './TubeWrapMenu.js';

vi.mock('../services/schematicExport.js', async original => ({
  ...(await original<typeof import('../services/schematicExport.js')>()), svgToImage: vi.fn(),
}));

vi.mock('../services/printPack.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/printPack.js')>()),
  buildPrintPack: vi.fn(),
}));

vi.mock('../services/saveFile.js', async original => ({
  ...(await original<typeof import('../services/saveFile.js')>()), downloadBlob: vi.fn(),
}));

/**
 * THE 🖨 BUTTON WHEN THE EXPORT THROWS (audit 2026-09-22).
 *
 * Its handler awaits the solid builder, the print-pack builder and a lazily
 * loaded STL writer; any of them rejecting (a geometry the mesher cannot
 * close, a chunk that will not load offline) was an unhandled rejection — a
 * button that silently does nothing, which this panel's own comments call a
 * broken button. It now says why, in the export note under it.
 */
vi.mock('../tree/solidMesh.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tree/solidMesh.js')>()),
  componentSolid: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const nose = {
  id: 'n1', type: 'nosecone', name: 'Nose',
  shape: 'ogive', shapeParameter: 1, length: 0.3048, aftRadius: 0.0381, thickness: 0.002,
} as unknown as ComponentNode;
const tree = {
  name: 'Rocket',
  components: [{ id: 's1', type: 'stage', children: [nose] }],
} as unknown as RocketTree;

let host: HTMLDivElement;
let root: Root;
const rejections: unknown[] = [];
/** Node's unhandledRejection listener: it is handed the rejection's reason, of any type. */
const onRejection = (reason: unknown) => { rejections.push(reason); };

beforeEach(() => {
  localStorage.clear();
  rejections.length = 0;
  process.on('unhandledRejection', onRejection);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  process.off('unhandledRejection', onRejection);
  vi.mocked(componentSolid).mockReset();
  vi.mocked(downloadBlob).mockReset();
  vi.mocked(buildPrintPack).mockReset();
});

/** The part's export alert region (always mounted) and the note it holds. */
const exportRegion = () => host.querySelector('.part-export-alert[role="alert"]');
const exportNote = () => exportRegion()?.querySelector(':scope > .print-note-warn') ?? null;
/** The region is there and holds no note. */
const noExportNote = () => {
  expect(exportRegion()).not.toBeNull();
  expect(exportNote()).toBeNull();
  expect(exportRegion()!.textContent).toBe('');
};

describe('PropertyPanel — an export that throws says so', () => {
  it.each([
    ['trapezoidfinset', true], ['ellipticalfinset', true], ['freeformfinset', true], ['tubefinset', false],
  ] as const)('Dec21:S3a-17 offers the Fin template on %s: %s', (type, available) => {
    const fin: ComponentNode = { type, id: 'f', name: 'Fins', height: 0.03, rootChord: 0.06,
      length: 0.06, points: [[0, 0], [0.02, 0.03], [0.06, 0]] };
    const t: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', length: 0.2, outerRadius: 0.02, children: [fin] }] }] };
    act(() => root.render(<PrefsProvider><PropertyPanel tree={t} node={fin} onPatch={() => {}} /></PrefsProvider>));
    const templates = [...host.querySelectorAll('button')].filter(button => button.textContent?.includes('Fin template'));
    expect(templates).toHaveLength(available ? 1 : 0);
  });

  it('r3 reports an SVG template download failure locally', async () => {
    const fin: ComponentNode = { type: 'freeformfinset', id: 'f', name: 'Fins', points: [[0, 0], [0.02, 0.03], [0.06, 0]] };
    const t: RocketTree = { components: [{ type: 'stage', children: [{ type: 'bodytube', length: 0.2, outerRadius: 0.02, children: [fin] }] }] };
    vi.mocked(downloadBlob).mockImplementationOnce(() => { throw new Error('blocked download'); });
    act(() => root.render(<PrefsProvider><PropertyPanel tree={t} node={fin} onPatch={() => {}} /></PrefsProvider>));
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent!.includes('Fin template'))!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent!.startsWith('SVG, white'))!.click());
    expect(exportRegion()?.textContent).toContain('SVG export failed: blocked download');
  });
  it.each(['single', 'split'])('r2 gives save-and-reload guidance for a %s print chunk failure', async kind => {
    const error = new TypeError('Failed to fetch dynamically imported module');
    if (kind === 'split') {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ printer: printerFromPreset('bambu-a1mini') }));
      vi.mocked(buildPrintPack).mockRejectedValueOnce(error);
    } else vi.mocked(componentSolid).mockRejectedValueOnce(error);
    act(() => root.render(<PrefsProvider><PropertyPanel tree={tree} node={nose} onPatch={() => {}} /></PrefsProvider>));
    const print = [...host.querySelectorAll('button')].find(b => b.textContent!.startsWith('🖨'))!;
    await act(async () => print.click());
    expect(exportRegion()?.textContent).toContain('Save this tab’s design as an .ork file');
    expect(exportRegion()?.textContent).toContain('reload the page');
    expect(exportRegion()?.textContent).not.toContain('click Reload to finish the update');
    expect(downloadBlob).not.toHaveBeenCalled();
  });
  it('S3a-3 clears the split-print error after a successful retry', async () => {
    localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ printer: printerFromPreset('bambu-a1mini') }));
    vi.mocked(buildPrintPack).mockRejectedValueOnce(new Error('offline chunk'))
      .mockResolvedValueOnce({ bytes: new Uint8Array([1]), filename: 'Nose.zip' } as Awaited<ReturnType<typeof buildPrintPack>>);
    act(() => root.render(<PrefsProvider><PropertyPanel tree={tree} node={nose} onPatch={() => {}} /></PrefsProvider>));
    const print = [...host.querySelectorAll('button')].find(b => b.textContent!.startsWith('🖨'))!;
    await act(async () => print.click());
    expect(exportRegion()?.textContent).toContain('offline chunk');
    await act(async () => print.click());
    expect(downloadBlob).toHaveBeenCalledOnce();
    noExportNote();
  });
  it.each(['STL', 'ZIP'])('O1 keeps the %s fallback with the design that requested it', async format => {
    let finish!: () => void;
    const preparation = new Promise<void>(resolve => { finish = resolve; });
    if (format === 'ZIP') {
      localStorage.setItem('online-openrocket.prefs.v1', JSON.stringify({ printer: printerFromPreset('bambu-a1mini') }));
      vi.mocked(buildPrintPack).mockImplementationOnce(async () => {
        await preparation;
        return { bytes: new Uint8Array([1]), filename: 'Nose.zip' } as Awaited<ReturnType<typeof buildPrintPack>>;
      });
    } else {
      const actual = await vi.importActual<typeof import('../tree/solidMesh.js')>('../tree/solidMesh.js');
      vi.mocked(componentSolid).mockImplementationOnce(async (node, context) => {
        await preparation;
        return actual.componentSolid(node, context);
      });
    }
    let generation = 0;
    const earlier = vi.fn();
    let notice = 'Replacement import notice';
    const unsubscribe = onExportDownloadFallback(() => {
      const owner = generation;
      return message => { if (generation === owner) notice = message; else earlier(message); };
    });
    const actual = await vi.importActual<typeof import('../services/saveFile.js')>('../services/saveFile.js');
    vi.mocked(downloadBlob).mockImplementationOnce(actual.downloadBlob);
    const picker = vi.fn(async () => ({
      name: 'chosen', createWritable: async () => { throw new Error('disk full'); },
    }));
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('showSaveFilePicker', picker);
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      act(() => root.render(<PrefsProvider><PropertyPanel tree={tree} node={nose} onPatch={() => {}} /></PrefsProvider>));
      const print = [...host.querySelectorAll('button')].find(b => b.textContent!.startsWith('🖨'))!;
      act(() => print.click());
      expect(picker).not.toHaveBeenCalled();
      generation++;
      act(() => root.render(<PrefsProvider>{null}</PrefsProvider>));
      await act(async () => finish());
      await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
      expect(earlier).toHaveBeenCalledWith(expect.stringContaining('disk full'));
      expect(notice).toBe('Replacement import notice');
    } finally {
      unsubscribe();
      download.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it('reports an unusable fin template and clears the note after a successful retry', () => {
    const fin: ComponentNode = { type: 'freeformfinset', id: 'f', name: 'Fins', points: [] };
    const t: RocketTree = { name: 'R', components: [{ type: 'stage', children: [{
      type: 'bodytube', outerRadius: 0.02, length: 0.2, children: [fin],
    }] }] };
    const render = () => act(() => root.render(
      <PrefsProvider><PropertyPanel tree={t} node={fin} onPatch={() => {}} /></PrefsProvider>,
    ));
    render();
    // 📐 opens its format choice; the white SVG is the first.
    const exportSvg = () => {
      const button = [...host.querySelectorAll('button')].find((b) => b.textContent!.includes('Fin template'))!;
      act(() => button.click());
      const svg = [...host.querySelectorAll('button')].find((b) => b.textContent!.startsWith('SVG, white'))!;
      act(() => svg.click());
    };
    exportSvg();
    expect(exportNote()?.textContent)
      .toBe('⛔ Danger: This fin outline crosses itself or encloses no area — fix the fin points before exporting.');
    expect(exportRegion()!.querySelector(':scope > .message-danger')).not.toBeNull();
    expect(downloadBlob).not.toHaveBeenCalled();
    fin['points'] = [[0, 0], [0.025, 0.05], [0.075, 0.05], [0.05, 0]];
    render();
    exportSvg();
    expect(downloadBlob).toHaveBeenCalledOnce();
    noExportNote();
  });
  it.each(['outline edit', 'SVG retry'])('S3a-15 ignores a late PNG failure after %s', async change => {
    let fin: ComponentNode = { type: 'freeformfinset', id: 'f', name: 'Fins',
      points: [[0, 0], [0.025, 0.05], [0.075, 0.05], [0.05, 0]] };
    const render = () => act(() => root.render(<PrefsProvider><PropertyPanel node={fin}
      tree={{ name: 'R', components: [{ type: 'stage', children: [{
        type: 'bodytube', outerRadius: 0.02, length: 0.2, children: [fin],
      }] }] }} onPatch={() => {}} /></PrefsProvider>));
    const pick = (label: string) => {
      const button = (prefix: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith(prefix))!;
      act(() => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Fin template'))!.click());
      act(() => button(label).click());
    };
    let fail!: (error: Error) => void;
    vi.mocked(svgToImage).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    render();
    pick('PNG');
    if (change === 'outline edit') {
      fin = { ...fin, points: [[0, 0], [0.025, 0.04], [0.075, 0.04], [0.05, 0]] };
      render();
    } else {
      pick('SVG, white');
      expect(downloadBlob).toHaveBeenCalledOnce();
    }
    await act(async () => fail(new Error('late encoder failure')));
    noExportNote();
  });

  it.each(['fin-jig', 'tube-wrap'])('S3a-15 hides a late %s export error after part geometry changes', async kind => {
    const fin: ComponentNode = { type: 'trapezoidfinset', id: 'f', finCount: 3,
      thickness: 0.003, rootChord: 0.05, tipChord: 0.03, height: 0.03 };
    const render = (outerRadius: number) => {
      const tube: ComponentNode = { type: 'bodytube', id: 'tube', outerRadius, length: 0.3, children: [fin] };
      const tree: RocketTree = { components: [{ type: 'stage', children: [tube] }] };
      act(() => root.render(<PrefsProvider>{kind === 'fin-jig'
        ? <FinAlignmentJigMenu tree={tree} tube={tube} fin={fin} />
        : <TubeWrapMenu tree={tree} tube={tube} />}</PrefsProvider>));
    };
    let fail!: (error: Error) => void;
    vi.mocked(svgToImage).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    render(0.025);
    const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label))!;
    act(() => button(kind === 'fin-jig' ? 'Fin alignment jig' : 'Tube wrap').click());
    act(() => button('PNG image').click());
    render(0.026);
    await act(async () => fail(new Error('old geometry failed')));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('');
  });

  it('the 🖨 STL button reports the failure in its note instead of rejecting', async () => {
    vi.mocked(componentSolid).mockRejectedValue(new Error('mesher gave up'));
    act(() => root.render(
      <PrefsProvider><PropertyPanel tree={tree} node={nose} onPatch={() => {}} /></PrefsProvider>,
    ));
    const print = [...host.querySelectorAll('button')].find((b) => b.textContent!.startsWith('🖨'))!;
    await act(async () => { print.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const alert = exportNote();
    expect(alert?.textContent).toBe('⛔ Danger: Couldn\'t export this part: mesher gave up');
    expect(alert?.classList.contains('message-danger')).toBe(true);
    expect(rejections).toEqual([]);
  });
});
