import { noteField, noteText } from '../services/noteField.js';
import { INITIAL_UNITS, noticeEqual, noticeComparison, noticeQuantity, type UnitSelection } from '../prefs/units.js';
import { cautionNote, noteFlags } from '../services/importNotes.js';
import { sanitizeDesignProvenance } from '../services/designProvenance.js';
import { sanitizeDocumentExpressions } from '../services/documentExpressions.js';
import { sanitizeDocumentMaterials } from '../services/documentMaterials.js';
import { ORK_PRESET_IMPORT_STATE, presetImportState } from '../services/orkPresetState.js';
import { KERNEL_DEFAULT_FIN_POINTS } from './kernelDefaults.js';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { finCoordinateProblem, finOutlineProblem, finOutlineWorkBudget, kernelFinPoints, MAX_FIN_POINT_M, MAX_FIN_OUTLINE_POINTS, type FinOutlinePoint } from './finOutline.js';
import { TUBE_HOLE_DEFAULTS } from './tubeHoles.js';
import { num, numOpt } from './nodeNum.js';
import { clusterCount } from './cluster.js';
import { isChargeRole, isDeploymentCharge, singleLineAltimeter } from './chargeFields.js';
import { ventLimit } from './canopyVent.js';
import { RAIL_BUTTON_COUPLED_FIELDS, railButtonCoupledBounds, railButtonDimensionEdit } from './numericFieldRules.js';
import {
  applyFieldLimit, canonicalEnum, DISPLAY_NAME, ENUM_LIMITS, FIELDS, fieldLimit, MAX_DIMENSION_M, MAX_EXPANDED_INSTANCES, SEPARATION_EVENT_VALUES, surfaceFinishPresetLabel, surfaceRoughnessLabel, surfaceRoughnessOf,
  type EnumLimit, type FieldDef, type FieldLimit, type LimitKind,
} from './schema.js';

/**
 * THE UNTRUSTED-INPUT BOUNDARY for a design tree (audit 2026-09-22, Step 2).
 *
 * A tree reaches the app three ways — a file (.ork, .rkt, .CDX1), a share link
 * (a .ork in the URL, applied with no prompt on a first visit), and the
 * autosaved session — and all three go through `normalizeTree`, which runs
 * `sanitizeTree` below. Before this, every count and dimension a file carried
 * went onto the node unbounded, and three kinds of damage followed:
 *
 *  - COUNTS with no ceiling: a .rkt FinCount of 70,000 unmounted the whole app;
 *    TubeCount 100,000 held buildPieces for 19.3 s; a ShroudLineCount of
 *    1,000,000 made a 540 kg parachute; a lug instancecount of 20,000 made
 *    2.0 M vertices. The kernel clamps fins to 8 and the bridge line instances
 *    to 64, so the drawings also showed counts the kernel never flew.
 *  - DEGENERATE DIMENSIONS the kernel cannot build: a negative fin height,
 *    wall or density ("InertiaMatrix … negative"), a zero tube-fin length ("NaN
 *    … BigInt"; since 2026-10-11 it builds instead, with no CP), a zero shroud
 *    height ("Unknown format conversion: g").
 *  - ENUM STRINGS the bridge refuses ("Unknown separation event: …").
 *
 * The last two failed the WHOLE build — mass, CP, Launch and every export —
 * and autosave kept the bad value, so it failed on every load. The repair is
 * the smallest one that builds: a value is brought to the nearest limit in
 * the ONE table (`fieldLimit` in schema.ts, which the property panel's commit
 * enforces too) and an unknown enum falls back to desktop's default. Each
 * repair says so in one note, naming the part and the field: the three
 * importers run this pass on what they read and hand its notes to the import
 * banner with their own, so the second run inside `normalizeTree` finds nothing
 * left to do. Session restore collects this pass's notes through `normalizeTree`
 * and shows them in the same load notice. A saved value can come from any
 * write path that missed the limits, including a current build's fit button
 * (open-items, 22–23 September: "A restored session is repaired without a
 * note — and Fit shoulder can still write what it repairs").
 *
 * NOT here, by design: freeform point lists (their own pass in the importers),
 * nesting depth (orkFile), the launch/atmosphere envelope (not tree values —
 * orkFile's readLaunchConditions ranges), and the enum values that live
 * outside the tree — a flight configuration's separation and a motor's
 * ignition — which orkFile repairs with the helpers at the end of this file.
 */

/**
 * A table lookup that cannot land on Object.prototype: `FIELDS` and
 * `DISPLAY_NAME` are plain literals, and a restored session's `type` is
 * whatever string it saved.
 */
const own = <T>(table: Record<string, T>, key: string): T | undefined =>
  (Object.hasOwn(table, key) ? table[key] : undefined);

/** The part a note or a build error names: its own name, else its type's. */
function partName(n: ComponentNode): string {
  return `“${noteField(typeof n.name === 'string' && n.name.trim() !== '' ? n.name : own<string>(DISPLAY_NAME, n.type) ?? n.type)}”`;
}

/**
 * The field's label as the property panel shows it, in running text:
 * "Wall thickness" → "wall thickness", "Tab depth (0 = none)" → "tab depth".
 * A label that opens with an acronym ("CG override") keeps its capitals.
 */
function fieldLabel(type: string, key: string, fallback?: string): string {
  const def = own<FieldDef[]>(FIELDS, type)?.find((f) => f.key === key);
  const raw = (def?.label ?? fallback ?? key).replace(/\s*\([^)]*\)\s*$/, '');
  return /^[A-Z][a-z]/.test(raw) ? raw.charAt(0).toLowerCase() + raw.slice(1) : raw;
}

/** Six significant digits, float noise shed — how every other import note quotes a number. */
const sig = (v: number): string => String(Number(v.toPrecision(6)));

function fmt(kind: LimitKind, v: number, units: UnitSelection = INITIAL_UNITS, key = '', against?: number): string {
  if (key === 'deployAltitude' || key === 'separationAltitude') return noticeQuantity('altitude', v, units, { against });
  switch (kind) {
    case 'count': return sig(v);
    case 'scalar': return against !== undefined && !noticeEqual(v, against) && sig(v) === sig(against)
      ? `just ${v > against ? 'above' : 'below'} ${sig(against)}` : sig(v);
    case 'length': return against === undefined ? noticeQuantity('length', v, units) : noticeComparison('length', v, against, units, { digits: units.length === 'mm' ? 4 : 6 })[0];
    case 'mass': return against === undefined ? noticeQuantity('mass', v, units) : noticeComparison('mass', v, against, units)[0];
    case 'angle': return against === undefined ? noticeQuantity('angle', v, units) : noticeComparison('angle', v, against, units)[0];
    case 'density': return against === undefined ? noticeQuantity(key === 'surfaceDensity' || key === 'lineDensity' ? key : 'density', v, units) : noticeComparison(key === 'surfaceDensity' || key === 'lineDensity' ? key : 'density', v, against, units)[0];
  }
}

/** One out-of-limit value: what is wrong (validator) and what was done (repair). */
interface Finding {
  /** "“Fins”: fin count 70000 is over the limit of 8" — no full stop. */
  problem: string;
  /** "set to 8" — the tail of the import note. */
  repair: string;
  /**
   * The node was left as it was, so every later pass finds this again. Said
   * once per load: a pass skips it when an earlier pass already recorded the
   * same line on the same notes (audit S8-1).
   */
  kept?: true;
}

function limitFinding(
  node: ComponentNode, key: string, limit: FieldLimit, raw: number, fixed: number, units: UnitSelection = INITIAL_UNITS,
): Finding {
  const format = (value: number) => fmt(limit.kind, value, units, key);
  const actual = fmt(limit.kind, raw, units, key, fixed);
  const what = `${partName(node)}: ${fieldLabel(node.type, key, limit.label)} ${actual}`;
  if (actual.startsWith('just ')) return {
    problem: `${partName(node)}: ${fieldLabel(node.type, key, limit.label)} is ${actual.replace('just above', 'just over the').replace('just below', 'just under the')} ${raw > fixed ? 'maximum' : 'minimum'}`,
    repair: `set to the ${raw > fixed ? 'maximum' : 'minimum'}`,
  };
  const why = limit.why ? ` (${limit.why})` : '';
  let problem: string;
  if (limit.kind === 'count' && !Number.isInteger(raw) && Math.round(raw) === fixed) {
    problem = `${what} is not a whole number`;
  } else if (limit.hmax !== undefined && raw > limit.hmax) {
    problem = `${what} is over the limit of ${format(limit.hmax)}${why}`;
  } else if (limit.hmin === 0 && raw < 0) {
    problem = `${what} cannot be negative`;
  } else {
    problem = `${what} is below the minimum of ${format(limit.hmin)}`;
  }
  return { problem, repair: `set to ${format(fixed)}` };
}

function enumFinding(node: ComponentNode, label: string, raw: string, limit: EnumLimit): Finding {
  return {
    problem: `${partName(node)}: ${label} “${noteField(raw)}” is not one the simulation knows`,
    repair: `it now uses ${limit.fallback}`,
  };
}

/**
 * A position's offset: signed, and no part of a real rocket sits a kilometre
 * away. The property panel's typed Offset is held to it too, so the panel never
 * stores a position this pass would repair on the next load.
 */
export const POSITION_LIMIT: FieldLimit = {
  kind: 'length', hmin: -MAX_DIMENSION_M, hmax: MAX_DIMENSION_M, label: 'position',
};

/** The labels an enum field reads under in a note — the panel's are phrased as prompts. */
const ENUM_LABEL: Record<string, string> = {
  crossSection: 'Cross section',
  airfoilSection: 'supersonic airfoil section',
  separationEvent: 'separation event',
  cluster: 'cluster pattern',
  radiusMethod: 'radial reference',
};

/** Shape-specific bounds also govern presets and scale/patch writes. */
function numericLimit(node: ComponentNode, key: string): FieldLimit | undefined {
  const limit = fieldLimit(node.type, key);
  if (key === 'shapeParameter' && (node.type === 'nosecone' || node.type === 'transition')
    && String(node['shape']).toLowerCase() === 'haack') return { ...limit!, hmax: 1 / 3 };
  return limit;
}

/** A binary32 file can store the Haack maximum as 0.33333334. The kernel
 * already clamps it to 1/3; that serialization residue is not a repair notice. */
function silentLimit(node: ComponentNode, key: string, raw: number, fixed: number): boolean {
  return noticeEqual(raw, fixed) || (key === 'shapeParameter' && String(node['shape']).toLowerCase() === 'haack'
    && fixed === 1 / 3 && Math.fround(raw) === Math.fround(fixed));
}

/**
 * One node's repairs, and the repaired node (the same object when nothing
 * changed). Children are NOT visited here — `sanitizeTree` walks them.
 */
function sanitizeOwn(n: ComponentNode, found: Finding[], units: UnitSelection, parent?: ComponentNode): ComponentNode {
  let next: ComponentNode | null = null;
  const edit = (): ComponentNode => (next ??= { ...n });
  if (n[ORK_PRESET_IMPORT_STATE] !== undefined && !presetImportState(n)) {
    delete edit()[ORK_PRESET_IMPORT_STATE];
  }
  // Oversized restored data is retained for recovery, never substituted because
  // the bounded validator cannot certify a repaired/proportional outline.
  if (n.type === 'freeformfinset' && Array.isArray(n['points'])) {
    let points = n['points'] as FinOutlinePoint[];
    const oversized = points.length > MAX_FIN_OUTLINE_POINTS;
    const readable = points.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (readable) {
      let bounded = points.map(([x, y]): FinOutlinePoint => [
        applyFieldLimit(POSITION_LIMIT, x), applyFieldLimit(POSITION_LIMIT, y),
      ]);
      if (bounded.some((p, i) => p[0] !== points[i]![0] || p[1] !== points[i]![1])) {
        // Independent clamps can merge distinct tips into a refused outline.
        // Retain their proportions when that yields a usable bounded outline;
        // when neither does, use the default outline, as the file readers do.
        let replaced = false;
        if (!oversized && finOutlineProblem(bounded)) {
          const extent = points.reduce((max, [x, y]) => Math.max(max, Math.abs(x), Math.abs(y)), MAX_DIMENSION_M);
          const proportional = points.map(([x, y]): FinOutlinePoint => [
            (x / extent) * MAX_DIMENSION_M, (y / extent) * MAX_DIMENSION_M,
          ]);
          if (!finOutlineProblem(proportional)) bounded = proportional;
          else if (finOutlineProblem(bounded)) {
            bounded = KERNEL_DEFAULT_FIN_POINTS.map(([x, y]): FinOutlinePoint => [x, y]);
            replaced = true;
          }
        }
        points = bounded;
        edit()['points'] = bounded;
        found.push({ problem: `${partName(n)}: fin coordinates exceed the dimension limit`,
          repair: replaced
            ? `the outline could not be reduced to within ${noticeQuantity('length', MAX_DIMENSION_M, units)} and stay usable, so the set keeps a default outline; redraw it in the fin editor before flying or cutting it`
            : `set within ${noticeQuantity('length', MAX_DIMENSION_M, units)}; check the fin shape before flying or cutting it` });
      }
    }
    const placed = readable ? kernelFinPoints(points) : points;
    const [x0, y0] = readable ? points[0] ?? [0, 0] : [0, 0];
    const move = x0 * x0 + y0 * y0 > 1e-12;
    // Origin-only translations retain repairTreeShape's Information note.
    if (readable && placed.some((p, i) => p[0] !== points[i]![0] - (move ? x0 : 0)
      || p[1] !== points[i]![1] - (move ? y0 : 0)) && (oversized || !finOutlineProblem(points))) {
      // setPoints' two-axis snap is not idempotent. Storing its first pass
      // would make the next build move the fin again, or refuse it entirely.
      const stable = kernelFinPoints(placed).every((p, i) => p[0] === placed[i]![0] && p[1] === placed[i]![1]);
      const safe = !oversized && stable && !finOutlineProblem(placed);
      if (safe) edit()['points'] = placed;
      const limitText = noticeQuantity('length', MAX_FIN_POINT_M, units);
      found.push({ problem: `${partName(n)}: the simulator adjusts the fin outline at its origin or ${limitText} limit`,
        repair: safe ? 'set to the outline actually flown; check the fin shape before flying'
          : `original coordinates kept to preserve the simulated fin; drawing and simulator differ. Reduce the outline below ${limitText} before flying or cutting it`,
        ...(safe ? {} : { kept: true as const }) });
    }
  }
  if ((n.type as string) === 'tubehole') {
    for (const [key, fallback] of Object.entries(TUBE_HOLE_DEFAULTS)) {
      const raw = n[key];
      if (raw !== undefined && !(typeof raw === 'number' && Number.isFinite(raw))) {
        edit()[key] = fallback;
        found.push({ problem: `${partName(n)}: ${fieldLabel(n.type, key)} could not be read`, repair: 'set to its starting value' });
      }
    }
  }
  for (const [key, raw] of Object.entries(next ?? n)) {
    if (typeof raw !== 'number') continue;
    // The vent is bounded once below, against the repaired canopy diameter.
    if (n.type === 'parachute' && key === 'spillHoleDiameter' && Number.isFinite(raw)) continue;
    const limit = numericLimit(n, key);
    if (!limit) continue;
    if (raw === Infinity || raw === -Infinity) {
      delete edit()[key];
      found.push({ problem: `${partName(n)}: ${fieldLabel(n.type, key, limit.label)} could not be read`,
        repair: 'set to its automatic or starting value; check the part before flying or cutting it' });
      continue;
    }
    const fixed = applyFieldLimit(limit, raw);
    // NaN cannot be clamped and must not produce a repair (audit 2026-10-11, S4a-6).
    if (!Number.isFinite(raw) || fixed === raw) continue;
    edit()[key] = fixed;
    if (limit.kind === 'count' || !silentLimit(n, key, raw, fixed)) found.push(limitFinding(n, key, limit, raw, fixed, units));
  }
  const pos = n.position;
  if (pos !== undefined && (!pos || typeof pos !== 'object' || Array.isArray(pos)
      // eslint-disable-next-line mmr/compound-number-guard -- shape repair for non-numeric offsets preserves the existing NaN path
      || !['top', 'middle', 'bottom', 'absolute'].includes(pos.method) || typeof pos.offset !== 'number'
      || pos.offset === Infinity || pos.offset === -Infinity)) {
    const method = pos && ['top', 'middle', 'bottom', 'absolute'].includes(pos.method) ? pos.method : 'top';
    edit().position = { method, offset: 0 };
    found.push({ problem: `${partName(n)}: position could not be read`, repair: `set to offset ${noticeQuantity('length', 0, units)}` });
  // eslint-disable-next-line mmr/compound-number-guard -- the load clamp below checks finiteness before storing the repair
  } else if (pos && typeof pos.offset === 'number') {
    const fixed = applyFieldLimit(POSITION_LIMIT, pos.offset);
    if (Number.isFinite(pos.offset) && fixed !== pos.offset) {
      edit().position = { ...pos, offset: fixed };
      if (!noticeEqual(fixed, pos.offset)) found.push(limitFinding(n, 'position', POSITION_LIMIT, pos.offset, fixed, units));
    }
  }
  for (const [key, limit] of Object.entries(ENUM_LIMITS[n.type] ?? {})) {
    const raw = n[key];
    if (typeof raw !== 'string') continue;
    // The panel's "Classic (from cross section)" option IS the empty string —
    // it means "no section", which is what an absent key means. Not a repair.
    if (raw.trim() === '') { delete edit()[key]; continue; }
    const canon = limit.match === 'lowercase'
      ? limit.values.find((v) => v === raw.toLowerCase()) ?? null
      : canonicalEnum(limit.values, raw);
    if (canon === raw) continue;
    if (canon !== null) { edit()[key] = canon; continue; } // same value, canonical spelling — nothing to say
    delete edit()[key];
    found.push(enumFinding(n, ENUM_LABEL[key] ?? key, raw, limit));
  }
  if (n.type === 'parachute') {
    const raw = num(next ?? n, 'spillHoleDiameter', 0);
    const maxHole = ventLimit(next ?? n)?.maxHole ?? 0;
    const fixed = Math.max(0, Math.min(raw, maxHole));
    if (raw !== fixed) {
      edit()['spillHoleDiameter'] = fixed;
      if (!noticeEqual(raw, fixed)) found.push(limitFinding(n, 'spillHoleDiameter', { kind: 'length', hmin: 0, hmax: maxHole,
        why: 'a vent can be at most 95% of the canopy diameter' }, raw, fixed, units));
    }
  }
  if (n.type === 'railbutton') {
    limitRailButton(next ?? n, (key, fixed) => { edit()[key] = fixed; }, f => found.push(f), units);
  }
  if (n.surfaceRoughness !== undefined && surfaceRoughnessOf(next ?? n, parent) === undefined) {
    delete edit().surfaceRoughness;
    found.push({ problem: `${partName(n)}: invalid custom surface roughness ${noteField(surfaceRoughnessLabel(n.surfaceRoughness))}`,
      repair: `using the ${surfaceFinishPresetLabel(n)} preset instead` });
  }
  return next ?? n;
}

function limitRailButton(
  node: ComponentNode, set: (key: string, fixed: number) => void, report: (finding: Finding) => void, units: UnitSelection,
): void {
  const bounds = railButtonCoupledBounds(node);
  for (const key of RAIL_BUTTON_COUPLED_FIELDS) {
    const raw = numOpt(node, key);
    const max = bounds[key];
    if (raw === undefined || raw <= max) continue;
    set(key, max);
    if (!noticeEqual(raw, max)) report(limitFinding(node, key, {
      kind: 'length', hmin: 0, hmax: max,
      why: key === 'innerDiameter' ? 'the waist cannot be wider than the button'
        : 'the height must fit within the total height in the simulator',
    }, raw, max, units));
  }
}

function walk(nodes: ComponentNode[], found: Finding[], units: UnitSelection, parent?: ComponentNode): ComponentNode[] | null {
  let out: ComponentNode[] | null = null;
  nodes.forEach((n, i) => {
    let fixed = sanitizeOwn(n, found, units, parent);
    if (n.name !== undefined && typeof n.name !== 'string') {
      fixed = { ...fixed };
      delete fixed.name;
      found.push({ problem: `${partName(n)}: name could not be read`, repair: 'using the part type as its name' });
    }
    // C-B8: untrusted autosaves may contain a non-text comment.
    if (n['comment'] !== undefined && typeof n['comment'] !== 'string') {
      fixed = { ...fixed };
      delete fixed['comment'];
    }
    // RECOVERY-CHARGES-1: retain dangling ids for the editor to show as unassigned.
    if (isDeploymentCharge(fixed)) {
      const device = fixed['chargeFor'], role = fixed['chargeRole'], altimeter = fixed['chargeAltimeter'];
      const line = typeof altimeter === 'string' ? singleLineAltimeter(altimeter) : undefined;
      for (const [key, value, clean] of [
        ['chargeFor', device, typeof device === 'string' ? device : undefined],
        ['chargeRole', role, isChargeRole(role) ? role : undefined],
        ['chargeAltimeter', altimeter, line],
      ] as const) {
        if (value === clean) continue;
        if (fixed === n) fixed = { ...fixed };
        if (clean === undefined) delete fixed[key];
        else fixed[key] = clean;
      }
    }
    // Restored sessions can predate the importers writing the default outline.
    if (n.type === 'freeformfinset' && n['points'] == null) {
      fixed = { ...fixed, points: KERNEL_DEFAULT_FIN_POINTS.map(([x, y]) => [x, y]) };
    }
    const kids = n.children ? walk(n.children, found, units, fixed) : null;
    if (kids) fixed = { ...fixed, children: kids };
    if (fixed !== n) (out ??= nodes.slice())[i] = fixed;
  });
  return out;
}

/**
 * THE PART LIMIT (board Tier 0 row 84, ruled by Eric 2026-10-11, option c):
 * a design read from outside the app — a .ork, .rkt or .CDX1 through Open…, a
 * share link, the crash-recovery file reopened, a headless `simulateFile` —
 * is refused above this many parts, before any motor is matched or anything
 * reaches the kernel. Building a design costs time that grows with its parts:
 * after v0.178's build fixes a 2,000-part file still takes about 3–4 s to
 * open in the worst shape measured (tube fin sets), and a 64 MB file can hold
 * 60,000–100,000 parts, minutes of frozen tab
 * (research/batch4-wave1-2026-10-11/perf-final.md, Item 2). The largest real
 * design on hand has 98 (Altaira_N-1.rkt). Every node counts — stages, boosters and pods, and
 * every part nested at any depth — as the design tree shows them. Editing is
 * not capped, and nor is the autosave a reload restores.
 */
export const MAX_DESIGN_PARTS = 2000;

/**
 * Total copies, including every repeated descendant, before any rendering or build.
 * The 138 tester files measured on 2026-10-17 top out at 62; 10,000 leaves
 * ample room for real assemblies while bounding multiplicative nesting.
 */
export { MAX_EXPANDED_INSTANCES } from './schema.js';
export const TOO_MANY_INSTANCES_ERROR_NAME = 'TooManyInstancesError';

/** Count without allocating copies; saturate hostile products at a safe integer. */
export function countExpandedInstances(nodes: readonly ComponentNode[]): number {
  let total = 0;
  const walk = (parts: readonly ComponentNode[], inherited: number) => {
    for (const n of parts) {
      let copies = 1;
      if (n.type === 'podset' || n.type === 'parallelstage') {
        copies = Math.max(1, Math.round(num(n, 'instanceCount', 2)));
        if (num(n, 'instanceCount', 2) < 1) copies = 2;
      } else if (n.type === 'innertube') {
        copies = clusterCount(String(n['cluster'] ?? 'single'));
      } else if (n.type.endsWith('finset')) {
        copies = Math.min(8, Math.max(1, Math.round(num(n, 'finCount', n.type === 'tubefinset' ? 6 : 3))));
      } else if ((n.type as string) === 'tubehole') {
        copies = Math.min(64, Math.max(1, Math.round(num(n, 'holeCount', 1))));
      } else if (['launchlug', 'railbutton', 'centeringring', 'bulkhead', 'engineblock', 'tubecoupler'].includes(n.type)) {
        copies = Math.min(64, Math.max(1, Math.round(num(n, 'instanceCount', 1))));
      }
      const expanded = Math.min(Number.MAX_SAFE_INTEGER, inherited * copies);
      total = Math.min(Number.MAX_SAFE_INTEGER, total + expanded);
      walk(n.children ?? [], expanded);
    }
  };
  walk(nodes, 1);
  return total;
}

export function refuseTooManyInstances(nodes: readonly ComponentNode[], context: 'load' | 'edit' = 'load'): void {
  const count = countExpandedInstances(nodes);
  if (count <= MAX_EXPANDED_INSTANCES) return;
  const start = context === 'edit' ? 'That change was not applied: it would give the design' : 'This design has';
  const error = new Error(`${start} ${count.toLocaleString('en-US')} expanded component instances, past the `
    + `${MAX_EXPANDED_INSTANCES.toLocaleString('en-US')} the app allows. Each fin, clustered tube, hole mark and repeated part counts, and pods and boosters multiply every part inside them. Desktop OR has no such limit.`);
  error.name = TOO_MANY_INSTANCES_ERROR_NAME;
  throw error;
}

/** The refusal's Error name, so a share link's failure is not called a damaged link. */
export const TOO_MANY_PARTS_ERROR_NAME = 'TooManyPartsError';

/** Every node in the tree: stages, boosters, pods and every part at any depth. */
export function countParts(nodes: readonly ComponentNode[]): number {
  let n = 0;
  const stack: (readonly ComponentNode[])[] = [nodes];
  while (stack.length) {
    for (const node of stack.pop()!) {
      n++;
      if (Array.isArray(node.children) && node.children.length) stack.push(node.children);
    }
  }
  return n;
}

/**
 * Throws the part-limit refusal for a design over MAX_DESIGN_PARTS; the three
 * importers call it on what they read, just before `sanitizeTree`. The
 * sentence is the reason a caller's own "Could not open that … file:" wraps.
 */
export function refuseTooManyParts(nodes: readonly ComponentNode[]): void {
  refusePartCount(countParts(nodes));
}

/** The same refusal for a proven count made before allocating the design tree. */
export function refusePartCount(parts: number, qualifier: '' | 'at least ' = ''): void {
  if (parts <= MAX_DESIGN_PARTS) return;
  // Worded like the importers' flight-configuration limit: the count, the limit, and that desktop OR has none.
  const err = new Error(`This design has ${qualifier}${parts.toLocaleString('en-US')} parts, past the `
    + `${MAX_DESIGN_PARTS.toLocaleString('en-US')} the app will open. Desktop OR has no such limit.`);
  err.name = TOO_MANY_PARTS_ERROR_NAME;
  throw err;
}

/**
 * The tree with every value brought inside its hard limit and every unknown
 * enum string dropped to its default — the SAME tree object when nothing
 * needed it, including when reached through normalizeTree.
 * Each repair pushes one note onto `notes`, when given.
 */
export function sanitizeTree(tree: RocketTree, notes?: string[], units: UnitSelection = INITIAL_UNITS): RocketTree {
  tree = sanitizeDesignProvenance(tree, notes);
  tree = sanitizeDocumentMaterials(tree, notes);
  tree = sanitizeDocumentExpressions(tree, notes);
  const found: Finding[] = [];
  if (tree.name !== undefined && typeof tree.name !== 'string') {
    tree = { ...tree, name: 'Rocket' };
    found.push({ problem: 'The rocket name could not be read', repair: 'using Rocket as its name' });
  }
  const components = walk(tree.components, found, units);
  refuseTooManyInstances(components ?? tree.components);
  // D7 I04: a repaired value replaces what the file or session held — Caution.
  // A kept finding recurs on every pass (normalizeTree runs two, restore and
  // open more), so it is said by the first pass that finds it. Read before
  // this pass adds its own: two same-named fin sets still get a line each.
  const earlier = new Set(notes && found.some(f => f.kept)
    ? noteFlags(notes).filter(r => r.kind === 'I04.limits').map(r => r.text) : []);
  if (notes) for (const f of found) {
    const text = `${f.problem} — ${f.repair}.`;
    if (!(f.kept && earlier.has(text))) cautionNote(notes, 'I04.limits', text);
  }
  return components ? { ...tree, components } : tree;
}

/**
 * A PATCH brought inside the limits table before it is written, one note per
 * repair in the wording the load boundary uses — for a write path that is
 * neither the property panel's typed commit nor a load: a pick from the preset
 * catalogue, which a user's own CSV rows feed too (seam review of audit
 * 2026-09-22). It wrote whatever the row said: SEMROC HTC-11 as it shipped
 * (inside diameter 49.99 mm over an outside 28.65; corrected since, in
 * apply-preset-corrections.mjs) stored a -10.668 mm wall,
 * and a CSV canopy of 1,000,000 lines a 540 kg parachute — values a restored
 * session then repaired silently, even though the current build wrote them.
 * The panel's CG-override box, which sits outside the schema fields' commit,
 * goes through it too, with no note (audit 2026-09-30).
 *
 * Numeric keys and axial position offsets; enum fields are left alone.
 * The note names the part as it will be after the patch, so a pick
 * reads '“SEMROC HTC-11”: wall thickness …' — the words a reopened file would
 * have given. The SAME patch object when nothing needed it.
 */
export function limitPatch(
  node: ComponentNode, patch: Partial<ComponentNode>, notes?: string[], units: UnitSelection = INITIAL_UNITS,
): Partial<ComponentNode> {
  const after = { ...node, ...patch } as ComponentNode;
  let out: Partial<ComponentNode> | null = null;
  const pos = patch.position;
  if (pos && Number.isFinite(pos.offset)) {
    const fixed = applyFieldLimit(POSITION_LIMIT, pos.offset);
    if (fixed !== pos.offset) {
      (out ??= { ...patch }).position = { ...pos, offset: fixed };
      if (notes && !noticeEqual(fixed, pos.offset)) {
        const f = limitFinding(after, 'position', POSITION_LIMIT, pos.offset, fixed, units);
        notes.push(`${f.problem} — ${f.repair}.`);
      }
    }
  }
  for (const [key, raw] of Object.entries(patch)) {
    if (typeof raw !== 'number') continue;
    if (after.type === 'parachute' && key === 'spillHoleDiameter') continue;
    const limit = numericLimit(after, key);
    if (!limit) continue;
    const fixed = applyFieldLimit(limit, raw);
    // Match the load boundary for unrepairable values (audit 2026-10-11, S4a-6).
    if (!Number.isFinite(raw) || fixed === raw) continue;
    (out ??= { ...patch })[key] = fixed;
    if (notes && (limit.kind === 'count' || !silentLimit(after, key, raw, fixed))) {
      const f = limitFinding(after, key, limit, raw, fixed, units);
      notes.push(`${f.problem} — ${f.repair}.`);
    }
  }
  if ('shape' in patch && !('shapeParameter' in patch)) {
    const raw = num(after, 'shapeParameter', 0);
    const limit = numericLimit(after, 'shapeParameter');
    const fixed = limit ? applyFieldLimit(limit, raw) : raw;
    if (fixed !== raw) {
      (out ??= { ...patch })['shapeParameter'] = fixed;
      if (notes && !silentLimit(after, 'shapeParameter', raw, fixed)) {
        const f = limitFinding(after, 'shapeParameter', limit!, raw, fixed, units);
        notes.push(`${f.problem} — ${f.repair}.`);
      }
    }
  }
  if (node.type === 'parachute' && ('diameter' in patch || 'spillHoleDiameter' in patch)) {
    const limited = { ...node, ...(out ?? patch) };
    const raw = num(limited, 'spillHoleDiameter', 0);
    const maxHole = ventLimit(limited)?.maxHole ?? 0;
    const fixed = Math.max(0, Math.min(raw, maxHole));
    if (raw !== fixed) {
      (out ??= { ...patch })['spillHoleDiameter'] = fixed;
      if (notes && !noticeEqual(raw, fixed)) {
        const f = limitFinding(limited, 'spillHoleDiameter', { kind: 'length', hmin: 0, hmax: maxHole,
          why: 'a vent can be at most 95% of the canopy diameter' }, raw, fixed, units);
        notes.push(`${f.problem} — ${f.repair}.`);
      }
    }
  }
  if (node.type === 'railbutton' && railButtonDimensionEdit(patch)) {
    limitRailButton({ ...node, ...(out ?? patch) },
      (key, fixed) => { (out ??= { ...patch })[key] = fixed; },
      f => notes?.push(`${f.problem} — ${f.repair}.`), units);
  }
  return out ?? patch;
}

/**
 * A stage separation trigger in the kernel's spelling, or null when it names
 * none of the kernel's nine — `OrkEngine.separationEventOf` throws on anything
 * else. For the per-configuration separations, which live outside the tree
 * (a file's flight configurations, a session's saved ones) and so never pass
 * through `sanitizeTree`.
 */
export function separationEventOf(raw: string): string | null {
  return canonicalEnum(SEPARATION_EVENT_VALUES, raw);
}

/** `separationEventOf`, with desktop's default ("ejection") for an unknown value. */
export function separationEventOrDefault(raw: string): string {
  return separationEventOf(raw) ?? 'ejection';
}

/** A linear count gate before the kernel's quadratic outline scan; retain all points. */
export function oversizedFinProblems(tree: RocketTree): string[] {
  const problems: string[] = [];
  const visit = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      if (node.type === 'freeformfinset' && Array.isArray(node['points']) && node['points'].length > MAX_FIN_OUTLINE_POINTS) {
        problems.push(`${partName(node)}: this outline exceeds the 5,000-point limit for simulation. The original points are kept; simplify a copy before flying or cutting the fin`);
      }
      visit(node.children ?? []);
    }
  };
  visit(tree.components);
  return problems;
}

/** The sets beyond the shared quadratic-work budget. Individual caps are separate. */
export function combinedFinOutlineProblem(tree: RocketTree, hiddenIds?: ReadonlySet<string>): string | null {
  const outlines: { node: ComponentNode; pointCount: number }[] = [];
  const visit = (nodes: ComponentNode[]) => {
    for (const node of nodes) {
      if (node.id && hiddenIds?.has(node.id)) continue;
      if (node.type === 'freeformfinset' && Array.isArray(node['points'])
        // A few points cost nothing, and the importers put a 4-point outline in
        // place of one beyond their budget: that file must still build.
        && node['points'].length > 10 && node['points'].length <= MAX_FIN_OUTLINE_POINTS) {
        outlines.push({ node, pointCount: node['points'].length });
      }
      visit(node.children ?? []);
    }
  };
  visit(tree.components);
  const reserve = finOutlineWorkBudget();
  if (outlines.every(({ pointCount }) => reserve(pointCount))) return null;

  // Keep the smallest outlines first so the fewest sets need attention.
  outlines.sort((a, b) => b.pointCount - a.pointCount);
  const retain = finOutlineWorkBudget();
  let excessCount = outlines.length;
  while (excessCount > 0 && retain(outlines[excessCount - 1]!.pointCount)) excessCount--;
  const byName = new Map<string, number>();
  for (const { node } of outlines.slice(0, excessCount)) {
    const name = partName(node);
    byName.set(name, (byName.get(name) ?? 0) + 1);
  }
  const names = Array.from(byName, ([name, count]) => count === 1 ? name : `${name} (${count} sets)`);
  return `This design exceeds the combined fin outline limit. The outlines are kept for editing. Start by simplifying these fin sets: ${names.join(', ')}`;
}

/**
 * Everything in `tree` the kernel is known to refuse or that is outside a hard
 * limit, one sentence per problem, naming the part and the field — the
 * sanitize table read as a validator, plus the freeform outline check the fin
 * editor and the importers already use. Pure: nothing is repaired.
 */
export function treeProblems(tree: RocketTree, units: UnitSelection = INITIAL_UNITS): string[] {
  const combined = combinedFinOutlineProblem(tree);
  if (combined) return [...oversizedFinProblems(tree), combined];
  const found: Finding[] = [];
  const outlines: string[] = [];
  const visit = (nodes: ComponentNode[], parent?: ComponentNode) => {
    for (const n of nodes) {
      sanitizeOwn(n, found, units, parent);
      // Only a STATED outline: a freeform set with no points flies the
      // kernel's own default planform, which is not a problem.
      if (n.type === 'freeformfinset' && Array.isArray(n['points'])) {
        const points = n['points'] as FinOutlinePoint[];
        // Do not run a quadratic intersection scan above the build budget.
        const why = points.length > MAX_FIN_OUTLINE_POINTS
          ? finCoordinateProblem(points, units) : finOutlineProblem(points, units);
        if (why) outlines.push(`${partName(n)}: ${why.replace(/\.$/, '')}`);
      }
      visit(n.children ?? [], n);
    }
  };
  visit(tree.components);
  return [...found.map((f) => f.problem), ...oversizedFinProblems(tree), ...outlines];
}

/** `nodes` with `gone` (and everything under it) left out, by identity. */
const without = (nodes: ComponentNode[], gone: ComponentNode): ComponentNode[] =>
  nodes.filter((n) => n !== gone)
    .map((n) => (n.children ? { ...n, children: without(n.children, gone) } : n));

/**
 * Trial builds `partBlockingBuild` makes at most, after the one of the whole
 * tree: past a hundred parts it gives up and the kernel's text stands.
 */
const MAX_OMISSION_TRIALS = 100;

/**
 * The one part the design builds without, when it does not build whole — the
 * audit's fallback (2026-09-22) for a failure the limits table cannot name: a
 * restored session carrying a component type this build does not know
 * ("Unknown component type: 'widget'"), or anything else the table has no row
 * for. Each part is left out in turn, its children before it, so a bad part is
 * named rather than the tube it sits on.
 *
 * `builds` should be the kernel's `buildTree` ALONE. Measured 2026-09-22 on
 * the 18-part kitchensink.ork fixture (vitest, shipped kernel): 1.8 ms a build,
 * but 73–79 ms with `staticInfo()`, which would be 1.3–1.4 s on every edit while a
 * design stays broken. The failures that only `staticInfo` meets ("NaN …
 * BigInt", "InertiaMatrix … negative") are the out-of-limit values the table
 * already names.
 *
 * Null when the whole tree builds — the failure lay elsewhere (a later stage
 * of the build, a motor), so no part is to blame — when no single omission
 * clears it, or after MAX_OMISSION_TRIALS.
 */
export function partBlockingBuild(
  tree: RocketTree, builds: (t: RocketTree) => boolean, maxTrials = MAX_OMISSION_TRIALS,
): ComponentNode | null {
  if (builds(tree)) return null;
  const order: ComponentNode[] = [];
  const visit = (nodes: ComponentNode[]) => {
    for (const n of nodes) {
      visit(n.children ?? []);
      order.push(n);
    }
  };
  visit(tree.components);
  for (const n of order.slice(0, maxTrials)) {
    if (builds({ ...tree, components: without(tree.components, n) })) return n;
  }
  return null;
}

/**
 * The build error the user reads (audit 2026-09-22). The kernel's own text —
 * "The number NaN cannot be converted to a BigInt", "Unknown format
 * conversion: g", "attempted to initialize an InertiaMatrix with a negative
 * inertia value" — names nothing on screen, and the design it describes has
 * lost its mass, stability, Launch and every export. When the validator finds
 * something, the message leads with the part and the field; the kernel's words
 * stay in brackets at the end, because they are what a bug report needs. It
 * says "likely", because the validator knows what is out of limits, not which
 * of those the kernel tripped on. When it finds nothing and `builds` is given,
 * the part the design builds without is named instead (`partBlockingBuild`).
 * Failing both, the kernel's text is returned unchanged — and so it is if
 * either throws on a tree malformed enough to have failed the build: this runs
 * inside App's build catch, where a throw would take the whole app down with
 * the design.
 */
export function explainBuildFailure(
  tree: RocketTree, kernelMessage: string, builds?: (t: RocketTree) => boolean, units: UnitSelection = INITIAL_UNITS,
): string {
  return prepareBuildFailure(tree, kernelMessage, builds)(units);
}

/** Resolve the blocking part once so changing the display units can reuse that evidence. */
export function prepareBuildFailure(
  tree: RocketTree, kernelMessage: string, builds?: (t: RocketTree) => boolean,
): (units?: UnitSelection) => string {
  let omittedPart: string | undefined;
  try {
    if (builds && treeProblems(tree).length === 0) {
      const part = partBlockingBuild(tree, builds);
      if (part) {
        omittedPart = `${partName(part)}${part.children?.length ? ' or a part inside it' : ''}`
          + ' — the rest of the design builds without it';
      }
    }
  } catch {
    return () => kernelMessage;
  }
  return units => {
    let problems: string[];
    try {
      problems = omittedPart ? [omittedPart] : treeProblems(tree, units);
    } catch {
      return kernelMessage;
    }
    if (problems.length === 0) return kernelMessage;
    const shown = problems.slice(0, 3);
    const more = problems.length - shown.length;
    return `This design could not be built. The likely cause${problems.length === 1 ? '' : 's'}: `
      + `${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}. `
      + `(The simulation reported: ${noteText(kernelMessage)})`;
  };
}
