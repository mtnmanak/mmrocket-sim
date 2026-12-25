// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INITIAL_UNITS } from '../prefs/units.js';
import { schematicSvg, snapshotWithHeader, svgToImage } from './schematicExport.js';

it('Dec21:S3a-15 exports titles and drawing ink without live selection controls', () => {
  const live = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  live.innerHTML = '<g><path tabindex="0" role="button" aria-label="Select Airframe" fill="var(--surface-1)" style="cursor: pointer"><title>Airframe</title></path><path role="button" aria-label="Select Nose &amp; cone" style="cursor: grab"/></g>';
  live.querySelectorAll('path')[1]!.setAttribute('aria-label', `Select Nose${String.fromCharCode(2)} & cone`);
  const exported = schematicSvg(live, 100, 400, 150,
    { name: 'Drawing', info: null, units: INITIAL_UNITS, withMotors: false, appVersion: '0.0' });
  expect(exported.match(/<title>[^<]*<\/title>/g)).toEqual(['<title>Airframe</title>', '<title>Nose &amp; cone</title>']);
  expect(exported).not.toMatch(/tabindex|role="button"|aria-label="Select|var\(--surface-1\)|cursor/);
  expect(live.querySelector('[role="button"][tabindex="0"][aria-label="Select Airframe"]')).not.toBeNull();
  expect([...live.querySelectorAll('path')].map(path => path.style.cursor)).toEqual(['pointer', 'grab']);
});

/**
 * svgToImage SETTLES — it never leaves the ⬇ Image button waiting forever
 * (audit 2026-09-22).
 *
 * Its canvas work runs inside `img.onload`, an event callback outside the
 * promise executor, so a throw there rejected nothing and never reached the
 * caller's catch: the export hung and the button went dead. happy-dom's canvas
 * has no 2D context, which is the same null a browser hands back when it
 * refuses an oversized canvas — so it reproduces the real failure directly.
 */

/** An Image that "loads" on the next tick, whatever src it is given. */
class LoadingImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 400;
  naturalHeight = 100;
  set src(_url: string) {
    setTimeout(() => this.onload?.(), 0);
  }
}

const realImage = globalThis.Image;
/** Resolves to 'hung' if `p` has not settled within `ms`. */
const settled = <T>(p: Promise<T>, ms = 1000) =>
  Promise.race([
    p.then((v) => ({ ok: v }), (e: unknown) => ({ err: e })),
    new Promise<'hung'>((r) => setTimeout(() => r('hung'), ms)),
  ]);

let revoked: string[];

beforeEach(() => {
  (globalThis as { Image: unknown }).Image = LoadingImage;
  revoked = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:svg-test');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => { revoked.push(u); });
});

afterEach(() => {
  (globalThis as { Image: unknown }).Image = realImage;
  vi.restoreAllMocks();
});

describe('svgToImage — a failure inside onload rejects', () => {
  it('rejects, naming the refused canvas, when there is no 2D context', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const out = await settled(svgToImage('<svg/>', 7680, 'png'));
    expect(out).not.toBe('hung');
    const err = (out as { err: unknown }).err;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('the browser refused a 7680 x 1920 px canvas');
    // ...and the object URL is released on the failure path too.
    expect(revoked).toEqual(['blob:svg-test']);
  });

  it('rejects when drawing itself throws', async () => {
    const ctx = { fillRect: () => {}, drawImage: () => { throw new Error('tainted'); } };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const out = await settled(svgToImage('<svg/>', 1920, 'jpeg'));
    expect((out as { err: Error }).err.message).toBe('tainted');
    expect(revoked).toEqual(['blob:svg-test']);
  });

  it('still resolves to the encoded image when nothing goes wrong', async () => {
    const ctx = { fillRect: () => {}, drawImage: () => {} };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const png = new Blob(['png'], { type: 'image/png' });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((cb: BlobCallback) => { cb(png); });
    const out = await settled(svgToImage('<svg/>', 1920, 'png'));
    expect((out as { ok: Blob }).ok).toBe(png);
    expect(revoked).toEqual(['blob:svg-test']);
  });
});

describe('svgToImage — the canvas size', () => {
  // The refused-canvas message names the size the canvas was given.
  const sizeOf = async (...args: Parameters<typeof svgToImage>) => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const out = await settled(svgToImage(...args));
    return (out as { err: Error }).err.message;
  };

  it('follows the natural aspect ratio by default', async () => {
    expect(await sizeOf('<svg/>', 1000, 'png')).toBe('the browser refused a 1000 x 250 px canvas');
  });

  it('takes an explicit height as given — the fin template sizes each side from its own mm', async () => {
    expect(await sizeOf('<svg/>', 1000, 'png', 251)).toBe('the browser refused a 1000 x 251 px canvas');
  });
});

/**
 * The 3D view's image export composes its own canvas, and took the 2D context
 * on trust (`getContext('2d')!`). At the 7680 px width a browser that refuses
 * the canvas handed back null, and the export reported "Image export failed:
 * Cannot set properties of null (setting 'fillStyle')" — where the 2D view's
 * export, through svgToImage above, names the canvas it was refused (audit
 * 2026-09-30).
 */
describe('snapshotWithHeader — a refused canvas is named', () => {
  const DATA = { name: 'Refused', info: null, units: INITIAL_UNITS, withMotors: false, appVersion: '0.0' };
  const glCanvas = () => Object.assign(document.createElement('canvas'), { width: 7680, height: 1920 });

  it('rejects, naming the canvas it was refused, when there is no 2D context', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    // Through a .then, so a synchronous throw lands here as a rejection too.
    const out = await settled(Promise.resolve().then(() => snapshotWithHeader(glCanvas(), DATA, 'png')));
    expect(out).not.toBe('hung');
    const err = (out as { err: unknown }).err;
    expect(err).toBeInstanceOf(Error);
    // 7680 wide; the header band adds to the 1920 px frame below it.
    expect((err as Error).message).toMatch(/^the browser refused a 7680 x \d+ px canvas$/);
    expect(Number(/x (\d+) px/.exec((err as Error).message)![1])).toBeGreaterThan(1920);
  });

  it('still encodes the composed snapshot when the context is there', async () => {
    const ctx = { fillRect: () => {}, fillText: () => {}, drawImage: () => {}, measureText: () => ({ width: 100 }) };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const png = new Blob(['png'], { type: 'image/png' });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((cb: BlobCallback) => { cb(png); });
    const out = await settled(snapshotWithHeader(glCanvas(), DATA, 'png'));
    expect((out as { ok: Blob }).ok).toBe(png);
  });

  it.each([
    [0.45, '#ad2436', '⚠ 0.45 cal — under-stable'],
    [0.9999, '#855300', '△ just under 1 caliber — short-rocket caution'],
    [3.1, '#855300', '△ 3.10 cal — over-stable'],
  ] as const)('paints the snapshot header verdict at %s cal', async (stabilityCalibers, ink, text) => {
    const painted: { text: string; ink: string }[] = [];
    const ctx = {
      fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn(), measureText: () => ({ width: 100 }),
      fillText(text: string) { painted.push({ text, ink: this.fillStyle }); },
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((cb: BlobCallback) => { cb(new Blob(['image'])); });
    const info = { length: 0.4, refDiameter: 0.1, mass: 0.5, massEmpty: 0.5, cg: 0.16, cp: 0.25, cna: 2,
      stabilityCalibers, stabilityFloorCal: 0.67 } as import('./simReport.js').DesignStaticInfo;
    await snapshotWithHeader(glCanvas(), { ...DATA, info, stabilityUnit: 'cal' }, 'png');
    expect(painted.find(line => line.text.includes(text))?.ink).toBe(ink);
  });

  it.each(['png', 'jpeg'] as const)('S7c-b10 wraps the measured 3D snapshot title for %s', async format => {
    const name = 'W'.repeat(100);
    const frame = Object.assign(glCanvas(), { width: 1920, height: 1080 });
    const painted: { text: string; right: number; y: number; font: string }[] = [];
    const ctx = {
      font: '', fillRect: vi.fn(), drawImage: vi.fn(),
      measureText(text: string) { return { width: text.length * (this.font.startsWith('bold ') ? 37 : 17) }; },
      fillText(text: string, x: number, y: number) {
        painted.push({ text, right: x + this.measureText(text).width, y, font: this.font });
      },
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((cb: BlobCallback) => { cb(new Blob(['image'])); });
    await snapshotWithHeader(frame, { ...DATA, name }, format);
    const title = painted.filter(line => line.font.startsWith('bold '));
    expect(title.map(line => line.text.length)).toEqual([50, 50]);
    expect(title.map(line => line.text).join('')).toBe(name);
    expect(painted.every(line => line.right <= frame.width)).toBe(true);
    expect(ctx.drawImage).toHaveBeenCalledWith(frame, 0, expect.any(Number));
    const headerHeight = ctx.drawImage.mock.calls[0]![2];
    expect(headerHeight).toBeGreaterThan(painted.at(-1)!.y);
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, frame.width, frame.height + headerHeight);
  });
});
