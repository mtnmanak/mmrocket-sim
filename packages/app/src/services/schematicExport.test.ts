import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentNode, RocketTree, StaticInfo } from '@online-openrocket/engine';
import { INITIAL_UNITS, type UnitSelection } from '../prefs/units.js';
import { dataHeaderLines, downloadImage, EXPORT_VARS, IMAGE_FORMAT_EXT, IMAGE_WIDTHS } from './schematicExport.js';
import * as saveFile from './saveFile.js';
import { layoutSchematic } from '../tree/schematicLayout.js';

it('S7c-b4 measures the drawn span on a stepped airframe', () => {
  const tree: RocketTree = { components: [{ type: 'stage', children: [
    { type: 'bodytube', id: 'wide', outerRadius: 0.05, length: 0.1 },
    { type: 'bodytube', id: 'narrow', outerRadius: 0.02, length: 0.1, children: [
      { type: 'trapezoidfinset', id: 'fins', finCount: 2, height: 0.03, rootChord: 0.05, tipChord: 0.02 },
    ] },
  ] }] };
  const layout = layoutSchematic(tree, { scale: 1000, cy: 60, x0: 0, roll: 0, idPrefix: 'test' });
  expect(layout).toMatchObject({ projectedSpanM: expect.closeTo(0.1, 9) });
  tree.components[0]!.children!.shift();
  expect(layoutSchematic(tree, { scale: 1000, cy: 60, x0: 0, roll: 0, idPrefix: 'test' }).projectedSpanM)
    .toBeCloseTo(0.1, 9);
  expect(layoutSchematic(tree, { scale: 1000, cy: 60, x0: 0, roll: Math.PI / 2, idPrefix: 'test' }).projectedSpanM)
    .toBeCloseTo(0.04, 9);
});

it('r3 propagates the image download promise to the owning view', async () => {
  const download = vi.spyOn(saveFile, 'downloadBlob').mockRejectedValueOnce(new Error('blocked image download'));
  try { await expect(downloadImage('<svg/>', 'rocket.svg')).rejects.toThrow('blocked image download'); }
  finally { download.mockRestore(); }
});
import { shownCp } from './simReport.js';

it('J4 r2 S2-b1 supplies only installed motor silhouettes to the live export drawings', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  const dimensions = app.slice(app.indexOf('const motorDims = useMemo('), app.indexOf('// Flight evidence is sticky'));
  expect(dimensions).toContain('installedAssigned.map(');
  expect(dimensions).toContain('[installedAssigned]');
  expect(app).toContain('const installedAssigned = useMemo(() => installedMounts(assigned, refusedMountIds), [assigned, refusedMountIds]);');
});

/**
 * EXPORT_VARS IS A HAND-MAINTAINED MIRROR OF ANOTHER FILE, AND A MISS IS
 * INVISIBLE.
 *
 * `schematicSvg` bakes the theme's CSS custom properties into the standalone
 * SVG by literal string replacement over the serialized markup. A var left out
 * of the list resolves to nothing in a standalone SVG, and for `stroke` and
 * `fill` that means the initial value — the element simply is not there. On
 * screen the same variable resolves normally, so there is no error, no console
 * warning and no visual cue in the app: the side view is two files under
 * active edit, and adding one new token to a callout would make that element
 * vanish from every ⬇ SVG and ⬇ Image export. The affected artifact is the one
 * the guide points at L3 / Tripoli Class 3 documentation packets, so the first
 * person to notice would be a cert reviewer looking at a drawing with a
 * missing CP marker.
 *
 * This turns that silent rendering failure into a red suite. The fix when it
 * fails is to add the new var and its light-theme value to EXPORT_VARS — never
 * to relax the assertion.
 *
 * Both files: the drawn shapes moved out of TreeSchematic's render body into
 * tree/schematicLayout.ts (audit 2026-09-22), taking the motor case's
 * var(--launch) with them, so reading the component alone stopped seeing
 * every token the layout emits.
 */
const SCHEMATIC_SRC = ['../components/TreeSchematic.tsx', '../tree/schematicLayout.ts']
  .map((f) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8'))
  .join('\n');

const BRAND = JSON.parse(readFileSync(fileURLToPath(new URL('../../public/brand/tokens.json', import.meta.url)), 'utf8')) as {
  theme: Record<'light' | 'dark', Record<string, string>>;
};

const varsIn = (src: string): Set<string> =>
  new Set(Array.from(src.matchAll(/var\(--[a-z0-9-]+\)/g), (m) => m[0]));

describe('EXPORT_VARS covers every CSS variable the schematic emits', () => {
  it('read the schematic source at all — a silent empty read would pass vacuously', () => {
    expect(SCHEMATIC_SRC.length).toBeGreaterThan(1000);
    expect(varsIn(SCHEMATIC_SRC).size).toBeGreaterThan(5);
  });

  it('reads the layout the component draws, not only the component', () => {
    // The loaded motor case's fill is emitted by tree/schematicLayout.ts alone.
    expect(varsIn(SCHEMATIC_SRC)).toContain('var(--launch)');
  });

  it('bakes nothing the schematic does not use — a dead entry is an untested copy', () => {
    const used = varsIn(SCHEMATIC_SRC);
    expect(EXPORT_VARS.map(([v]) => v).filter((v) => !used.has(v))).toEqual([]);
  });

  it('every baked value is the brand LIGHT token styles.css maps the variable to', () => {
    // A brand re-sync that moves a token fails HERE, not silently in the
    // exported drawing. The map is response-2026-10-26b §2 A; --surface-2 is
    // the one recorded export exception (mist gutters on the white page).
    const light = BRAND.theme.light;
    const expected: Record<string, string> = {
      'var(--surface-1)': light.bg!,
      'var(--surface-2)': light['surface-2']!,
      'var(--text-primary)': light.text!,
      'var(--text-secondary)': light['text-muted']!,
      'var(--border)': light.border!,
      'var(--accent-text)': light['accent-text']!,
      'var(--accent-graphic)': light['accent-text']!,
      'var(--launch)': light['btn-primary-bg']!,
      'var(--launch-active)': light['btn-primary-bg-active']!,
      'var(--on-accent)': light['btn-primary-text']!,
      'var(--status-good)': light.success!,
      'var(--status-warn)': light.warning!,
      'var(--status-serious)': light.danger!,
    };
    expect(Object.fromEntries(EXPORT_VARS)).toEqual(expected);
  });

  it('bakes a value for every var TreeSchematic uses', () => {
    const declared = new Set(EXPORT_VARS.map(([v]) => v));
    const missing = [...varsIn(SCHEMATIC_SRC)].filter((v) => !declared.has(v)).sort();
    expect(missing,
      'these resolve to nothing in a standalone SVG — invisible strokes and fills')
      .toEqual([]);
  });

  it('gives every entry a concrete light-theme colour, not another var', () => {
    for (const [name, value] of EXPORT_VARS) {
      expect(name, `${name} is not a var() reference`).toMatch(/^var\(--[a-z0-9-]+\)$/);
      expect(value, `${name} bakes to something that is not a literal colour`)
        .toMatch(/^#[0-9a-f]{3,8}$/i);
    }
  });

  it('names each var once — a duplicate would make the second replacement dead', () => {
    expect(new Set(EXPORT_VARS.map(([v]) => v)).size).toBe(EXPORT_VARS.length);
  });
});

describe('the export format table', () => {
  it('gives JPEG the extension people expect, not the format id', () => {
    expect(IMAGE_FORMAT_EXT.png).toBe('png');
    expect(IMAGE_FORMAT_EXT.jpeg).toBe('jpg');
  });

  it('offers ascending widths', () => {
    expect([...IMAGE_WIDTHS]).toEqual([...IMAGE_WIDTHS].sort((a, b) => a - b));
  });
});

/**
 * THE CERT-PACKET HEADER PRINTS THE CP THE MARGIN IS MEASURED FROM (audit
 * 2026-09-22), through the real kernel.
 *
 * It printed the theta = 0 single-plane `cp` beside the roll-swept margin, so
 * a design whose fins are not symmetric about every roll plane got a header
 * that contradicted itself and the CP marker drawn under it. And a design with
 * no lift at all got a CP of 0 and a margin, both artefacts.
 */
describe('dataHeaderLines — CP and margin, real kernel', () => {
  const units = { length: 'mm', mass: 'g' } as UnitSelection;
  const twoFins = (rotation: number): ComponentNode => ({
    type: 'trapezoidfinset', finCount: 2, rootChord: 0.05, tipChord: 0.03, sweep: 0.02,
    height: 0.03, thickness: 0.003, position: { method: 'bottom', offset: 0 }, rotation,
  } as unknown as ComponentNode);
  const staticOf = async (...parts: unknown[]): Promise<StaticInfo> => {
    const { OrkRocket, resetEngine } = await import('@online-openrocket/engine');
    resetEngine();
    const tree = { name: 'T', components: [{ type: 'stage', children: parts }] } as unknown as RocketTree;
    return OrkRocket.buildTree(tree).staticInfo();
  };
  const header = (info: StaticInfo) =>
    dataHeaderLines({ name: 'T', info, units, withMotors: false, appVersion: 'x' })[3]!;
  const nose = { type: 'nosecone', length: 0.07, aftRadius: 0.012, thickness: 0.002, shape: 'ogive' };
  const tube = (kids: unknown[]) =>
    ({ type: 'bodytube', length: 0.3, outerRadius: 0.012, thickness: 0.0003, children: kids });

  it('names only custom static margins in the schematic data header', async () => {
    const info = await staticOf(nose, tube([twoFins(0)]));
    const safetyLimits = { minStaticMargin: 0.5, maxStaticMargin: 3, maxLandingRate: 8 };
    const lines = dataHeaderLines({ name: 'T', info: { ...info, safetyLimits }, units, withMotors: false, appVersion: 'x' });
    expect(lines).toContain('Current design judged against your safety limits: minimum static margin 0.5 cal (default 1 cal).');
  });

  it('J4 S2-b1 marks reduced-build figures unavailable when a motor is omitted', async () => {
    const info = await staticOf(nose, tube([twoFins(0)]));
    const lines = dataHeaderLines({ name: 'T', info, units, withMotors: true, appVersion: 'x', omittedMotors: ['Mount A'] });
    expect(lines.join('\n')).toContain('Complete-loadout mass, CG and stability unavailable');
    expect(lines.join('\n')).toContain('Omitted motor mount: Mount A');
    expect(lines.some(line => /^Launch mass|^CG /.test(line))).toBe(false);
  }, 30000);

  it('two fins clocked 90 degrees: the forward CP, not the fins\' plane', async () => {
    const info = await staticOf(nose, tube([twoFins(Math.PI / 2)]));
    // The premise: the single plane and the swept CP really are far apart here.
    expect(info.cp * 1000).toBeCloseTo(301.611, 2);
    expect(shownCp(info) * 1000).toBeCloseTo(32.356, 2);
    const line = header(info);
    expect(line).toContain('CP 32.356 mm from nose tip');
    expect(line).not.toContain('301.611');
    expect(line).toContain('margin ⚠ -7.47 cal');
    expect(line).toContain('under-stable');
  }, 30000);

  it('a three-fin rocket is unchanged — the two CPs are one', async () => {
    const info = await staticOf(nose, tube([{ ...twoFins(0), finCount: 3 }]));
    expect(shownCp(info)).toBeCloseTo(info.cp, 12);
    expect(header(info)).toBe('CG 232.57 mm, CP 291.012 mm from nose tip, margin 2.44 cal · 15.8%');
  }, 30000);

  it('no lift at any roll angle: no CP and no margin, and it says why', async () => {
    const info = await staticOf(tube([]));
    // It used to print "CP 0 mm from nose tip, margin -6.25 cal · -50.0%".
    expect(header(info)).toBe('CG 150 mm from nose tip, no CP or margin — no lift yet');
  }, 30000);
});

it('Dec26 S7c-b8 identifies the scope of figures on a drawing with hidden parts', () => {
  const lines = dataHeaderLines({ name: 'Filtered rocket', info: null, spanM: 0.1, hiddenParts: 2,
    units: INITIAL_UNITS, withMotors: false, appVersion: 'x' });
  expect(lines).toContain('2 parts are hidden. Exterior span covers the parts shown. Other design figures cover the whole rocket.');
});
