import { INITIAL_UNITS, noticeComparison, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { strToU8, zipSync } from 'fflate';
import type { ComponentNode } from '@online-openrocket/engine';
import {
  componentLoop, hasPrintableRevolvedVolume, NO_PRINTABLE_VOLUME_NOTE, revolveProfile,
  unusableStatedRingBore, UNUSABLE_RING_BORE_NOTE, type SolidContext,
} from '../tree/solidMesh.js';
import {
  DEFAULT_CLEARANCE, DEFAULT_MARGIN, printAngle, revolvedVolume, splitComponent,
  type ComponentSplit, type PrinterVolume,
} from '../tree/splitSolid.js';
import { safeName } from './fileName.js';

/**
 * The 3D-print export offer: what the 🖨 button says, what it hands you, and
 * the one line under it that explains why.
 *
 * SPLITTING IS OFFERED, NEVER SILENT. Cutting a part in two is a design
 * decision with a structural consequence — a glued joint where there was
 * none — so it has to be visible before the click (button text), after the
 * click (file names) and in the box (README). A user who has not configured a
 * printer gets the exact bytes and the exact filename this app produced
 * before splitting existed; that compatibility guarantee is why every "no
 * printer" path below returns the untouched single-STL offer.
 *
 * Units stay SI (metres) all the way to services/stlExport.ts, which owns the
 * x1000. The millimetres in these strings are display formatting only.
 */

/** Unchanged caption — the compatibility guarantee is that this string wins by default. */
export const SINGLE_BUTTON = '🖨 STL for printing (mm)';

export type PrintTone = 'none' | 'info' | 'warn';

export interface PrintOffer {
  /** 'single' = today's one STL; 'split' = a zip of segments; 'refuse' = won't assemble */
  kind: 'single' | 'split' | 'refuse';
  /** button caption */
  button: string;
  /** one line under the button, or null to show nothing at all */
  note: string | null;
  tone: PrintTone;
  /** the segments to write; only set when kind === 'split' */
  split: ComponentSplit | null;
}

/**
 * Above this, a part is worth mentioning to someone who has not set a printer
 * (m). It is the smallest machine in prefs/printers.ts — an A1 mini's 180 mm
 * Z less its top margin — so the hint appears exactly when "it fits anything"
 * stops being true.
 */
const HINT_LENGTH = 0.180 - DEFAULT_MARGIN;

/**
 * Component types whose CHILDREN carry a rotational feature. A plain round
 * spigot has no clocking: the segments can be glued at any relative angle, so
 * a rail button on one side and a launch lug on the other are no longer
 * guaranteed to line up. We warn rather than refuse, deliberately — the
 * button and the lug are separate components and are NOT part of this mesh
 * (they are printed or bought separately and fitted after assembly), so the
 * exported segments are correct; what the builder loses is the reference line,
 * and a line drawn down the tube before cutting solves it in ten seconds.
 * Refusing here would block a perfectly good body-tube export.
 */
const CLOCKED_CHILDREN = new Set(['railbutton', 'launchlug']);

/**
 * The tallest spigot the user will actually see (m), measured off the cut
 * pieces rather than taken from the plan. The plan RESERVES the biggest spigot
 * any cut on the part could need (spigotLengthFor is monotone in diameter, so
 * planning with the max keeps the plan a fixed point); the joint that gets
 * built is sized to the LOCAL diameter and is usually shorter — 16 mm rather
 * than 19 on a 4:1 ogive, because the cut lands where the cone has narrowed.
 * Quoting the reserved figure in the UI would describe a part nobody gets.
 */
function longestSpigot(split: ComponentSplit): number {
  const first = split.loops[0];
  if (!first) return 0;
  // Cut planes are offsets from the fore end; loop x has its own origin.
  const x0 = Math.min(...first.map(([x]) => x));
  let out = 0;
  for (let i = 0; i + 1 < split.loops.length; i++) {
    // Piece i ends at cut i; whatever it carries past that plane is spigot.
    const hi = Math.max(...split.loops[i]!.map(([x]) => x));
    out = Math.max(out, hi - (x0 + split.plan.cuts[i]!));
  }
  return Math.max(out, 0);
}

/**
 * The mating bore the joints are cut into (m, DIAMETER), largest of them.
 *
 * Every spigot is an offset of the real bore — its OD is (bore - clearance) —
 * so the widest thing the fore piece carries past a cut plane, plus the
 * clearance back on, IS the socket it has to enter. The solid stub-and-socket
 * joint measures the same way: there the "bore" is the socket the stub keys
 * into. Returns 0 if there is nothing to measure.
 */
function matingBore(split: ComponentSplit, clearance: number): number {
  const first = split.loops[0];
  if (!first) return 0;
  const x0 = Math.min(...first.map(([x]) => x));
  let widest = 0;
  for (let i = 0; i + 1 < split.loops.length; i++) {
    const c = x0 + split.plan.cuts[i]!;
    for (const [x, r] of split.loops[i]!) if (x > c + 1e-9 && r > widest) widest = r;
  }
  return widest > 0 ? 2 * (widest + clearance) : 0;
}

/**
 * How much material the JOINTS added, as a fraction of the part itself.
 *
 * A spigot is a second tube living inside the bore for 30 mm of every segment,
 * plus the boss the lead-in ramp thickens the wall into. On a normal part that
 * is a few per cent and not worth a sentence; on a thin wall cut into many
 * pieces it is not: a 158.6 mm x 896 mm tube with a 0.7 mm wall, planned as 12
 * pieces on a 124 mm-Z machine, spends 37% MORE filament and print time on its
 * 11 joints than the whole tube costs — and the UI used to say only "Exports
 * as 12 segments with a 30 mm glued spigot".
 *
 * The spigot wall is already capped at the part's own (see SPIGOT_WALL and the
 * `ts` clamp in splitSolid.ts), so this is what remains after that cap.
 */
function jointOverhead(split: ComponentSplit): number {
  if (!(split.wholeVolume > 0) || split.loops.length < 2) return 0;
  let sum = 0;
  for (const loop of split.loops) sum += revolvedVolume(loop);
  return (sum - split.wholeVolume) / split.wholeVolume;
}

/** A wall that sticks out less than this past the 45° line prints without help: about one nozzle line. */
const MIN_OVERHANG = 0.0005;
/** A flat step hangs over its whole width at once, so it needs help sooner: the land of a single-line wall is 0.45 mm. */
const MIN_STEP = 0.0003;
/** A flat ceiling narrower than this across is bridged like the top of any small hole. */
const MIN_CEILING = 0.005;
/** A ceiling that closes at a slope, as inside a nose tip, narrows a line at a time: up to this across it holds itself. */
const MIN_CLOSING = 0.020;
/** An end is fit to stand on when its base is at least this share of the other end's: a narrow neck is not. */
const FOOT_SHARE = 0.4;
/** Below a limit, but not by the rounding of a subtraction: 10.3 - 10 mm is a hair under 0.3. */
const under = (value: number, limit: number): boolean => value < limit - 1e-9;

/** The end of a piece that stands on the bed. Fore is the end toward the tip of the rocket. */
export type BedEnd = 'fore' | 'aft';

/** One face of a standing piece with nothing under it (metres). */
export interface SupportFace {
  /** a ring around the outside, a ledge inside the bore, or a flat ceiling that closes over the axis */
  kind: 'ring' | 'ledge' | 'ceiling';
  /** true for a wall that leans past 45°, false for a flat step */
  sloped: boolean;
  /** how far a ring, a ledge or a wall hangs out; the diameter of a ceiling */
  width: number;
  /** its outer edge (radius) */
  outer: number;
  /** its lowest point above the bed */
  height: number;
  /** plan area, m^2: what one way up is weighed against the other with */
  area: number;
}

/** A closed profile as edges in anticlockwise order, turned so that the end on the bed is at the largest x. */
function standingEdges(loop: ReadonlyArray<[number, number]>, down: BedEnd): { bed: number; edges: Array<[number, number, number, number]> } {
  const points = loop.map(([x, r]): [number, number] => [down === 'aft' ? x : -x, r]);
  const area = points.reduce((sum, [x, r], i) => { const [qx, qr] = points[(i + 1) % points.length]!; return sum + x * qr - qx * r; }, 0);
  if (area < 0) points.reverse();
  return {
    bed: Math.max(...points.map(([x]) => x)),
    edges: points.map(([x, r], i): [number, number, number, number] => { const [qx, qr] = points[(i + 1) % points.length]!; return [x, r, qx, qr]; })
      .filter(([x, r, qx, qr]) => Math.hypot(qx - x, qr - r) > 1e-9),
  };
}

/**
 * The faces of one revolved piece that need supports when `down` is its end on the bed: the flat steps and the walls
 * past 45° that look at the bed, do not lie on it, and stick out past the 45° line by more than a nozzle line. Measured
 * from the piece that is exported, because the README used to promise "NO supports" for all of them (Dec21:S7c-b3).
 * A flat step and the steep wall it runs into are two faces: they start at different heights and are cleaned up differently.
 *
 * Going outward, a wall outside the piece climbs away from the bed and one inside the bore comes down to it: that tells
 * the two apart also where they touch the axis or the bed. Everything that hangs on an inside face closing over the axis
 * is ceiling.
 */
export function facesNeedingSupport(loop: ReadonlyArray<[number, number]>, down: BedEnd): SupportFace[] {
  const { bed, edges } = standingEdges(loop, down);
  const n = edges.length;
  // The outward normal of an anticlockwise edge (dx, dr) is (dr, -dx); down is +x.
  const kinds = edges.map(([x, r, qx, qr]): 'flat' | 'sloped' | '' => (qr - r <= Math.abs(qx - x) + 1e-9
    || (bed - x < 1e-9 && bed - qx < 1e-9) ? '' : Math.abs(qx - x) < 1e-9 ? 'flat' : 'sloped'));
  const out: SupportFace[] = [];
  for (let i = 0; i < n; i++) {
    if (!kinds[i] || kinds[(i + n - 1) % n]) continue;
    let closes: boolean | undefined;
    // One hanging stretch, taken a flat or a sloped part at a time.
    for (let at = 0; at < n && kinds[(i + at) % n];) {
      const kind = kinds[(i + at) % n], run: Array<[number, number, number, number]> = [];
      while (run.length < n && kinds[(i + at) % n] === kind) run.push(edges[(i + at++) % n]!);
      const after = edges[(i + at) % n]!, sloped = kind === 'sloped';
      const [startX, inner] = run[0]!, [lastX, lastR, endX, outer] = run[run.length - 1]!;
      // A flat step climbs nowhere: a ring's outer corner turns outward, a ledge's turns into the wall below it.
      const outside = sloped ? startX > endX : (endX - lastX) * (after[3] - after[1]) - (outer - lastR) * (after[2] - after[0]) > 0;
      // An inside face that leaves no more than a small hole at the axis has closed.
      closes ??= !outside && under(2 * inner, MIN_CEILING);
      const past = run.reduce((sum, [x, r, qx, qr]) => sum + (qr - r) - Math.abs(qx - x), 0);
      if (under(past, sloped ? MIN_OVERHANG : MIN_STEP) || (closes && under(2 * outer, sloped ? MIN_CLOSING : MIN_CEILING))) continue;
      out.push({
        kind: closes ? 'ceiling' : outside ? 'ring' : 'ledge',
        sloped,
        width: closes ? 2 * outer : outer - inner,
        outer,
        height: bed - Math.max(...run.flatMap(([x, , qx]) => [x, qx])),
        area: Math.PI * (outer * outer - inner * inner),
      });
    }
  }
  return out;
}

/** How wide the flat is that a piece stands on (its outer radius, metres); 0 where it comes to a point. */
function footRadius(loop: ReadonlyArray<[number, number]>, down: BedEnd): number {
  const { bed, edges } = standingEdges(loop, down);
  return Math.max(0, ...edges.filter(([x, , qx]) => bed - x < 1e-9 && bed - qx < 1e-9).map(([, r, , qr]) => Math.max(r, qr)));
}

/**
 * The end a piece should stand on, and the faces that still need supports there: of the ends wide enough to stand on,
 * the one with the least to support, then the wider foot, then aft. A tube's pieces stand on their fore end, spigot up,
 * and need none; a nose cone's tip piece has to stand on its spigot. The STL is not turned: it is written lying along the
 * rocket's axis, as it always was.
 *
 * An end's base is its flat on the bed or, wider, a flat ring around it: supports carry that one. A filled part's spigot
 * is a thin stub, and measured by the stub alone a 187 mm piece was stood on the 10 mm neck at its other end. Only a FLAT
 * ring counts, and only around a foot: the wall of a blunt nose leans out from the bed like a ring, but it stands on a point.
 */
export function standingEnd(loop: ReadonlyArray<[number, number]>): { down: BedEnd; faces: SupportFace[] } {
  const ways = (['aft', 'fore'] as const).map((down) => {
    const faces = facesNeedingSupport(loop, down), foot = footRadius(loop, down);
    return { down, faces, foot, base: foot > 0 ? Math.max(foot, ...faces.filter((f) => f.kind === 'ring' && !f.sloped).map((f) => f.outer)) : 0,
      area: faces.reduce((sum, f) => sum + f.area, 0) };
  });
  const widest = Math.max(...ways.map((w) => w.base));
  const [best] = ways.filter((w) => w.base >= FOOT_SHARE * widest).sort((a, b) => (Math.abs(a.area - b.area) > 1e-9 ? a.area - b.area
    : Math.abs(a.foot - b.foot) > 1e-6 ? b.foot - a.foot : 0));
  return { down: best!.down, faces: best!.faces };
}

/** Above this the joints are worth a sentence of their own. */
const OVERHEAD_WORTH_SAYING = 0.10;

/** Axial extent of a closed (x, r) loop, metres. */
function span(loop: ReadonlyArray<[number, number]>): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const [x] of loop) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return hi > lo ? hi - lo : 0;
}

/**
 * Usable Z, metres. It mirrors usableBox() in tree/splitSolid.ts, where the
 * margin comes off Z ONCE — the part sits on the bed at z = 0, so only the top
 * needs keeping clear (X and Y lose it twice, being inset from both edges).
 * The plan does not expose the number and this message is the only place that
 * needs it; if that convention ever changes, this line changes with it —
 * printPack.test.ts pins the two together.
 */
function usableZ(printer: PrinterVolume): number {
  return printer.z - (printer.margin ?? DEFAULT_MARGIN);
}

function clockingNote(node: ComponentNode): string {
  const kids = (node.children ?? []).filter((c) => CLOCKED_CHILDREN.has(c.type));
  if (kids.length === 0) return '';
  return ' This part carries a rail button or launch lug: a round joint holds no clocking, '
    + 'so draw an alignment line down the outside before you glue.';
}

/**
 * A zip-member stem for a part name.
 *
 * `safeName` is imported rather than re-declared — this module carried a
 * byte-identical copy until 2026-09-08, and `fileName.ts` is the one that
 * documents WHY a fallback is needed: `\w` is ASCII-only, so a name written
 * entirely in Cyrillic, Greek, Japanese or Arabic collapses to underscores,
 * and these stems name ZIP MEMBERS — every part in a pack built from such a
 * design would have collided on `_`. `safeName` applies the fallback itself
 * since the 2026-09-22 audit; a part's is `part`, not the design's `rocket`.
 */
function safeZipStem(name: string): string {
  return safeName(name, 'part');
}

/**
 * Decide what the print button offers for this component.
 *
 * `printer` is null when the user has not configured one — then this returns
 * the untouched single-STL offer, with at most an advisory line for a part
 * that is too long to assume it fits anything.
 *
 * A part whose diameter had to be ASSUMED (componentLoop's `sizeAssumed`)
 * says so before anything else, printer or not. The STL's own label carries
 * "(assumed size)", but a label inside a file is not something anyone reads
 * before printing — this line under the button is (audit 2026-09-22: a
 * bulkhead in a coupler exported as a 24.0 mm disc with nothing on screen to
 * say the size was guessed). The DXF button sits beside it and cuts the same
 * placeholder, so the line names both.
 *
 * A centering ring's HOLE that had to be assumed (`boreAssumed`) is said the
 * same way, for the same reason, with the DXF's own two reasons (audit
 * 2026-09-30 review: an automatic ring aft of its motor tube printed a
 * half-OD hole labelled "(assumed bore)" only inside the file).
 */
export function printOffer(
  node: ComponentNode, ctx: SolidContext,
  printer: PrinterVolume | null, printerLabel = 'printer', units: UnitSelection = INITIAL_UNITS,
): PrintOffer {
  const dim = (si: number) => noticeQuantity('length', si, units);
  if (unusableStatedRingBore(node, ctx)) return {
    kind: 'refuse', button: SINGLE_BUTTON, note: UNUSABLE_RING_BORE_NOTE, tone: 'warn', split: null,
  };

  // Fins are plates (a flat prism or a shaped section), not revolves —
  // componentLoop() returns null and the splitter has nothing to say about
  // them. Nothing changes for those.
  const base = componentLoop(node, ctx);
  const shoulderNote = base?.zeroWallShouldersOmitted
    ? 'The STL leaves out any shoulder and end cap with no usable shoulder wall. Set the shoulder thickness to include them.'
    : null;
  const withShoulderNote = (note: string | null) => note && shoulderNote ? `${note} ${shoulderNote}` : (note ?? shoulderNote);
  const single = (note: string | null, tone: PrintTone): PrintOffer =>
    ({ kind: 'single', button: SINGLE_BUTTON, note: withShoulderNote(note), tone: shoulderNote ? 'warn' : tone, split: null });
  if (!base) return single(null, 'none');
  if (!hasPrintableRevolvedVolume(base.loop)) return {
    kind: 'refuse', button: SINGLE_BUTTON, note: NO_PRINTABLE_VOLUME_NOTE, tone: 'warn', split: null,
  };
  const od = 2 * Math.max(0, ...base.loop.map(([, r]) => r));
  if (base.sizeAssumed) {
    if (node.type === 'transition') {
      return single('Transition diameter assumed: the app could not resolve an automatic end radius. '
        + 'Measure both end diameters before you print it.', 'warn');
    }
    return single(
      `Diameter assumed: ${dim(od)} is a placeholder — the app could not find the tube `
        + 'this part sits in. Measure the bore before you print or cut it.'
        + (base.boreAssumed ? ' The hole through it is a placeholder too.' : ''),
      'warn',
    );
  }
  if (base.boreAssumed) {
    const hole = 2 * Math.min(...base.loop.map(([, r]) => r));
    const mount = ctx.mountOuterRadius;
    const [mountSize, ringSize] = noticeComparison('length', (mount ?? 0) * 2, od, units);
    const why = mount === undefined
      ? 'no motor mount passes through this ring'
      : mount <= 1e-9 ? 'the motor mount has no usable diameter'
        : Math.abs(mount - od / 2) <= 1e-9 ? `motor mount equals this ring's ${ringSize} OD and does not fit`
          : mountSize === ringSize || mountSize.startsWith('just ') ? `motor mount is just over this ring's ${ringSize} OD and does not fit`
            : `motor mount ⌀ ${mountSize} does not fit this ring's ${ringSize} OD`;
    return single(
      `Bore assumed: ${dim(hole)} is a placeholder — ${why}. `
        + 'Measure what goes through it before you print or cut it.',
      'warn',
    );
  }
  const total = span(base.loop);

  if (!printer) {
    if (total <= HINT_LENGTH) return single(null, 'none');
    return single(
      `${dim(total)} long — set your printer in Preferences to check it fits.`, 'info',
    );
  }

  const split = splitComponent(node, ctx, printer, units);
  if (!split) return single(null, 'none');
  const { plan } = split;

  if (plan.fits) {
    const how = plan.leanDeg !== undefined ? `leaned ${printAngle(plan.leanDeg, units)} off vertical`
      + (plan.bedRotationDeg ? `, with the footprint rotated ${printAngle(plan.bedRotationDeg, units)} on the bed` : '') : 'upright';
    return single(`${dim(total)} — fits your ${printerLabel} ${how}.`, 'info');
  }

  if (plan.segments < 2 || split.loops.length < 2) {
    // Either the machine cannot hold the part at all, or the cut would land
    // somewhere a spigot cannot go (a shoulder, a solid rod too thin to key).
    // The whole-part STL is still worth having — a club printer or a friend's
    // machine may be bigger — so the button keeps working; what it must not do
    // is quietly hand over segments that will not assemble.
    return {
      kind: 'refuse',
      button: SINGLE_BUTTON,
      note: withShoulderNote(`${dim(total)} — does not fit your ${printerLabel}, and cannot be split: `
        + `${plan.reason} The button exports the whole part.`),
      tone: 'warn',
      split: null,
    };
  }

  const n = plan.segments;
  const over = total - usableZ(printer);
  const spigot = dim(longestSpigot(split));
  const lead = over > 0
    ? `${dim(total)} — ${dim(over)} too long for your ${printerLabel}.`
    : `${dim(total)} — too big for your ${printerLabel} in one piece.`;
  const overhead = jointOverhead(split);
  // Filament and hours are the two things a builder plans around, so a third
  // more of both is not a detail to leave in the geometry.
  const cost = overhead > OVERHEAD_WORTH_SAYING
    ? ` The ${n - 1} joints add about ${Math.round(overhead * 100)}% to the filament and print time.`
    : '';
  const joints = n === 2 ? ` with a ${spigot} glued spigot.` : `. The longest glued spigot is ${spigot}.`;
  return {
    kind: 'split',
    button: `🖨 STL for printing — ${n} pieces`,
    note: withShoulderNote(`${lead} Exports as ${n} segments${joints}${cost}${clockingNote(node)}`),
    tone: 'warn',
    split,
  };
}

/**
 * Assembled length of the whole part (m), recovered from the segments. The
 * fore piece starts at the part's fore end and the aft piece ends at its aft
 * end; every spigot protrudes INWARD from a cut plane, so the union of the
 * segment extents is exactly the original part and no spigot inflates it.
 */
function assembledLength(split: ComponentSplit): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const loop of split.loops) {
    for (const [x] of loop) {
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
  }
  return hi > lo ? hi - lo : 0;
}

/**
 * The README is the half of this export a slicer cannot supply: which way up,
 * which glue, and the shrinkage rule that decides whether the two halves fit
 * each other at all.
 */
export function printPackReadme(
  split: ComponentSplit, partName: string, printer: PrinterVolume, printerLabel = 'printer', units: UnitSelection = INITIAL_UNITS,
): string {
  const n = split.plan.segments;
  const base = safeZipStem(partName);
  const dim = (m: number, digits = 1, parenthesized = false) => noticeQuantity('length', m, units, { digits: units.length === 'mm' ? digits : 4, otherDigits: 4, parenthesized });
  const assembled = assembledLength(split);
  // Cut planes are offsets from the fore end, so these are the segment ends.
  const ends = [0, ...split.plan.cuts, assembled];
  const clearance = printer.clearance ?? DEFAULT_CLEARANCE;
  const overhead = jointOverhead(split);
  const cost = overhead > OVERHEAD_WORTH_SAYING
    ? `\n  The ${n - 1} spigots and their bosses are extra material: budget about `
      + `${Math.round(overhead * 100)}% more\n  filament and print time than the finished part's own volume.\n`
    : '';
  // The bore the joints were actually cut into, not an illustration. Quoting a
  // fixed 72 mm next to a clearance that IS interpolated from the user's own
  // preferences read as equally specific to their part, and overstated the
  // shrinkage risk threefold on anything small: 0.7% of a 24 mm bore is 0.17
  // mm, not 0.5. Falls back to the widest thing in the box if the joints
  // cannot be measured.
  const bore = matingBore(split, clearance)
    || 2 * Math.max(0, ...split.loops.flatMap((l) => l.map(([, r]) => r)));
  const shrink = 0.007 * bore;
  // Same basis as the clearance quoted beside it (per side), so the ratio is
  // the one the GLUING section's numbers can be checked against.
  // Like for like: `shrink` is a change in DIAMETER, so it must be compared
  // against the diametral clearance (2x the per-side figure), not the per-side
  // one. Comparing the two directly overstated the ratio by exactly 2x.
  const times = clearance > 0 ? (shrink / (2 * clearance)).toFixed(1) : '—';

  const files = split.loops.map((loop, i) => {
    const segLen = ends[i + 1]! - ends[i]!;
    const where = i === 0 ? 'the fore end, toward the tip of the rocket'
      : i === n - 1 ? 'the aft end, toward the motor'
      : 'a middle section';
    // Only the pieces that GROW a spigot print taller than their own length —
    // the aft piece carries the socket, which is a hole, not height.
    const why = i < n - 1 ? ' (the segment plus its spigot)' : '';
    return `  ${base}-print-${i + 1}of${n}.stl\n`
      + `      piece ${i + 1} of ${n} — ${where}.\n`
      + `      ${dim(segLen)} of the finished part; prints ${dim(span(loop))} tall${why}.`;
  }).join('\n');

  const standing = split.loops.map(standingEnd);
  const bedEnds = standing.map(({ down }, i) => `    piece ${i + 1}: ${down === 'fore'
    ? `FORE end down${i < n - 1 ? ', spigot up' : ''}` : `AFT end down${i < n - 1 ? ', standing on its spigot' : ''}`}`).join('\n');
  const steep = noticeQuantity('angle', Math.PI / 4, units);
  const face = (f: SupportFace): string => {
    if (f.kind === 'ceiling') return `a ${f.sloped ? `ceiling inside it that closes at more than ${steep}` : 'flat ceiling inside it'}, ${dim(f.width)} across`;
    if (f.sloped) return `the ${f.kind === 'ring' ? 'outside wall where it leans out' : 'inside wall where it leans in'} past ${steep}, hanging ${dim(f.width, 2)} over`;
    return `a ${f.kind === 'ring' ? 'ring around the outside' : 'ledge inside it'}, ${dim(f.width, 2)} wide`;
  };
  const list = standing.flatMap(({ faces }, i) => faces.map((f) =>
    `    piece ${i + 1}: ${face(f)}, ${f.height < 1e-6 ? 'from the bed up' : `${dim(f.height)} above the bed`}`));
  const clean = standing.flatMap(({ faces }, i) => (faces.length ? [] : [i + 1]));
  const onSpigot = standing.some(({ down, faces }, i) => i < n - 1 && down === 'aft' && faces.some((f) => f.kind === 'ring' && !f.sloped));
  const supports = list.length === 0 ? '  Standing like that, no piece needs supports.' : `  Standing like that, these faces have nothing under them and NEED SUPPORTS:
${list.join('\n')}
  Turn supports on for these faces. Without them the face sags.${onSpigot ? ` The ring around a spigot is the stop that
  sets the assembled length: clean it flat afterwards, or the joint does not close.` : ''}${clean.length === 0 ? '' : `
  ${clean.length === 1 ? 'Piece' : 'Pieces'} ${clean.join(', ')} ${clean.length === 1 ? 'prints' : 'print'} without supports.`}`;

  return `${partName} — printed in ${n} pieces
Made by MMRocket Sim. STL coordinates are millimetres.

WHAT IS IN HERE
${files}

  Assembled length ${dim(assembled)}. The segment lengths above add up to it exactly:
  the spigot is a plug that vanishes inside the joint, and the two flat faces meeting
  are what set the length, so gluing neither adds nor loses millimetres.
${cost}
ORIENTATION
  Print every piece STANDING UP, never on its side. The printed lines then run AROUND the
  wall, which is the way ejection pressure stretches it. Laying a piece on its side fits
  more on the bed and gives you a part that can split along its length, between the layers.

  In the STL files every piece lies on its side. Stand it on the end named here (most
  slicers have a "lay flat" or "place on face" tool for it). Fore is the end toward the tip of the rocket.
${bedEnds}

SUPPORTS
${supports}
  This is worked out from the shape: a wall that leans out by up to ${steep} holds itself.
  Look at the slicer's preview before you print.

MATERIAL — the mistake that ruins the fit
  Print every segment in the SAME MATERIAL on the SAME PRINTER, ideally back to back.
  Filament shrinks as it cools: PLA by roughly 0.3%, ASA and ABS by 0.6-0.8%. On this
  part's ${dim(bore)} joint bore, 0.7% is ${dim(shrink, 2)} off the DIAMETER — ${times}x the
  ${dim(2 * clearance, 2)} diametral joint clearance these parts were cut with.
  The joint survives that only because BOTH halves shrink by the
  same amount and the error cancels. Mix a PLA half with an ASA half, or print one half
  on another machine with a different flow calibration, and the spigot either seizes
  solid or rattles.

GLUING
  Joint clearance is ${dim(clearance, 2)} per side (${dim(2 * clearance, 2, true)} on the diameter).
  Use 30-minute epoxy: it fills that gap, it is what the clearance was chosen for, and
  the working time lets you seat the piece against the flat land and check it is square
  before it grabs. Do NOT use thin CA — at ${dim(clearance, 2)} it wicks, then seizes half
  way in; CA wants about ${dim(0.00005, 2)} and an instant, final push.
  DRY-FIT EVERY JOINT FIRST, with no glue. It should slide to the flat stop with hand
  pressure and no rock. If it is tight, scrape or sand the spigot — never the socket.

BEFORE YOU COMMIT TO THE LONG PRINT
  If you are unsure of the fit, print a ${dim(0.02)} test ring: slice a ${dim(0.02)} slab off each
  side of one joint in your slicer and print just those two. Ten minutes tells you what
  an eight-hour print would have told you tomorrow. Adjust the clearance in
  Preferences → 3D printing and re-export if it is tight or loose.

Printer this was planned for: ${printerLabel}: `
    + `${dim(printer.x)} × ${dim(printer.y)} × ${dim(printer.z)} build volume,\n`
    // usableBox (tree/splitSolid.ts) takes the margin off X and Y at both
    // edges but off Z ONCE, at the top — see usableZ above. This line said "at
    // each end of every axis" until the 2026-09-22 audit, so the README
    // disagreed with the split it was describing.
    + `${dim(printer.margin ?? DEFAULT_MARGIN)} kept clear at both edges of X and Y, and at the top of Z.\n`;
}

export interface PrintPack {
  bytes: Uint8Array;
  /** download name, carrying the piece count so the split is visible on disk */
  filename: string;
}

/**
 * One zip: N segment STLs plus the README. Never called for a part that fits —
 * a one-entry zip would be a worse version of the file the user asked for.
 */
/**
 * ASYNC, and stlExport is imported here rather than at module scope, because
 * stlExport pulls the whole three.js namespace. printOffer() — which this file
 * also exports and PropertyPanel calls on every render — must stay reachable
 * without dragging 205 KB of 3D library into the initial bundle. Only the
 * actual click on "STL for printing" pays for it.
 */
export async function buildPrintPack(
  split: ComponentSplit, partName: string, printer: PrinterVolume, printerLabel = 'printer', units: UnitSelection = INITIAL_UNITS,
): Promise<PrintPack> {
  const { solidToStl } = await import('./stlExport.js');
  const n = split.plan.segments;
  const base = safeZipStem(partName);
  const files: Record<string, Uint8Array> = {};
  split.loops.forEach((loop, i) => {
    const name = `${base}-print-${i + 1}of${n}.stl`;
    files[name] = solidToStl(revolveProfile(loop), `${partName} ${i + 1}/${n}`);
  });
  files['README.txt'] = strToU8(printPackReadme(split, partName, printer, printerLabel, units));
  return { bytes: zipSync(files), filename: `${base}-print-${n}-pieces.zip` };
}

export const ZIP_MIME = 'application/zip';
