import { noteField } from '../services/noteField.js';
import { fmtSi, INITIAL_UNITS, type UnitSelection } from '../prefs/units.js';
import { finCountOf, sharedFinPitch } from './counts.js';
import type { ComponentNode, RocketTree } from '@online-openrocket/engine';
import { axialLength, drawnSpan, positionOf, startFromPosition } from './position.js';
import { nameOr, updateNode } from './treeModel.js';
import { num } from './nodeNum.js';
import { isFinSet } from './mountAngle.js';
import { resolveTransitionRadii } from './transitionRadii.js';
import { finCantStock, finCollisionFor, type FinComparisonBudget } from './finCollision.js';

/**
 * One-click fin-set alignment (issue 2026-08-05e): rotates intersecting
 * sibling fin sets to improve angular clearance — the manual counterpart of
 * the importer's de-collision pass.
 *
 * The first set on each tube keeps its rotation; every later set that overlaps
 * an earlier outline (or span when outlines are unknown) can rotate. Score
 * that move against all overlapping sets, including those visited later.
 * An improvement in that minimum cannot lower the group minimum. For
 * the common two-set cases this reproduces the half-pitch interleave (6 tube
 * fins + 3 straight fins → 30°), and it generalizes to three or more sets.
 */

export interface FinAlignResult {
  tree: RocketTree;
  /** One human-readable line per rotated set (empty = nothing to do). */
  changes: string[];
  caution?: string;
}

export const MAX_FIN_ALIGN_COMPARISONS = 2_000_000;

const rotOf = (n: ComponentNode, patches: Map<string, number>): number => {
  if (n.id && patches.has(n.id)) return patches.get(n.id)!;
  return num(n, 'rotation', 0);
};

/**
 * How many fins (or tubes) a set has.
 *
 * The tube-fin branch was MISSING here until 2026-09-08 while `mountAngle.ts`
 * (three sites) and `pieces.ts` all defaulted a `tubefinset` to 6. So a tube-fin
 * set whose file omits `finCount` — .rkt and .CDX1 both can — was searched for
 * clearance against THREE tubes and drawn as six, and the one-click interleave
 * then rotated the straight set to an angle that is wrong for the set actually
 * on screen. Found by the audit as a drifted default, which is what it is: one
 * question, four answers, and only this one different.
 *
 * Since audit 2026-09-22 it is `finCountOf` (counts.ts), the one answer every
 * view shares — which also caps it at the kernel's 8, so a set typed or read
 * as 12 is aligned as the 8 fins that fly.
 */
const countOf = (n: ComponentNode): number => finCountOf(n);

/**
 * The axial span a fin set occupies on its parent, metres from the parent's
 * fore end. Anchored by the kernel's length, which is where the set is
 * STATIONED; extended both ways to the drawn outline (`drawnSpan`), because a
 * fin whose tip overhangs its root collides with the set behind it out to the
 * tip, and one swept forward with the set ahead of it.
 *
 * finCollisionFor narrows this only for supported outlines; unknown keeps it.
 * The RockSim importer retains a narrower historical axial prerequisite.
 */
export function finSetSpan(k: ComponentNode, parentLength: number): [number, number] {
  const start = startFromPosition(positionOf(k), axialLength(k), parentLength);
  const [fore, aft] = drawnSpan(k);
  return [start + fore, start + aft];
}

/** Do two axial spans overlap? Touching end to end is not an overlap. */
export function spansOverlap(a: [number, number], b: [number, number]): boolean {
  return a[0] < b[1] && b[0] < a[1];
}

export function autoAlignFinSets(tree: RocketTree, units: UnitSelection = INITIAL_UNITS, parentId?: string): FinAlignResult {
  const unit = units.angle;
  const angle = (rad: number) => `${fmtSi('angle', unit, rad, unit === '°' ? 1 : 3)}${unit === '°' ? '' : ' '}${unit}`;
  const patches = new Map<string, number>();
  const changes: string[] = [];
  const budget: FinComparisonBudget = { comparisons: 0, limit: MAX_FIN_ALIGN_COMPARISONS };
  let limited = false;

  const visit = (parentNode: ComponentNode) => {
    if (limited) return;
    const kids = parentNode.children ?? [];
    const finSets = parentId === undefined || parentNode.id === parentId
      ? kids.filter((k) => isFinSet(k, parentNode)) : [];
    if (finSets.length >= 2) {
      // The kernel's length, as the stations it is compared with are built
      // from — a cleared tube is its type's default, not 0.2 m.
      const pLen = axialLength(parentNode);
      const ranges = finSets.map(f => finSetSpan(f, pLen));
      const cantedRanges = finSets.some(f => f.type === 'tubefinset') ? finSets.map((f, i): [number, number] | null => {
        if (f.type === 'tubefinset' || num(f, 'cant', 0) === 0) return null;
        const chord = axialLength(f);
        const pivot = startFromPosition(positionOf(f), chord, pLen) + chord / 2;
        const [fore, aft] = ranges[i]!;
        const { cos, sin, halfThickness } = finCantStock(f);
        return [pivot + (fore - pivot) * cos - halfThickness * sin,
          pivot + (aft - pivot) * cos + halfThickness * sin];
      }) : [];
      const outlinesMeet = finCollisionFor(tree, parentNode);
      const neighbours = finSets.map(() => [] as number[]);
      for (let i = 1; i < finSets.length; i++) {
        for (let j = 0; j < i; j++) {
          if (++budget.comparisons > budget.limit) { limited = true; return; }
          const spansMeet = spansOverlap(ranges[j]!, ranges[i]!);
          if (!spansMeet) {
            const stock = finSets[j]!.type === 'tubefinset' ? cantedRanges[i]
              : finSets[i]!.type === 'tubefinset' ? cantedRanges[j] : null;
            const tube = finSets[j]!.type === 'tubefinset' ? ranges[j]! : ranges[i]!;
            if (!stock || stock[0] > tube[1] || tube[0] > stock[1]) continue;
          }
          const meet = outlinesMeet(finSets[j]!, finSets[i]!, budget);
          if (budget.comparisons > budget.limit) { limited = true; return; }
          if (meet ?? spansMeet) {
            neighbours[i]!.push(j);
            neighbours[j]!.push(i);
          }
        }
      }
      for (let i = 1; i < finSets.length; i++) {
        const me = finSets[i]!;
        const overlapping = neighbours[i]!;
        if (!overlapping.some(j => j < i) || !me.id) continue;
        // Grid-search this set's rotation over one of its own pitches for
        // the angle with the widest minimum clearance to its neighbours.
        const myCount = countOf(me);
        const pitch = (Math.PI * 2) / myCount;
        const STEPS = 720;
        budget.comparisons += (STEPS + 1) * overlapping.length;
        if (budget.comparisons > budget.limit) { limited = true; return; }
        const others = overlapping.map(j => {
          const other = finSets[j]!;
          return { rotation: rotOf(other, patches), pitch: sharedFinPitch(myCount, countOf(other)) };
        });
        const clearance = (rotation: number) => {
          let best = Infinity;
          for (const other of others) {
            // The nearest multiple of the shared pitch represents the nearest blade pair.
            const delta = rotation - other.rotation;
            best = Math.min(best, Math.abs(delta - Math.round(delta / other.pitch) * other.pitch));
          }
          return best;
        };
        let bestRot = rotOf(me, patches);
        let bestClear = -1;
        for (let s = 0; s < STEPS; s++) {
          const r = (pitch * s) / STEPS;
          const clear = clearance(r);
          if (clear > bestClear + 1e-9) {
            bestClear = clear;
            bestRot = r;
          }
        }

        const current = rotOf(me, patches);
        // Compare achieved clearance, not the angle: a set already sitting in
        // a different-but-equally-clear spot should be left alone.
        if (bestClear > clearance(current) + 1e-6) {
          patches.set(me.id, bestRot);
          changes.push(
            `“${noteField(nameOr(me, me.type))}” rotated to ${angle(bestRot)} `
            + `(was ${angle(current)}) to improve fin clearance.`,
          );
        }
      }
    }
    for (const k of kids) visit(k);
  };

  for (const top of resolveTransitionRadii(tree).components) visit(top);

  if (limited) return { tree, changes: [], caution:
    'Too much fin-alignment work to finish in one step. The remaining checks were skipped. Nothing was rotated. Adjust their rotations individually and check fin clearance before flying.' };

  let out = tree;
  for (const [id, rotation] of patches) out = updateNode(out, id, { rotation });
  return { tree: out, changes };
}
