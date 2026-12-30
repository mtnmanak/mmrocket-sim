/**
 * The print offer and the zip it hands over.
 *
 * The rule under every assertion here: splitting is OFFERED, never silent, and
 * a user who has not configured a printer sees the app behave exactly as it
 * did before splitting existed — same caption, same single STL, no extra line.
 *
 * Named case throughout, as in splitSolid.test.ts: a 3" (76.2 mm) airframe
 * with a 4:1 tangent ogive nose — 304.8 mm of cone plus a 76.2 mm shoulder,
 * 381 mm printed.
 */
import { strFromU8, unzipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ComponentNode } from '@online-openrocket/engine';
import { printerFromPreset, toPrinterVolume } from '../prefs/printers.js';
import { INITIAL_UNITS } from '../prefs/units.js';
import { splitComponent, usableBox, type PrinterVolume } from '../tree/splitSolid.js';
import { buildPrintPack, facesNeedingSupport, printOffer, printPackReadme, SINGLE_BUTTON, standingEnd } from './printPack.js';
import { componentSolid, NO_PRINTABLE_VOLUME_NOTE } from '../tree/solidMesh.js';
import { paperTemplateGeometry } from './paperTemplates.js';

const node = (type: string, params: Record<string, unknown>): ComponentNode =>
  ({ type, ...params } as unknown as ComponentNode);

const H2D = toPrinterVolume(printerFromPreset('bambu-h2d')!)!;

it.each(['nosecone', 'transition'] as const)('Dec21:S4b-1 rejects a zero-wall hollow %s with a walled shoulder', async type => {
  const prefix = type === 'nosecone' ? 'shoulder' : 'foreShoulder';
  const part = node(type, { shape: 'conical', length: 0.4, foreRadius: 0.025, aftRadius: 0.027, thickness: 0,
    [`${prefix}Radius`]: 0.023, [`${prefix}Length`]: 0.02, [`${prefix}Thickness`]: 0.002 });
  expect(printOffer(part, {}, null)).toMatchObject({ kind: 'refuse', note: NO_PRINTABLE_VOLUME_NOTE });
  expect(splitComponent(part, {}, H2D)?.plan).toMatchObject({ segments: 0, reason: NO_PRINTABLE_VOLUME_NOTE });
  expect(await componentSolid(part, {})).toBeNull();
  expect(paperTemplateGeometry(part, {})).toEqual(paperTemplateGeometry({ ...part, thickness: 0.002 }, {}));
  expect(await componentSolid({ ...part, filled: true }, {})).not.toBeNull();
});

it('Dec21:S4b-6 describes the exhausted split search without claiming seven pieces are necessary', () => {
  const part = node('transition', { shape: 'conical', length: 0.093,
    foreRadius: 0.038, aftRadius: 0.03812, thickness: 0.002 });
  const offer = printOffer(part, {}, { x: 0.2, y: 0.2, z: 0.027, margin: 0 });
  expect(offer).toMatchObject({ kind: 'refuse', split: null });
  expect(offer.note).toContain('No split into 6 pieces or fewer was found for this printer.');
  expect(offer.note).toContain('exports the whole part');
  expect(offer.note).not.toContain('buying the tube');
  const tube = node('bodytube', { length: 3, outerRadius: 0.027, thickness: 0.002 });
  expect(printOffer(tube, {}, H2D).note).toContain('For a long tube, buying the tube is easier.');
  expect(printOffer({ ...tube, length: 0.1, outerRadius: 0.18 }, {}, H2D).note).not.toContain('buying the tube');
});

it('Dec21:S4b-b4 keeps the lean and calls out support for a shoulder ledge', () => {
  const cone = node('nosecone', { shape: 'conical', length: 0.32, aftRadius: 0.025, thickness: 0.002,
    shoulderRadius: 0.018, shoulderLength: 0.02, shoulderThickness: 0.002 });
  const printer = { x: 0.25, y: 0.25, z: 0.325, margin: 0 };
  expect(printOffer(cone, {}, printer)).toMatchObject({ kind: 'single', note: expect.stringContaining('leaned') });
  expect(printOffer(cone, {}, printer).note).toContain('shoulder ledge may need support');
  expect(printOffer({ ...cone, shoulderRadius: 0 }, {}, { ...printer, z: 0.31 }).note).not.toContain('shoulder ledge');
});

it('Dec21:S7c-b7 quotes the bore at the entrance to a reducing joint', () => {
  const reducer = node('transition', { shape: 'conical', length: 0.5,
    foreRadius: 0.05, aftRadius: 0.03, thickness: 0.002 });
  const split = splitComponent(reducer, {}, H2D)!;
  expect(split.plan.cuts[0]).toBeCloseTo(0.25, 9);
  expect(printPackReadme(split, 'Reducer', H2D)).toMatch(/76 mm .* joint bore, 0\.7% is 0\.532 mm/);
});

it('S4b-b9 refuses printer-fit advice for a tube whose STL has no solid volume', async () => {
  const printer = { x: 0.25, y: 0.25, z: 0.25, margin: 0 };
  const tube = node('bodytube', { length: 0.1, outerRadius: 0.027, thickness: 0 });
  expect(await componentSolid(tube, {})).toBeNull();
  expect(splitComponent(tube, {}, printer)?.plan.fits).toBe(false);
  expect(printOffer(tube, {}, printer)).toMatchObject({ kind: 'refuse', note: expect.stringMatching(/wall thickness/) });
  expect(printOffer({ ...tube, filled: true }, {}, printer).note).toMatch(/fits your printer upright/);
});

it('S4b-6 describes the omitted shoulder even without a configured printer', () => {
  const cone = node('nosecone', { length: 0.15, aftRadius: 0.027, thickness: 0.002,
    shoulderRadius: 0.023, shoulderLength: 0.030, shoulderThickness: 0 });
  expect(printOffer(cone, {}, null)).toMatchObject({ kind: 'single', tone: 'warn',
    note: expect.stringMatching(/leaves out.*shoulder/) });
});

it('describes an omitted shoulder in the ZIP README', async () => {
  const cone = node('nosecone', { length: 0.6, aftRadius: 0.027, thickness: 0.002,
    shoulderRadius: 0.023, shoulderLength: 0.03, shoulderThickness: 0, shoulderCapped: true });
  const offer = printOffer(cone, {}, H2D);
  expect(offer.kind).toBe('split');
  const pack = await buildPrintPack(offer.split!, 'Cone', H2D);
  const readme = strFromU8(unzipSync(pack.bytes)['README.txt']!);
  expect(readme.split('GLUING')[0]).toMatch(/WHAT IS IN HERE[\s\S]+The STL leaves out any shoulder and end cap/);
});

it('S4b-4 gives the bed rotation required by a diagonal fit in the visible offer', () => {
  const printer = { x: 0.236, y: 0.236, z: 0.378, margin: 0.008 };
  const offer = printOffer(node('bodytube', { length: 0.4, outerRadius: 0.02, thickness: 0.002 }), {}, printer);
  expect(offer.kind).toBe('single');
  expect(offer.note).toMatch(/footprint.*rotated.*bed/);
});

it('S4b-11 gives the lean and bed rotation in radians alongside the certified degrees', () => {
  const printer = { x: 0.236, y: 0.236, z: 0.378, margin: 0.008 };
  const tube = node('bodytube', { length: 0.4, outerRadius: 0.02, thickness: 0.002 });
  const units = { ...INITIAL_UNITS, angle: 'rad' };
  const { plan } = splitComponent(tube, {}, printer, units)!;
  for (const text of [plan.reason, printOffer(tube, {}, printer, 'printer', units).note]) {
    expect(text).toContain('leaned 0.523598776 rad (30°) off vertical');
    expect(text).toContain('rotated 0.785398163 rad (45°) on the bed');
  }
  expect(plan.reason).toContain('steepest wall is 0 rad (0°) off axis');
  expect(plan.reason).toContain('the checked outer walls stay within 0.785398163 rad (45°) of vertical');
});

it('S4b-1 explains an unusable stated bore before the export click', () => {
  const offer = printOffer(node('centeringring', { outerRadius: 0.02, innerRadius: 0.02, length: 0.003 }),
    { mountOuterRadius: 0.0095 }, null);
  expect(offer.tone).toBe('warn');
  expect(offer.note).toMatch(/inside diameter.*outside diameter/i);
});

it('prints a readable angle for the 220.5 mm bed without losing the fit', () => {
  const printer = { x: 0.2205, y: 0.06, z: 0.389, margin: 0 };
  const tube = node('bodytube', { length: 0.4, outerRadius: 0.03, thickness: 0.002 });
  const offer = printOffer(tube, {}, printer);
  expect(offer.note).toContain('leaned 24.5\u00b0');
  const angle = Number(offer.note!.match(/leaned ([\d.]+)/)![1]) * Math.PI / 180;
  expect(0.4 * Math.sin(angle) + 0.06 * Math.cos(angle)).toBeLessThanOrEqual(printer.x + 1e-9);
  expect(0.4 * Math.cos(angle) + 0.06 * Math.sin(angle)).toBeLessThanOrEqual(printer.z + 1e-9);
  const units = { ...INITIAL_UNITS, angle: 'rad' };
  const radians = printOffer(tube, {}, printer, 'printer', units);
  expect(radians.note).toContain('leaned 0.427605667 rad (24.5°) off vertical');
  expect(splitComponent(tube, {}, printer, units)?.plan.reason)
    .toContain('leaned 0.427605667 rad (24.5°) off vertical');
});

it('offers a fractional lean whose printed angle fits the printer', () => {
  const printer = { x: 0.221421066, y: 0.06, z: 0.388593035, margin: 0 };
  const offer = printOffer(node('bodytube', { length: 0.4, outerRadius: 0.03, thickness: 0.002 }), {}, printer);
  const angle = Number(offer.note!.match(/leaned ([\d.]+)/)![1]) * Math.PI / 180;
  expect(0.4 * Math.sin(angle) + 0.06 * Math.cos(angle)).toBeLessThanOrEqual(printer.x + 1e-9);
  expect(0.4 * Math.cos(angle) + 0.06 * Math.sin(angle)).toBeLessThanOrEqual(printer.z + 1e-9);
});

it('B6 unresolved transition ends have a measurement warning before printing', () => {
  const offer = printOffer(node('transition', { foreRadius: 0.03 }), {}, null);
  expect(offer.tone).toBe('warn');
  expect(offer.note).toContain('Measure both end diameters');
});
const MK4S = toPrinterVolume(printerFromPreset('prusa-mk4s')!)!;

/**
 * Usable Z, taken from the splitter rather than restated here. The margin
 * comes off X and Y TWICE (the part is inset from both bed edges) and off Z
 * ONCE (it stands on the bed, so only the top needs keeping clear), so the H2D
 * gives 325 - 8 = 317 mm and the MK4S 220 - 8 = 212 mm. Fixtures below are
 * written as offsets from this rather than as fresh millimetre constants —
 * hard-coded lengths are exactly how this file drifted the last time the
 * convention moved.
 */
const UZ = (p: PrinterVolume): number => usableBox(p).z;

const R3IN = 0.0381;
const WALL = 0.002;

const nose3in = (extra: Record<string, unknown> = {}): ComponentNode => node('nosecone', {
  shape: 'ogive', shapeParameter: 1, length: 0.3048, aftRadius: R3IN, thickness: WALL,
  shoulderRadius: 0.0356, shoulderLength: 0.0762, shoulderThickness: WALL,
  ...extra,
});

/**
 * The case that genuinely needs a different piece count on a smaller machine:
 * a 5" Goblin's nose — Ø130.8 mm, a 4:1 ogive so 523.2 mm of cone, plus a
 * 126.8 mm shoulder = 650 mm printed. Ø130.8 puts the spigot on its 30 mm cap,
 * so the per-segment span is (usable Z - 30): H2D 317 - 30 = 287 and
 * 650/287 = 2.27 -> 3 pieces; MK4S 212 - 30 = 182 and 650/182 = 3.57 -> 4.
 * Ø130.8 still goes on the MK4S's 194 mm usable bed, so neither machine
 * refuses it outright.
 */
const goblin5in = (): ComponentNode => node('nosecone', {
  shape: 'ogive', shapeParameter: 1, length: 0.5232, aftRadius: 0.0654, thickness: WALL,
  shoulderRadius: 0.0629, shoulderLength: 0.1268, shoulderThickness: WALL,
});

const tube = (length: number, extra: Record<string, unknown> = {}): ComponentNode =>
  node('bodytube', { outerRadius: R3IN, thickness: WALL, length, ...extra });

it('W4-r19 offers six printable pieces for a 93 mm tube on a 27 mm usable bed height', () => {
  const printer = { x: 0.2, y: 0.2, z: 0.027, margin: 0 };
  const offer = printOffer(tube(0.093), {}, printer);
  expect(offer.kind).toBe('split');
  expect(offer.split?.loops).toHaveLength(6);
  expect(offer.note).toContain('The longest glued spigot is 19.05 mm (0.75 in).');
  const capped = printOffer(tube(0.093), {}, { ...printer, maxSegments: 5 });
  expect(capped).toMatchObject({ kind: 'refuse', button: SINGLE_BUTTON, split: null });
  expect(capped.note).toMatch(/No split into 5 pieces or fewer was found.*exports the whole part/);
});

describe('printOffer — no printer configured (the compatibility guarantee)', () => {
  it('a part that any printer swallows offers the unchanged button and NO line', () => {
    const o = printOffer(tube(0.1), {}, null);
    expect(o.kind).toBe('single');
    expect(o.button).toBe('🖨 STL for printing (mm)');
    expect(o.button).toBe(SINGLE_BUTTON);
    expect(o.note).toBeNull();
    expect(o.split).toBeNull();
  });

  it('a big part gets one hint, and still the unchanged button', () => {
    const o = printOffer(nose3in(), {}, null);
    expect(o.kind).toBe('single');
    expect(o.button).toBe(SINGLE_BUTTON);
    expect(o.note).toBe('381 mm (15 in) long — set your printer in Preferences to check it fits.');
    expect(o.tone).toBe('info');
  });

  it('the hint threshold is the smallest machine we list (A1 mini, 180 - 8 mm)', () => {
    // The A1 mini is 180 mm of Z and the margin comes off it ONCE, so the hint
    // starts at 172 mm — not the 164 mm a doubled margin used to give. Pinned
    // against usableBox() so the two cannot drift apart again.
    expect(UZ({ x: 0.180, y: 0.180, z: 0.180 })).toBeCloseTo(0.172, 12);
    expect(printOffer(tube(0.170), {}, null).note).toBeNull();
    expect(printOffer(tube(0.175), {}, null).note).toMatch(/^175 mm \(6\.89 in\) long —/);
  });

  it('a fin is not a revolve and is untouched in every state', () => {
    const fin = node('trapezoidfinset', { rootChord: 0.06, tipChord: 0.03, height: 0.05, thickness: 0.003 });
    for (const p of [null, H2D]) {
      const o = printOffer(fin, {}, p);
      expect(o.kind).toBe('single');
      expect(o.button).toBe(SINGLE_BUTTON);
      expect(o.note).toBeNull();
    }
  });

  it('a ring part with no bore to size from warns that its diameter is a placeholder', () => {
    // It used to print the 24 mm placeholder with nothing on screen to say so
    // (audit 2026-09-22). Printer or not, the warning comes first.
    for (const p of [null, H2D]) {
      const o = printOffer(node('bulkhead', { length: 0.004 }), {}, p);
      expect(o.kind).toBe('single');
      expect(o.button).toBe(SINGLE_BUTTON);
      expect(o.note).toBe('Diameter assumed: 24 mm (0.945 in) is a placeholder — the app could not find the '
        + 'tube this part sits in. Measure the bore before you print or cut it.');
      expect(o.tone).toBe('warn');
    }
    // ...and a sized one says nothing, as before.
    expect(printOffer(node('bulkhead', { length: 0.004 }), { parentInnerRadius: 0.0366 }, null).note).toBeNull();
  });

  it('a centering ring no tube passes through warns that its bore is a placeholder', () => {
    // An automatic bore with no inner tube overlapping the ring is cut at half
    // the OD and labelled "(assumed bore)" INSIDE the file, and nothing on
    // screen said so (audit 2026-09-30 review): LEM-IV's "Retainer Plate",
    // 41 mm aft of its motor tube, printed a 49.5 mm hole a 75 mm motor cannot
    // pass. Printer or not, the warning comes first, as for an assumed size.
    const plate = node('centeringring', { length: 0.0032, outerRadius: 0.04953 });
    for (const p of [null, H2D]) {
      const o = printOffer(plate, { parentInnerRadius: 0.0495 }, p);
      expect(o.kind).toBe('single');
      expect(o.button).toBe(SINGLE_BUTTON);
      expect(o.note).toBe('Bore assumed: 49.53 mm (1.95 in) is a placeholder — no motor mount passes through this '
        + 'ring. Measure what goes through it before you print or cut it.');
      expect(o.tone).toBe('warn');
    }
    // A tube that overlaps the ring but is wider than it is named, as the DXF names it.
    expect(printOffer(plate, { parentInnerRadius: 0.0495, mountOuterRadius: 0.05 }, null).note)
      .toBe('Bore assumed: 49.53 mm (1.95 in) is a placeholder — motor mount ⌀ 100 mm (3.937 in) does not fit this '
        + "ring's 99.06 mm (3.9 in) OD. Measure what goes through it before you print or cut it.");
    expect(printOffer(plate, { mountOuterRadius: 0 }, null).note).toContain('the motor mount has no usable diameter');
    // Size AND bore assumed: the diameter warning, with the hole named in it.
    expect(printOffer(node('centeringring', { length: 0.003 }), {}, null).note)
      .toBe('Diameter assumed: 24 mm (0.945 in) is a placeholder — the app could not find the tube this part '
        + 'sits in. Measure the bore before you print or cut it. The hole through it is a placeholder too.');
    // ...and a ring the mount passes through says nothing, as before.
    expect(printOffer(plate, { parentInnerRadius: 0.0495, mountOuterRadius: 0.0401574 }, null).note).toBeNull();
  });

  it.each([
    [0.025, "motor mount equals this ring's"],
    [5e-10, 'the motor mount has no usable diameter'],
  ] as const)('S7c-g5 r3 explains the placeholder for a %s m mount radius', (mountOuterRadius, reason) => {
    const plate = node('centeringring', { length: 0.0032, outerRadius: 0.025 });
    expect(printOffer(plate, { mountOuterRadius }, null).note).toContain(`is a placeholder — ${reason}`);
  });
});

describe('printOffer — printer set, part fits', () => {
  it('rounds a fractional lean in the printer advice', () => {
    const offer = printOffer(node('bodytube', { length: 0.4, outerRadius: 0.03 }), {},
      { x: 0.221066483, y: 0.06, z: 0.389059730, margin: 0 }, 'Custom');
    expect(offer.note).toMatch(/leaned 24\.\d°/);
    expect(offer.note).not.toMatch(/24\.\d{2}/);
  });
  it.each([0.05, 0.4])('omits the print-size note for a zero-radius tube-fin set %s m long', length => {
    const offer = printOffer(node('tubefinset', { outerRadius: 0, length }),
      { bodyRadius: 0.027 }, { x: 0.256, y: 0.256, z: 0.256 }, 'P1S');
    expect(offer.kind).toBe('single');
    expect(offer.note).toBeNull();
    expect(offer.tone).toBe('none');
    expect(offer.split).toBeNull();
  });

  it('confirms the fit quietly and still exports one STL', () => {
    const o = printOffer(tube(0.300), {}, H2D, 'Bambu H2D');
    expect(o.kind).toBe('single');
    expect(o.button).toBe(SINGLE_BUTTON);
    expect(o.note).toBe('300 mm (11.811 in) — fits your Bambu H2D upright.');
    expect(o.tone).toBe('info');
    expect(o.split).toBeNull();
  });

  it('says so when the fit needed the 30° lean', () => {
    // usable Z + 3 mm = 320: past the H2D's 317 mm, so it cannot stand up.
    // (The old 312 mm fixture now does stand up and exercised nothing.) A
    // cylinder's wall is 0° off axis, so it gets the whole 30° ceiling and
    // stands 320*cos30 + 76.2*sin30 = 277.1 + 38.1 = 315.2 mm, inside 317.
    const o = printOffer(tube(UZ(H2D) + 0.003), {}, H2D, 'Bambu H2D');
    expect(o.note).toBe('320 mm (12.598 in) — fits your Bambu H2D leaned 30° off vertical.');
    expect(o.kind).toBe('single');
  });
});

describe('printOffer — printer set, part does not fit', () => {
  it('puts the piece count in the button and the arithmetic in an amber line', () => {
    const o = printOffer(nose3in(), {}, H2D, 'Bambu H2D');
    expect(o.kind).toBe('split');
    expect(o.button).toBe('🖨 STL for printing — 2 pieces');
    expect(o.tone).toBe('warn');
    // 325 mm of Z less the 8 mm kept clear at the TOP is 317 usable — the
    // margin is not taken off the bottom, because the part stands on the bed —
    // so 381 - 317 = 64 mm over, not the 72 a doubled margin gave.
    // The quoted spigot is the one that gets BUILT (0.25 x the local Ø, 16 mm
    // where the cut lands on the cone), not the larger figure the plan
    // reserves from the worst-case Ø76.2 — the user gets the real part.
    expect(Math.round((0.381 - UZ(H2D)) * 1000)).toBe(64);
    expect(o.note).toBe(
      '381 mm (15 in) — 64 mm (2.52 in) too long for your Bambu H2D. '
      + 'Exports as 2 segments with a 16.407 mm (0.646 in) glued spigot.',
    );
    expect(o.split!.plan.segments).toBe(2);
    expect(o.split!.loops).toHaveLength(2);
  });

  it('a smaller machine plans more pieces', () => {
    // The 3" nose is 2 pieces on BOTH machines now (381/(212 - 19.05) = 1.97
    // on the MK4S), so it can no longer show this. The 650 mm 5" Goblin nose
    // can: 3 on the H2D, 4 on the MK4S — see goblin5in() for the arithmetic.
    const big = printOffer(goblin5in(), {}, H2D, 'Bambu H2D');
    expect(big.button).toBe('🖨 STL for printing — 3 pieces');
    expect(big.note).toContain('Exports as 3 segments');
    const o = printOffer(goblin5in(), {}, MK4S, 'Prusa MK4S');
    expect(o.button).toBe('🖨 STL for printing — 4 pieces');
    expect(o.note).toContain('Exports as 4 segments');
  });

  it('Dec21:S7c-b10 carries the same alignment advice into the split ZIP', async () => {
    for (const type of ['railbutton', 'launchlug', 'freeformfinset', 'podset', 'streamer']) {
      const offer = printOffer(tube(0.6, { children: [node(type, {})] }), {}, H2D);
      expect(offer.kind).toBe('split');
      const pack = await buildPrintPack(offer.split!, 'Tube', H2D);
      const readme = strFromU8(unzipSync(pack.bytes)['README.txt']!);
      expect(offer.note?.includes('alignment line')).toBe(type !== 'streamer');
      expect(readme.includes('alignment line')).toBe(type !== 'streamer');
      if (type !== 'streamer') {
        expect(readme).toContain('  Draw an alignment line down the outside before gluing.\n  The round joints');
      }
    }
  });
});

describe('printOffer — refuse rather than mislead', () => {
  it('a part wider than the bed cannot be helped by an axial cut', () => {
    const fat = node('bodytube', { outerRadius: 0.2, thickness: 0.003, length: 0.5 });
    const o = printOffer(fat, {}, H2D, 'Bambu H2D');
    expect(o.kind).toBe('refuse');
    expect(o.button).toBe(SINGLE_BUTTON);
    expect(o.tone).toBe('warn');
    expect(o.note).toContain('cannot be split');
    expect(o.note).toContain('wider than');
    expect(o.split).toBeNull();
  });

  it('a solid rod too thin for an on-axis stub is refused with the reason', () => {
    // Ø4 mm, wall thicker than the radius: solid, and 0.7 mm of stub is not a joint.
    const rod = node('bodytube', { outerRadius: 0.002, thickness: 0.05, length: 0.5 });
    const o = printOffer(rod, {}, H2D, 'Bambu H2D');
    expect(o.kind).toBe('refuse');
    expect(o.note).toMatch(/solid/);
    expect(o.note).toContain('The button exports the whole part.');
  });
});

describe('which end a printed piece stands on, and what still needs supports (Dec21:S7c-b3)', () => {
  const pieces = (n: ComponentNode, printer: PrinterVolume = H2D) => {
    const s = splitComponent(n, {}, printer)!;
    expect(s.loops.length).toBeGreaterThan(1);
    return s.loops.map(standingEnd);
  };

  it('stands every piece of a tube on its fore end, spigot up, where nothing needs supports', () => {
    const [fore, aft] = pieces(tube(0.5));
    expect(fore).toEqual({ down: 'fore', faces: [] });
    expect(aft!.faces).toEqual([]);
    // The other way up the piece stands on its spigot, and its wall starts as a flat ring in mid-air.
    const [ring] = facesNeedingSupport(splitComponent(tube(0.5), {}, H2D)!.loops[0]!, 'aft');
    expect(ring).toMatchObject({ kind: 'ring', width: expect.closeTo(WALL + 0.00015, 6), height: expect.closeTo(0.01905, 6) });
  });

  it('keeps a nose cone\'s tip up, on its spigot, and turns the shoulder piece over', () => {
    const [tip, base] = pieces(nose3in());
    expect(tip!.down).toBe('aft');
    expect(tip!.faces).toEqual([expect.objectContaining({ kind: 'ring', width: expect.closeTo(WALL + 0.00015, 6) })]);
    expect(base).toEqual({ down: 'fore', faces: [] });
    // Shoulder down, that piece would need supports under the 2.5 mm step of its own base.
    expect(facesNeedingSupport(splitComponent(nose3in(), {}, H2D)!.loops[1]!, 'aft'))
      .toEqual([expect.objectContaining({ kind: 'ring', width: expect.closeTo(R3IN - 0.0356, 6), height: expect.closeTo(0.0762, 6) })]);
  });

  it('lists the ring that sets the joint also where the wall is a single line wide', () => {
    // A 0.4 mm wall with the 0.05 mm clearance of a thin CA joint: the land is 0.45 mm.
    const s = splitComponent(nose3in({ thickness: 0.0004, shoulderThickness: 0.0004 }), {}, { ...H2D, clearance: 0.00005 })!;
    const tip = standingEnd(s.loops[0]!);
    expect(tip.down).toBe('aft');
    expect(tip.faces).toEqual([expect.objectContaining({ kind: 'ring', sloped: false, width: expect.closeTo(0.00045, 6) })]);
  });

  it.each([[10, 0.3, 1], [18, 0.3, 1], [27.4, 0.3, 1], [10, 0.29, 0], [18, 0.29, 0]])(
    'lists a flat step at %s mm radius that is %s mm wide: %s', (inner, step, faces) => {
      const r = inner / 1000, R = (inner + step) / 1000;
      // A collar halfway up a solid peg that stands on its aft end.
      expect(facesNeedingSupport([[0, 0], [0, R], [0.01, R], [0.01, r], [0.02, r], [0.02, 0]], 'aft')).toHaveLength(faces);
    });

  it('finds the flat ceilings of a filled nose, which close over the axis', () => {
    const s = splitComponent(nose3in({ filled: true }), {}, H2D)!;
    // Shoulder down, the solid nose base spans the hollow shoulder: 67 mm of flat ceiling, open from below.
    expect(facesNeedingSupport(s.loops[1]!, 'aft')).toContainEqual(
      expect.objectContaining({ kind: 'ceiling', width: expect.closeTo(2 * 0.0336, 6), height: expect.closeTo(0.0762, 6) }));
    const [tip, base] = s.loops.map(standingEnd);
    expect(tip!.faces[0]!.width).toBeGreaterThan(0.015);
    // Turned over, only the end of the socket hole is left.
    expect(base!.down).toBe('fore');
    expect(base!.faces).toEqual([expect.objectContaining({ kind: 'ceiling' })]);
    expect(base!.faces[0]!.width).toBeLessThan(0.017);
  });

  it('stands a tail cone\'s point up: its base is the fore end', () => {
    const [base, point] = pieces(nose3in({ flipped: true }));
    expect(point).toEqual({ down: 'fore', faces: [] });
    expect(base!.faces).toHaveLength(1);
  });

  it('never stands a piece on its point, however thin its spigot, nor on a neck half as wide as its other end', () => {
    // 29 mm conical nose, 232 mm long, on a 120 mm machine: the tip piece's spigot is under 2 mm in radius.
    const small: PrinterVolume = { x: 0.12, y: 0.12, z: 0.12 };
    for (const filled of [true, false]) {
      const slim = node('nosecone', { shape: 'conical', length: 0.232, aftRadius: 0.0145, thickness: filled ? 0.002 : 0.003, filled });
      const s = splitComponent(slim, {}, small)!;
      const tip = standingEnd(s.loops[0]!);
      expect(tip.down).toBe('aft');
      expect(tip.faces).toHaveLength(1);
      expect(printPackReadme(s, 'Slim', small)).toContain('piece 1: AFT end down, standing on its spigot');
    }
    // A cone from 10 mm to 76.2 mm: 187 mm of it on a 10 mm foot would come off the bed.
    const flare = node('transition', { shape: 'conical', length: 0.35, foreRadius: 0.005, aftRadius: 0.0381, thickness: WALL });
    const first = standingEnd(splitComponent(flare, {}, { x: 0.21, y: 0.21, z: 0.22 })!.loops[0]!);
    expect(first.down).toBe('aft');
    expect(first.faces).toEqual([expect.objectContaining({ kind: 'ring', width: expect.closeTo(WALL + 0.00015, 6) })]);
    // Filled, its spigot is a stub of 8 mm radius at most: the wide ring around the stub is what the supports hold up.
    const solid = standingEnd(splitComponent({ ...flare, filled: true }, {}, { x: 0.21, y: 0.21, z: 0.22 })!.loops[0]!);
    expect(solid.down).toBe('aft');
    expect(solid.faces).toEqual([expect.objectContaining({ kind: 'ring', sloped: false })]);
    expect(solid.faces[0]!.outer).toBeGreaterThan(0.02);
    expect(solid.faces[0]!.width).toBeGreaterThan(0.01);
    // A neck of half the other end's width or more is a foot, and needs nothing.
    const mild = node('transition', { shape: 'conical', length: 0.35, foreRadius: 0.025, aftRadius: 0.0381, thickness: WALL, filled: true });
    expect(standingEnd(splitComponent(mild, {}, { x: 0.21, y: 0.21, z: 0.22 })!.loops[0]!)).toEqual({ down: 'fore', faces: [] });
  });

  it.each(['conical', 'ogive', 'ellipsoid', 'parabolic', 'haack', 'power'])('stands the tip piece of a blunt or slim %s nose on its spigot, never on the point', (shape) => {
    let seen = 0;
    for (const filled of [true, false]) for (const flipped of [true, false]) for (const [aftRadius, length] of [[0.0762, 0.1372], [0.0381, 0.2], [0.02, 0.3]] as const) {
      const nose = node('nosecone', { shape, shapeParameter: 0.5, length, aftRadius, thickness: 0.003, filled, flipped,
        shoulderRadius: aftRadius - 0.003, shoulderLength: 0.038, shoulderThickness: 0.003 });
      const s = splitComponent(nose, {}, { x: 0.18, y: 0.18, z: 0.13 });
      if (!s || s.loops.length < 2) continue;
      seen++;
      // Turned round, the nose's point is the aft end of the last piece.
      expect(standingEnd(s.loops[flipped ? s.loops.length - 1 : 0]!).down).toBe(flipped ? 'fore' : 'aft');
    }
    expect(seen).toBeGreaterThan(5);
  });

  it('stands a filled piece on a neck that is wide enough, not on its stub', () => {
    // 40 mm across, against a ring of 81 mm around a 16 mm stub that would need supports and then sanding flat.
    const part = node('transition', { shape: 'conical', filled: true, foreRadius: 0.020, aftRadius: 0.050, length: 0.25, thickness: 0.0025,
      aftShoulderRadius: 0.0475, aftShoulderLength: 0.09, aftShoulderThickness: 0.0025 });
    expect(standingEnd(splitComponent(part, {}, H2D)!.loops[0]!)).toEqual({ down: 'fore', faces: [] });
  });

  it('lists the inside of a capped shoulder only when it is overhead', () => {
    const part = node('transition', { shape: 'conical', length: 0.35, foreRadius: 0.0381, aftRadius: 0.0508, thickness: WALL,
      foreShoulderRadius: 0.0361, foreShoulderLength: 0.05, foreShoulderThickness: WALL, foreShoulderCapped: true });
    const first = splitComponent(part, {}, H2D)!.loops[0]!;
    expect(facesNeedingSupport(first, 'aft').map((f) => f.kind)).toContain('ceiling');
    expect(facesNeedingSupport(first, 'fore').map((f) => f.kind)).not.toContain('ceiling');
  });

  it('counts how far a face sticks out past 45°, not its angle alone', () => {
    const cone = (length: number): Array<[number, number]> => [[0, 0], [0, 0.05], [length, 0.02], [length, 0]];
    expect(facesNeedingSupport(cone(0.02), 'aft')).toEqual([expect.objectContaining({ kind: 'ring', width: expect.closeTo(0.03, 9), height: expect.closeTo(0, 9) })]);
    expect(facesNeedingSupport(cone(0.03), 'aft')).toEqual([]); // exactly 45°
    // 48° over 2 mm (a spigot's lead-in in a boat tail) hangs 0.2 mm past the line; the same angle over 30 mm hangs 3 mm.
    expect(facesNeedingSupport([[0, 0], [0, 0.0520], [0.1 - 0.002 / 1.11, 0.0520], [0.1, 0.05], [0.1, 0]], 'aft')).toEqual([]);
    expect(facesNeedingSupport([[0, 0], [0, 0.08], [0.1 - 0.03 / 1.11, 0.08], [0.1, 0.05], [0.1, 0]], 'aft')).toHaveLength(1);
  });

  it('tells a ledge inside the bore from a ring outside, whichever way the profile runs', () => {
    const shelf: Array<[number, number]> = [[0, 0.010], [0, 0.030], [0.1, 0.030], [0.1, 0.028], [0.02, 0.028], [0.02, 0.010]];
    const want = [expect.objectContaining({ kind: 'ledge', width: expect.closeTo(0.018, 9), height: expect.closeTo(0.08, 9) })];
    expect(facesNeedingSupport(shelf, 'aft')).toEqual(want);
    expect(facesNeedingSupport([...shelf].reverse(), 'aft')).toEqual(want);
    expect(facesNeedingSupport(shelf, 'fore')).toEqual([]);
  });

  it('tells inside from outside where a steep wall touches the axis or the bed', () => {
    // A blunt solid point standing on its tip: the outside wall climbs from the axis.
    const point: Array<[number, number]> = [[0, 0], [0, 0.05], [0.09, 0.05], [0.1, 0]];
    expect(facesNeedingSupport(point, 'aft')).toEqual([expect.objectContaining({ kind: 'ring', sloped: true, width: expect.closeTo(0.05, 9), height: expect.closeTo(0, 9) })]);
    // A bore that opens steeply down to the bed: its wall is inside.
    const bell: Array<[number, number]> = [[0, 0.010], [0, 0.013], [0.02, 0.093], [0.02, 0.090]];
    expect(facesNeedingSupport(bell, 'aft')).toEqual([expect.objectContaining({ kind: 'ledge', sloped: true, height: expect.closeTo(0, 9) })]);
    // The same bell the other way up leans outside.
    expect(facesNeedingSupport(bell, 'fore')).toEqual([expect.objectContaining({ kind: 'ring', sloped: true, height: expect.closeTo(0, 9) })]);
  });

  it('judges a flat step and the steep wall it runs into as two faces, and words each', () => {
    const P: PrinterVolume = { x: 0.35, y: 0.35, z: 0.11, margin: 0.008 };
    const part = node('transition', { shape: 'conical', foreRadius: 0.14, aftRadius: 0.04, length: 0.09, thickness: 0.003,
      foreShoulderRadius: 0.10, foreShoulderLength: 0.05, foreShoulderThickness: 0.003 });
    const s = splitComponent(part, {}, P)!;
    const first = facesNeedingSupport(s.loops[0]!, 'aft');
    expect(first).toContainEqual(expect.objectContaining({ kind: 'ring', sloped: false, width: expect.closeTo(0.00315, 4) }));
    expect(first).toContainEqual(expect.objectContaining({ kind: 'ring', sloped: true }));
    // An hourglass hangs over its waist whichever end is down; a cup on its narrow end hangs from the bed.
    const hourglass: Array<[number, number]> = [[0, 0], [0, 0.05], [0.02, 0.01], [0.04, 0.05], [0.04, 0]];
    const cup: Array<[number, number]> = [[0, 0], [0, 0.05], [0.02, 0.026], [0.02, 0]];
    expect(standingEnd(cup)).toEqual({ down: 'fore', faces: [] });
    const readme = printPackReadme({ ...s, loops: [hourglass, hourglass] }, 'Reducer', P);
    expect(readme).toContain('piece 1: the outside wall where it leans out past 45°, hanging 40 mm (1.5748 in) over, 20 mm (0.7874 in) above the bed');
    expect(facesNeedingSupport(cup, 'aft')).toEqual([expect.objectContaining({ kind: 'ring', sloped: true, height: expect.closeTo(0, 9) })]);
    expect(printPackReadme({ ...s, loops: [hourglass, hourglass] }, 'Reducer', P, 'printer', { ...INITIAL_UNITS, angle: 'rad' }))
      .toMatch(/leans out past 0\.785\d* rad/);
  });

  it('lists a wide ceiling that closes at a slope, as inside a blunt cone', () => {
    const P: PrinterVolume = { x: 0.35, y: 0.35, z: 0.14, margin: 0.008 };
    const blunt = node('nosecone', { shape: 'conical', flipped: true, length: 0.09, aftRadius: 0.12, thickness: 0.003,
      shoulderRadius: 0.115, shoulderLength: 0.08, shoulderThickness: 0.003 });
    const s = splitComponent(blunt, {}, P)!;
    const last = standingEnd(s.loops[s.loops.length - 1]!);
    expect(last.down).toBe('fore');
    expect(last.faces).toEqual([expect.objectContaining({ kind: 'ceiling', sloped: true })]);
    expect(last.faces[0]!.width).toBeGreaterThan(0.2);
    expect(printPackReadme(s, 'Blunt', P)).toMatch(/piece 2: a ceiling inside it that closes at more than 45°, 2\d\d(\.\d)? mm/);
  });

  it('calls the ring around a stub thinner than a ceiling\'s hole a ring, not a ceiling', () => {
    const stub: Array<[number, number]> = [[0, 0], [0, 0.02], [0.1, 0.02], [0.1, 0.0016], [0.112, 0.0016], [0.112, 0]];
    expect(facesNeedingSupport(stub, 'aft')).toEqual([expect.objectContaining({ kind: 'ring', sloped: false, width: expect.closeTo(0.0184, 9) })]);
  });

  it('leaves out the self-closing inside of a nose tip and a step finer than a nozzle line', () => {
    // The last 16 mm across inside an ellipsoid tip, then a 4 mm flat.
    const dome: Array<[number, number]> = [[0, 0], [0, 0.030], [0.1, 0.030], [0.1, 0.028], [0.030, 0.028], [0.010, 0.008], [0.005, 0.002], [0.005, 0]];
    expect(facesNeedingSupport(dome, 'aft')).toEqual([]);
    const step: Array<[number, number]> = [[0, 0.010], [0, 0.03025], [0.05, 0.03025], [0.05, 0.030], [0.1, 0.030], [0.1, 0.010]];
    expect(facesNeedingSupport(step, 'aft')).toEqual([]);
  });

  it('writes the end and the faces of every piece into the README', () => {
    const readme = printPackReadme(splitComponent(nose3in(), {}, H2D)!, 'Nose Cone', H2D, 'Bambu H2D');
    expect(readme).toContain('piece 1: AFT end down, standing on its spigot');
    expect(readme).toContain('piece 2: FORE end down');
    expect(readme).toMatch(/piece 1: a ring around the outside, 2\.15 mm \(0\.0846 in\) wide, [\d.]+ mm \([\d.]+ in\) above the bed/);
    expect(readme).toContain('Piece 2 prints without supports.');
    expect(readme).toMatch(/ring around a spigot is the stop that\s+sets the assembled length: clean it flat afterwards, or the joint does not close/);
    const tubes = printPackReadme(splitComponent(tube(0.5), {}, H2D)!, 'Tube', H2D, 'Bambu H2D');
    expect(tubes).toContain('piece 1: FORE end down, spigot up');
    expect(tubes).toContain('no piece needs supports');
    expect(tubes).not.toContain('NEED SUPPORTS');
    expect(tubes).not.toContain('ring around a spigot');
    for (const text of [readme, tubes]) expect(text).toContain('Look at the slicer\'s preview before you print.');
  });
});

describe('the zip', () => {
  const split = splitComponent(nose3in(), {}, H2D)!;
  // buildPrintPack is async: it pulls stlExport (and with it three.js) on
  // demand so the design screen does not carry the 3D library.
  let pack: Awaited<ReturnType<typeof buildPrintPack>>;
  let entries: Record<string, Uint8Array>;
  beforeAll(async () => {
    pack = await buildPrintPack(split, 'Nose Cone', H2D, 'Bambu H2D');
    entries = unzipSync(pack.bytes);
  });

  it('is named for the split and holds one STL per segment plus the README', () => {
    expect(pack.filename).toBe('Nose_Cone-print-2-pieces.zip');
    expect(Object.keys(entries).sort()).toEqual([
      'Nose_Cone-print-1of2.stl',
      'Nose_Cone-print-2of2.stl',
      'README.txt',
    ]);
  });

  it('names a part written in another script "part", not "_" and not the design\'s "rocket"', async () => {
    // safeName carries the fallback itself since the 2026-09-22 audit; the zip
    // stem keeps its own, because these are the part's files, not the design's.
    const p = await buildPrintPack(split, 'Носовой обтекатель', H2D, 'Bambu H2D');
    expect(p.filename).toBe('part-print-2-pieces.zip');
    expect(Object.keys(unzipSync(p.bytes)).sort())
      .toEqual(['README.txt', 'part-print-1of2.stl', 'part-print-2of2.stl']);
  });

  it('writes real binary STLs (header, triangle count, not an ASCII "solid")', () => {
    for (const name of ['Nose_Cone-print-1of2.stl', 'Nose_Cone-print-2of2.stl']) {
      const bytes = entries[name]!;
      expect(strFromU8(bytes.slice(0, 5))).not.toBe('solid');
      const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
      expect(count).toBeGreaterThan(0);
      expect(bytes.length).toBe(84 + 50 * count);
    }
  });

  it('the README carries the same-material warning, in full', () => {
    const readme = strFromU8(entries['README.txt']!);
    // This paragraph is the one a reviewer must not trim: shrinkage is a
    // multiple of the clearance and only cancels when both halves shrink alike.
    expect(readme).toContain('SAME MATERIAL on the SAME PRINTER');
    expect(readme).toContain('PLA by roughly 0.3%');
    expect(readme).toContain('ASA and ABS by 0.6-0.8%');
    expect(readme).toMatch(/BOTH halves shrink by the\s+same amount/);
  });

  it('the README says which way up, how to glue, and to dry-fit and test first', () => {
    const readme = strFromU8(entries['README.txt']!);
    expect(readme).toContain('STANDING UP, never on its side');
    expect(readme).toContain('NEED SUPPORTS');
    expect(readme).toContain('Joint clearance is 0.15 mm (0.00591 in) per side (0.3 mm [0.0118 in] on the diameter)');
    expect(readme).toContain('30-minute epoxy');
    expect(readme).toMatch(/thin CA/);
    expect(readme).toContain('0.05 mm');
    expect(readme).toContain('DRY-FIT EVERY JOINT FIRST');
    expect(readme).toContain('20 mm (0.7874 in) test ring');
  });

  it('the README accounts for every millimetre — segments sum to the assembly', () => {
    const readme = printPackReadme(split, 'Nose Cone', H2D, 'Bambu H2D');
    expect(readme).toContain('Assembled length 381 mm (15 in)');
    const lens = [...readme.matchAll(/([\d.]+) mm \([\d.]+ in\) of the finished part/g)].map((m) => Number(m[1]));
    expect(lens).toHaveLength(2);
    expect(lens.reduce((a, b) => a + b, 0)).toBeCloseTo(381.0, 6);
    // ...and the printed height of the fore piece includes its spigot.
    expect(readme).toContain('prints 206.9 mm (8.1459 in) tall');
  });

  it('quotes the machine it was planned for', () => {
    const readme = printPackReadme(split, 'Nose Cone', H2D, 'Bambu H2D');
    expect(readme).toContain('Bambu H2D: 350 mm (13.7795 in) × 320 mm (12.5984 in) × 325 mm (12.7953 in) build volume');
    // The margin comes off X and Y at both edges and off Z once, at the top
    // (splitSolid.usableBox). This line used to pin "at each end of every
    // axis", which the split it describes does not do (audit 2026-09-22).
    expect(readme).toContain('8 mm (0.315 in) kept clear at both edges of X and Y, and at the top of Z.');
    expect(readme).not.toContain('every axis');
  });

  it('a tuned clearance travels into the README', () => {
    const tight: PrinterVolume = { ...H2D, clearance: 0.00005 };
    const s = splitComponent(nose3in(), {}, tight)!;
    expect(printPackReadme(s, 'Nose Cone', tight, 'Bambu H2D'))
      .toContain('Joint clearance is 0.05 mm (0.00197 in) per side');
  });
});

/**
 * The two disclosure defects an adversarial harness found: the export told the
 * truth about the geometry and not about what it costs, and it quoted one
 * hardcoded diameter as if it were the user's own.
 */
describe('the joints have a price, and it is stated (D6)', () => {
  // The fuzz worst case: Ø158.6 mm, 896 mm long, 0.7 mm wall, on a 124 mm-Z
  // machine. Usable Z is 124 - 8 = 116, and Ø158.6 puts the spigot on its
  // 30 mm cap, so each segment spans 86 mm: 896/86 = 10.4 -> 11 pieces and
  // 10 spigots, each a 30 mm second tube inside the bore. (12 and 11 was the
  // doubled-Z-margin answer, from 108 mm of usable Z.)
  const thin = node('bodytube', { outerRadius: 0.0793, thickness: 0.0007, length: 0.896 });
  const small: PrinterVolume = { x: 0.180, y: 0.180, z: 0.124, margin: 0.008, maxSegments: 12 };

  it('says so in the note when the joints are more than a tenth of the part', () => {
    const o = printOffer(thin, {}, small, 'the printer');
    expect(o.kind).toBe('split');
    expect(o.split!.plan.segments).toBe(Math.ceil(0.896 / (UZ(small) - 0.030)));
    expect(o.split!.plan.segments).toBe(11);
    expect(o.note).toContain('Exports as 11 segments');
    const pct = Number(/The 10 joints add about (\d+)% to the filament and print time\./.exec(o.note!)?.[1]);
    // Analytically, in mm: ts = min(wall, SPIGOT_WALL) = 0.7, bore radius
    // 79.3 - 0.7 = 78.6, S = bore - clearance = 78.45. Each spigot is
    // pi*(78.45^2 - 77.75^2)*30 = 10305 mm^3 and the tube itself is
    // pi*(79.3^2 - 78.6^2)*896 = 311132 mm^3, so 10 of them are 33.1%; the
    // bosses the lead-in ramps thicken add the rest.
    expect(pct).toBeGreaterThan(30);
    expect(pct).toBeLessThan(40);
  });

  it('and in the README, next to the length accounting it qualifies', () => {
    const s = splitComponent(thin, {}, small)!;
    const readme = printPackReadme(s, 'Airframe', small, 'the printer');
    expect(readme).toMatch(/The 10 spigots and their bosses are extra material/);
    // 33.1% of spigot plus the bosses rounds to 34 — still a 3x figure, and
    // the note above is the assertion that pins the range it came from.
    expect(readme).toMatch(/budget about 3\d% more/);
    // The length accounting is still exact — this is material, not millimetres.
    expect(readme).toContain('Assembled length 896 mm (35.2756 in)');
  });

  it('stays quiet for a normal part — the 3" nose note is unchanged', () => {
    const o = printOffer(nose3in(), {}, H2D, 'Bambu H2D');
    // 381 - 317 mm of usable Z = 64 over; see the amber-line test above.
    expect(o.note).toBe(
      '381 mm (15 in) — 64 mm (2.52 in) too long for your Bambu H2D. '
      + 'Exports as 2 segments with a 16.407 mm (0.646 in) glued spigot.',
    );
    const s = splitComponent(nose3in(), {}, H2D)!;
    expect(printPackReadme(s, 'Nose Cone', H2D, 'Bambu H2D')).not.toContain('extra material');
  });

  it('the spigot wall never exceeds the part\'s own', () => {
    // The cap is in splitSolid.ts (ts = min(wallAtCut, SPIGOT_WALL)); this
    // pins the consequence, which is that a 0.7 mm wall gets a 0.7 mm spigot.
    const s = splitComponent(thin, {}, small)!;
    const c = Math.min(...s.loops[0]!.map(([x]) => x)) + s.plan.cuts[0]!;
    const past = s.loops[0]!.filter(([x]) => x > c + 1e-9).map(([, r]) => r);
    expect(Math.max(...past) - Math.min(...past.filter((r) => r > 0))).toBeCloseTo(0.0007, 9);
  });
});

describe('the shrinkage sum is this part\'s bore, not a hardcoded 72 mm (D7)', () => {
  it('a 3" nose quotes the bore its own joint was cut into', () => {
    const s = splitComponent(nose3in(), {}, H2D)!;
    const readme = printPackReadme(s, 'Nose Cone', H2D, 'Bambu H2D');
    // Cut at 190.5 mm on the ogive: outer 32.81 mm radius, 2 mm wall, so a
    // 61.6 mm bore — not the 72 mm of the airframe it came off.
    expect(readme).toContain("On this\n  part's 61.6 mm (2.4262 in) joint bore, 0.7% is 0.431 mm (0.017 in)");
    expect(readme).not.toContain('72 mm bore');
    // ...and the multiple is like for like: 0.7% of 61.6 is 0.43 mm off the
    // DIAMETER, so it is measured against the DIAMETRAL clearance,
    // 2 x 0.15 = 0.30 mm. 0.43/0.30 = 1.4x. Dividing a diametral shrink by the
    // per-side figure, as this used to, doubled every multiple on the page.
    expect(0.007 * 61.6 / (2 * 0.15)).toBeCloseTo(1.4, 1);
    expect(readme).toMatch(/0\.431 mm \(0\.017 in\) off the DIAMETER — 1\.4x the\s+0\.3 mm \(0\.0118 in\) diametral joint clearance/);
  });

  it('a small coupler is not told it faces five times its clearance', () => {
    // A BT-50-ish coupler: 21 mm bore, where 0.7% is 0.15 mm off the diameter
    // — HALF the 0.30 mm diametral clearance, not five times it and not the
    // 1.0x the per-side comparison used to report. The old sentence overstated
    // the risk by six on a part this size.
    const coupler = node('tubecoupler', { thickness: 0.0015, length: 0.6 });
    const s = splitComponent(coupler, { parentInnerRadius: 0.012 }, H2D)!;
    const readme = printPackReadme(s, 'Coupler', H2D, 'Bambu H2D');
    expect(readme).toContain('21 mm (0.8268 in) joint bore');
    expect(0.007 * 21.0 / (2 * 0.15)).toBeCloseTo(0.5, 1);
    expect(readme).toMatch(/0\.7% is 0\.147 mm \(0\.00579 in\) off the DIAMETER — 0\.5x the\s+0\.3 mm \(0\.0118 in\) diametral joint clearance/);
  });

  it('the multiple is recomputed from the clearance the user actually set', () => {
    const tight: PrinterVolume = { ...H2D, clearance: 0.00005 };
    const s = splitComponent(nose3in(), {}, tight)!;
    // Same 61.6 mm bore and the same 0.43 mm of shrink, against a third of the
    // clearance — 2 x 0.05 = 0.10 mm on the diameter — so three times the
    // 1.4x above: 0.43/0.10 = 4.3x.
    expect(0.007 * 61.6 / (2 * 0.05)).toBeCloseTo(4.3, 1);
    expect(printPackReadme(s, 'Nose Cone', tight, 'Bambu H2D'))
      .toMatch(/0\.431 mm \(0\.017 in\) off the DIAMETER — 4\.3x the\s+0\.1 mm \(0\.00394 in\) diametral joint clearance/);
  });
});

describe('Dec26 S4b-3 a shoulder without a wall of its own', () => {
  const cone = (wall?: number) => node('nosecone', { shape: 'ogive', length: 0.1, aftRadius: 0.025, thickness: 0.002,
    shoulderRadius: 0.023, shoulderLength: 0.03, shoulderThickness: wall });
  const said = "A shoulder has no wall of its own, so the STL uses the part's wall, 2 mm (0.0787 in). The simulation counts no mass for that shoulder.";
  it('is announced beside the button, with or without a printer', () => {
    for (const printer of [null, H2D]) {
      expect(printOffer(cone(), {}, printer).note).toContain(said);
      expect(printOffer(cone(0.002), {}, printer).note ?? '').not.toContain('no wall of its own');
      expect(printOffer(cone(0), {}, printer)).toMatchObject({ tone: 'warn', note: expect.stringContaining('leaves out any shoulder') });
    }
    expect(printOffer(cone(), {}, null).tone).toBe('info');
    const weighed = printOffer({ ...cone(), overrideMass: 0.05 }, {}, null).note;
    expect(weighed).toContain('no wall of its own');
    expect(weighed).not.toContain('counts no mass');
  });
  it('is announced in the README of a split part', () => {
    const offer = printOffer(cone(), {}, { x: 0.2, y: 0.2, z: 0.07, margin: 0 });
    expect(offer.kind).toBe('split');
    expect(printPackReadme(offer.split!, 'Nose', { x: 0.2, y: 0.2, z: 0.07, margin: 0 }, 'printer').replace(/\s+/g, ' ')).toContain(said);
  });
});
